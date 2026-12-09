"""Publish the indexed map mirror using filtered SIRENE and ODS extracts."""

import argparse
from contextlib import closing
import csv
import json
from pathlib import Path
import sqlite3
import tempfile

import pyarrow as pa
import pyarrow.parquet as pq

from build_guadeloupe_sqlite import (
    DEFAULT_INPUT,
    DEFAULT_LEGAL_UNITS,
    DEFAULT_OFFICIAL_INPUT,
    GUADELOUPE_COMMUNES,
    ROOT,
    build,
)

TERRITORIES = {"martinique": ("972", 34), "guyane": ("973", 22)}
STOCK_FIELDS = ("siren", "siret", "codeCommuneEtablissement", "etatAdministratifEtablissement")
ODS_FIELDS = ("siret", "denominationunitelegale", "enseigne1etablissement", "codecommuneetablissement", "geolocetablissement")


def combine_csv(paths: list[Path], destination: Path, delimiter: str, required: tuple[str, ...]) -> None:
    with destination.open("w", encoding="utf-8", newline="") as output:
        writer = None
        for path in paths:
            with path.open(encoding="utf-8-sig", newline="") as source:
                reader = csv.DictReader(source, delimiter=delimiter)
                if not reader.fieldnames or set(required) - set(reader.fieldnames):
                    raise ValueError(f"Colonnes requises absentes dans {path.name}")
                if writer is None:
                    writer = csv.DictWriter(output, fieldnames=reader.fieldnames, delimiter=delimiter, extrasaction="ignore")
                    writer.writeheader()
                writer.writerows(reader)


def combine_legal_units(paths: list[Path], output: Path) -> None:
    main = pq.read_table(paths[0])
    columns = main.column_names
    companies = {row["siren"]: row for row in main.to_pylist()}
    for path in paths[1:]:
        for row in pq.read_table(path, columns=columns).to_pylist():
            earlier = companies.setdefault(row["siren"], row)
            if row != earlier:
                raise ValueError(f"Deux profils légaux différents dans le même stock pour {row['siren']}")
    pq.write_table(pa.Table.from_pylist(list(companies.values()), schema=main.schema), output)


def load_communes(stage: Path) -> dict[str, str]:
    communes = GUADELOUPE_COMMUNES.copy()
    for name, (department, count) in TERRITORIES.items():
        features = json.loads((stage / f"{name}-communes.geojson").read_text(encoding="utf-8-sig"))["features"]
        rows = {item["properties"]["code"]: item["properties"]["nom"].upper() for item in features}
        if len(rows) != count or any(not code.startswith(department) or len(code) != 5 for code in rows):
            raise ValueError(f"Codes de communes incohérents pour {name}")
        communes.update(rows)
    return communes


def load_restrictions(stage: Path) -> tuple[frozenset[str], frozenset[str]]:
    sirens = set()
    sirets = set()
    for name in TERRITORIES:
        rows = json.loads((stage / f"diffusion-restreinte-{name}.json").read_text(encoding="utf-8-sig"))
        for field, length, target in (("siren", 9, sirens), ("siret", 14, sirets)):
            ids = rows[field]
            if not isinstance(ids, list) or not all(isinstance(value, str) and value.isdigit() and len(value) == length for value in ids):
                raise ValueError(f"Identifiants de diffusion partielle invalides pour {name}")
            target.update(ids)
    return frozenset(sirens), frozenset(sirets)


def verify(path: Path) -> list[dict]:
    with closing(sqlite3.connect(path)) as database:
        database.row_factory = sqlite3.Row
        rows = [dict(row) for row in database.execute("""
            SELECT substr(commune_code, 1, 3) AS departement, count(*) AS etablissements_actifs,
                count(DISTINCT e.siren) AS entreprises_distinctes, count(latitude) AS geolocalises,
                count(DISTINCT commune_code) AS communes
            FROM establishments e GROUP BY departement ORDER BY departement
        """)]
        if [(row["departement"], row["communes"]) for row in rows] != [("971", 32), ("972", 34), ("973", 22)]:
            raise ValueError(f"Couverture géographique incohérente : {rows}")
        checks = tuple(database.execute("""
            SELECT count(e.id), count(sp.id), count(DISTINCT e.siret),
                sum(CASE WHEN e.diffusion_status = 'P' AND (e.latitude IS NOT NULL OR e.address IS NOT NULL OR e.address_id IS NOT NULL) THEN 1 ELSE 0 END),
                sum(CASE WHEN c.siren IS NULL THEN 1 ELSE 0 END)
            FROM establishments e LEFT JOIN establishment_spatial sp ON sp.id = e.id
            LEFT JOIN companies c ON c.siren = e.siren
        """).fetchone())
        if checks != (sum(r["etablissements_actifs"] for r in rows), sum(r["geolocalises"] for r in rows),
                      sum(r["etablissements_actifs"] for r in rows), 0, 0):
            raise ValueError(f"Index spatial ou données sources incohérentes : {checks}")
        if tuple(database.execute("PRAGMA quick_check").fetchone()) != ("ok",):
            raise ValueError("Échec du contrôle SQLite")
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stage", required=True, type=Path)
    parser.add_argument("--output", type=Path, default=ROOT / "data/antilles-guyane-enterprises.sqlite")
    args = parser.parse_args()
    stage = args.stage.resolve()
    output = args.output.resolve()
    if output.name == "guadeloupe-enterprises.sqlite":
        raise ValueError("Choisir un nom dédié à la carte des trois territoires.")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="antilles-guyane-", dir=output.parent) as temp:
        temp = Path(temp)
        stock = temp / "etablissements.csv"
        ods = temp / "coordonnees.csv"
        legal = temp / "unites-legales.parquet"
        pending = temp / output.name
        combine_csv([DEFAULT_OFFICIAL_INPUT] + [stage / f"sirene-{name}-etablissements.csv" for name in TERRITORIES], stock, ",", STOCK_FIELDS)
        combine_csv([DEFAULT_INPUT, stage / "opendatasoft-martinique-public-active.csv", stage / "opendatasoft-guyane-active.csv"], ods, ";", ODS_FIELDS)
        combine_legal_units([DEFAULT_LEGAL_UNITS] + [stage / f"sirene-{name}-unites-legales.parquet" for name in TERRITORIES], legal)
        restricted_sirens, restricted_sirets = load_restrictions(stage)
        report = build(stock, pending, ods, legal, commune_names=load_communes(stage), force_official_input=True,
                       restricted_sirens=restricted_sirens, restricted_sirets=restricted_sirets)
        coverage = verify(pending)
        pending.replace(output)
    report.update({"database": str(output), "departements": coverage})
    output.with_suffix(".report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(coverage, ensure_ascii=False))


if __name__ == "__main__":
    main()
