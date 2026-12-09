"""Refresh Caraaios's private sector evidence cache from open, public feeds."""

import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import closing
import csv
from datetime import date, datetime, timezone
from functools import partial
import gzip
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import time
import urllib.parse
import urllib.request

if __package__:
    from .prospect_sector_btp_industry import icpe_feed, rge_feed
    from .prospect_sector_transport_services import formation_feed, transport_feed
else:
    from prospect_sector_btp_industry import icpe_feed, rge_feed
    from prospect_sector_transport_services import formation_feed, transport_feed


ROOT = Path(__file__).resolve().parents[1]
REGIONS = {"971": "Guadeloupe", "972": "Martinique", "973": "Guyane"}
CATALOG = "https://www.data.gouv.fr/datasets/"
BIO = "professionnels-engages-en-bio"
HVE = "annuaire-des-exploitations-certifiees-haute-valeur-environnementale"
SYDEREP = "rep-liste-des-producteurs-enregistres-dans-syderep-avec-leur-identifiant-unique"
ADEME_API = "https://data.ademe.fr/data-fair/api/v1/datasets/rep-producteurs-idu/lines"
DECP_API = "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/decp-2022-marches-valides"
ALIM_API = "https://dgal.opendatasoft.com/api/explore/v2.1/catalog/datasets/export_alimconfiance"
OPEN_DATA_HOSTS = {
    "www.data.gouv.fr", "static.data.gouv.fr", "data.ademe.fr", "data.economie.gouv.fr",
    "dgal.opendatasoft.com", "www.georisques.gouv.fr",
    "www2.transports.developpement-durable.gouv.fr", "www.monactiviteformation.emploi.gouv.fr",
}
MAX_BODY = 100_000_000
SOURCE_TYPES = {
    "agence_bio": "discovery", "hve": "discovery", "ademe_syderep": "context",
    "decp": "trigger", "alim_confiance": "context", "rge": "discovery", "icpe": "context",
    "transport_routier": "discovery", "formation_pro": "discovery",
}
MARKET_SCOPE = {
    "03": "produits agricoles",
    "15": "denrées alimentaires et boissons",
    "16": "machines agricoles",
    "39": "mobilier et équipements",
    "42": "machines et équipements industriels",
    "45": "travaux",
    "50": "réparation et maintenance",
    "55": "hôtellerie et restauration",
    "60": "transport",
    "63": "services auxiliaires de transport",
    "77": "services agricoles, horticoles ou connexes",
    "90": "déchets et services environnementaux",
}
REP_PACKAGING = {"EMPAP": "emballages ménagers et papiers", "EPRO": "emballages professionnels"}


def allowed_download(url):
    uri = urllib.parse.urlsplit(url)
    if uri.scheme != "https" or uri.hostname not in OPEN_DATA_HOSTS or uri.username or uri.password:
        raise ValueError(f"Hôte de téléchargement hors liste : {uri.hostname}")
    return url


class PublicRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, message, headers, new_url):
        return super().redirect_request(req, fp, code, message, headers, allowed_download(new_url))


def with_query(url, query):
    return url + "?" + urllib.parse.urlencode(query)


def fetch(url, query=None, limit=MAX_BODY):
    url = allowed_download(with_query(url, query) if query else url)
    request = urllib.request.Request(url, headers={
        "User-Agent": "CaraaiosSectorEvidence/1.0", "Accept-Encoding": "gzip",
    })
    opener = urllib.request.build_opener(PublicRedirects())
    with opener.open(request, timeout=30) as reply:
        payload = reply.read(limit + 1)
    if len(payload) > limit:
        raise ValueError("Le flux dépasse le volume autorisé.")
    if payload[:2] == b"\x1f\x8b":
        with gzip.GzipFile(fileobj=io.BytesIO(payload)) as archive:
            payload = archive.read(limit + 1)
        if len(payload) > limit:
            raise ValueError("Le flux décompressé dépasse le volume autorisé.")
    return payload


def fetch_json(url, query=None):
    return json.loads(fetch(url, query))


def date_value(value):
    if not isinstance(value, str) or not value:
        return None
    try:
        return date.fromisoformat(value.strip()[:10]).isoformat()
    except ValueError:
        try:
            return datetime.strptime(value.strip(), "%d/%m/%Y").date().isoformat()
        except ValueError:
            return None


def digits(value, lengths=(14,)):
    value = str(value or "").strip()
    return value if re.fullmatch(r"[0-9]+", value) and len(value) in lengths else None


def csv_resource(slug, columns, revision=None):
    info = fetch_json(f"https://www.data.gouv.fr/api/1/datasets/{slug}/")
    if info.get("license") not in {"lov2", "fr-lo"}:
        raise ValueError("La licence ouverte n’est plus confirmée sur le jeu de données.")
    resources = [resource for resource in info.get("resources", [])
                 if resource.get("format") == "csv" and resource.get("type") == "main"]
    if len(resources) != 1:
        raise ValueError("La ressource CSV principale a changé.")
    item = resources[0]
    url = allowed_download(item["url"])
    version = json.dumps([url, item.get("last_modified"), item.get("filesize")])
    meta = {"catalogUrl": CATALOG + slug, "license": info["license"], "version": version}
    if version == revision:
        return None, url, meta
    reader = csv.DictReader(io.StringIO(fetch(url).decode("utf-8-sig"), newline=""), delimiter=";")
    if not columns.issubset(reader.fieldnames or ()):
        raise ValueError("Les colonnes publiques du CSV ont changé.")
    return reader, url, meta


def ods_metadata(api, catalog, revision):
    metadata = fetch_json(api)
    default = metadata.get("metas", {}).get("default", {})
    license_name = default.get("license") or ""
    if not re.match(r"^licence ouverte\b", license_name, flags=re.IGNORECASE):
        raise ValueError("La licence ouverte n’est plus confirmée sur l’API officielle.")
    # DECP adds delayed notifications. A daily cutoff alone would miss those records.
    version = default.get("data_processed") or None
    return {"catalogUrl": catalog, "license": license_name, "version": version}, bool(version and revision == version)


def ods_export(api, where, columns):
    result = fetch_json(api + "/exports/json", {"where": where, "select": ",".join(columns)})
    if not isinstance(result, list) or any(not isinstance(row, dict) or not set(columns) <= row.keys() for row in result):
        raise ValueError("Les colonnes publiques de l’API ont changé.")
    return result


def record(source, territory, identifier, category, claim, url, reference_date, key):
    result = {
        "source": source, "sourceType": SOURCE_TYPES[source], "territory": territory,
        "category": category, "claim": claim, "url": url, "referenceDate": reference_date,
        "sourceRecord": key,
    }
    if len(identifier) == 14:
        result["siret"] = identifier
    return identifier[:9], result


def postal_region(postal):
    postal = str(postal or "").strip()
    if postal in {"97133", "97150"}:
        return None
    return postal[:3] if len(postal) == 5 and postal.isdigit() else None


def bio_feed(territories, active, revision):
    rows, url, meta = csv_resource(BIO, {"SIRET", "NUMERO BIO", "CODE POSTAL SIEGE SOCIAL", "DATEENGAGEMENT"}, revision)
    if rows is None:
        return None, meta
    output = []
    for row in rows:
        siret = digits(row["SIRET"])
        region = postal_region(row["CODE POSTAL SIEGE SOCIAL"])
        number = digits(row["NUMERO BIO"], range(1, 15))
        if siret and number and region in territories and siret[:9] in active[region]:
            output.append(record("agence_bio", region, siret, "engagement_bio",
                f"Opérateur engagé en agriculture biologique, référence publique Agence BIO nº {number}.",
                url, date_value(row["DATEENGAGEMENT"]), number))
    return output, meta


def hve_feed(territories, active, revision):
    fields = {"Siret", "Code Postal", "Date début certification"}
    rows, url, meta = csv_resource(HVE, fields, revision)
    if rows is None:
        return None, meta
    output = []
    for row in rows:
        siret = digits(row["Siret"])
        region = postal_region(row["Code Postal"])
        if siret and region in territories and siret[:9] in active[region]:
            output.append(record("hve", region, siret, "certification_hve",
                "Exploitation répertoriée dans l’annuaire officiel de la certification Haute Valeur Environnementale.",
                url, date_value(row["Date début certification"]), siret))
    return output, meta


def ademe_feed(territories, active, revision):
    fields = {"Filiere", "Identifiant_societe", "Identifiant_unique"}
    rows, _, meta = csv_resource(SYDEREP, fields, revision)
    if rows is None:
        return None, meta
    output = []
    for row in rows:
        subject = digits(row["Identifiant_societe"], (9, 14))
        scope = REP_PACKAGING.get(row["Filiere"])
        identifier = (row["Identifiant_unique"] or "").strip()
        if not (subject and scope and re.fullmatch(r"[A-Z0-9_-]{5,60}", identifier)):
            continue
        url = with_query(ADEME_API, {"Identifiant_unique_eq": identifier, "size": 1})
        for region in territories:
            if subject[:9] in active[region]:
                output.append(record("ademe_syderep", region, subject, "enregistrement_rep",
                    f"Inscription dans le registre ADEME pour la filière REP {scope}. Contexte réglementaire.",
                    url, None, identifier))
    return output, meta


def decp_feed(territories, active, revision):
    catalog = CATALOG + "donnees-essentielles-de-la-commande-publique-fichiers-consolides"
    meta, unchanged = ods_metadata(DECP_API, catalog, revision)
    if unchanged:
        return None, meta
    output = []
    suppliers = ("titulaire_id_1", "titulaire_id_2", "titulaire_id_3")
    fields = ("id", "codecpv", "acheteur_id", "datenotification", "lieuexecution_code", *suppliers)
    lower_bound = f"{date.today().year - 1}-01-01"
    for region in territories:
        where = f'startswith(lieuexecution_code,"{region}") AND datenotification >= "{lower_bound}"'
        for row in ods_export(DECP_API, where, fields):
            event_date = date_value(row["datenotification"])
            if not (row["id"] and row["acheteur_id"] and event_date):
                continue
            # Use only the CPV family, not the free-text title that may contain personal data.
            scope = MARKET_SCOPE.get((row["codecpv"] or "")[:2])
            caption = f"Titulaire d’un marché de {scope}" if scope else "Titulaire d’un marché public"
            for field in suppliers:
                siret = digits(row[field])
                if not siret or siret[:9] not in active[region]:
                    continue
                conditions = [
                    f"id={json.dumps(row['id'])}", f"acheteur_id={json.dumps(row['acheteur_id'])}",
                    f"datenotification=date'{event_date}'", f'{field}="{siret}"',
                    f"lieuexecution_code={json.dumps(row['lieuexecution_code'])}",
                ]
                if row["codecpv"]:
                    conditions.append(f"codecpv={json.dumps(row['codecpv'])}")
                url = with_query(DECP_API + "/records", {"where": " AND ".join(conditions), "limit": 5})
                output.append(record("decp", region, siret, "marche_public_notifie",
                    f"{caption}, avec exécution en {REGIONS[region]}.",
                    url, event_date, f"{row['acheteur_id']}:{row['id']}:{event_date}:{row['codecpv'] or ''}"))
    return output, meta


def alim_feed(territories, active, revision):
    catalog = CATALOG + "resultats-des-controles-officiels-sanitaires-dispositif-dinformation-alimconfiance-1"
    meta, unchanged = ods_metadata(ALIM_API, catalog, revision)
    if unchanged:
        return None, meta
    output = []
    columns = ("siret", "code_commune", "date_inspection")
    for region in territories:
        for row in ods_export(ALIM_API, f'startswith(code_commune,"{region}")', columns):
            siret, event_date = digits(row["siret"]), date_value(row["date_inspection"])
            if not (siret and event_date and siret[:9] in active[region]):
                continue
            url = with_query(ALIM_API + "/records", {
                "where": f'siret="{siret}" AND code_commune="{row["code_commune"]}" AND date_inspection=date\'{event_date}\'',
                "select": ",".join(columns), "limit": 5,
            })
            output.append(record("alim_confiance", region, siret, "contexte_etablissement",
                "Activité alimentaire d’un établissement documentée dans Alim’confiance, pour le contexte interne.",
                url, event_date, f"{siret}:{event_date}"))
    return output, meta


FEEDS = {
    "agence_bio": bio_feed, "hve": hve_feed, "decp": decp_feed,
    "alim_confiance": alim_feed, "ademe_syderep": ademe_feed,
    "rge": partial(rge_feed, helpers=sys.modules[__name__]),
    "icpe": partial(icpe_feed, helpers=sys.modules[__name__]),
    "transport_routier": partial(transport_feed, helpers=sys.modules[__name__]),
    "formation_pro": partial(formation_feed, helpers=sys.modules[__name__]),
}


def registry_territories(path, territories):
    identifiers = {region: set() for region in territories}
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        sql = f"""SELECT DISTINCT c.siren, e.siret, substr(e.commune_code, 1, 3) AS region
            FROM companies c JOIN establishments e ON c.siren = e.siren
            WHERE c.administrative_status = 'A' AND c.diffusion_status = 'O'
            AND e.administrative_status = 'A' AND e.diffusion_status = 'O'
            AND substr(e.commune_code, 1, 3) IN ({','.join('?' for _ in territories)})"""
        for siren, siret, territory in db.execute(sql, tuple(territories)):
            if digits(siren, (9,)):
                identifiers[territory].add(siren)
                if digits(siret) and siret.startswith(siren):
                    identifiers[territory].add(siret)
    return identifiers


def read_cache(path):
    if not path.exists():
        return {"schemaVersion": 1, "observedAt": None, "companies": {}, "coverage": {}}
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if data.get("schemaVersion") != 1 or not isinstance(data.get("companies"), dict):
        raise ValueError("Le cache existant ne présente pas le schéma versionné attendu.")
    data.setdefault("coverage", {})
    return data


def previous_revision(data, source, territories):
    coverage = data["coverage"].get(source, {})
    versions = {coverage.get("byRegion", {}).get(region, {}).get("version") for region in territories}
    return versions.pop() if len(versions) == 1 else None


def entries_for_refresh(data, updates, territories, observed_at):
    all_companies = defaultdict(list)
    membership = set(territories)
    replaced = {source for source, (rows, _) in updates.items() if rows is not None}
    # The v1 predecessor was the Guadeloupe-only prototype. Mark its rows explicitly.
    for siren, rows in data["companies"].items():
        for item in rows:
            region = item.get("territory", "971")
            source = item.get("source")
            if source not in replaced or region not in membership:
                all_companies[siren].append({
                    **item, "territory": region, "observedAt": item.get("observedAt", data["observedAt"]),
                    "sourceType": item.get("sourceType", SOURCE_TYPES.get(source, "context")),
                })
    for source, (rows, meta) in updates.items():
        coverage = data["coverage"].setdefault(source, {})
        current = coverage.setdefault("byRegion", {})
        counts = Counter(item["territory"] for _, item in rows) if rows is not None else None
        for region in territories:
            previous = current.get(region, {})
            current[region] = {
                "observedAt": observed_at, "version": meta.get("version"),
                "recordCount": counts[region] if counts is not None else previous.get("recordCount", 0),
            }
        coverage.update({
            "regions": sorted(current), "observedAt": min(item["observedAt"] for item in current.values()),
            "catalogUrl": meta["catalogUrl"], "license": meta["license"],
        })
        if rows is not None:
            for siren, item in rows:
                all_companies[siren].append({**item, "observedAt": observed_at})
    for siren, rows in all_companies.items():
        unique = {}
        for item in rows:
            key = (item["source"], item["territory"], item.get("sourceRecord") or item["url"],
                   item.get("referenceDate"), item["category"])
            unique[key] = item
        # Recent triggers are preferred. Retain several per feed without filling a company's prompt.
        priority = {"trigger": 2, "discovery": 1, "context": 0}
        ordered = sorted(unique.values(), key=lambda item: (
            priority.get(item.get("sourceType"), 0), item.get("referenceDate") or "", item["url"],
        ), reverse=True)
        limited = Counter()
        all_companies[siren] = []
        for item in ordered:
            key = (item["source"], item["territory"])
            if limited[key] < 4:
                all_companies[siren].append(item)
                limited[key] += 1
    data["companies"] = dict(sorted(all_companies.items()))
    if updates:
        data["observedAt"] = observed_at
    return data


def publish_cache(path, data):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as handle:
        staged = Path(handle.name)
    try:
        staged.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        for attempt in range(4):
            try:
                os.replace(staged, path)
                break
            except PermissionError:
                if attempt == 3:
                    raise
                time.sleep(.15)
    finally:
        staged.unlink(missing_ok=True)


def refresh(path, registry, territories, selected):
    active = registry_territories(registry, territories)
    if any(not active[region] for region in territories):
        raise ValueError("Le stock Sirene est vide sur au moins un territoire demandé.")
    path.parent.mkdir(parents=True, exist_ok=True)
    lock = path.with_suffix(path.suffix + ".lock")
    handle = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    try:
        with os.fdopen(handle, "w", encoding="ascii") as lockfile:
            lockfile.write(str(os.getpid()))
        data = read_cache(path)
        updates, errors = {}, {}
        with ThreadPoolExecutor(max_workers=4) as pool:
            futures = {pool.submit(FEEDS[source], territories, active,
                                   previous_revision(data, source, territories)): source for source in selected}
            for future in as_completed(futures):
                source = futures[future]
                try:
                    updates[source] = future.result()
                except (OSError, ValueError, TypeError, KeyError) as error:
                    errors[source] = str(error)
        if updates:
            timestamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
            data = entries_for_refresh(data, updates, territories, timestamp)
            publish_cache(path, data)
        counts = Counter(item["source"] for rows in data["companies"].values()
                         for item in rows if item.get("territory", "971") in territories)
        return {"regions": sorted(territories), "updated": sorted(updates), "errors": errors,
                "sirens": len(data["companies"]), "evidenceCounts": dict(sorted(counts.items()))}
    finally:
        lock.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--regions", nargs="+", choices=REGIONS, default=["971"])
    parser.add_argument("--sources", nargs="+", choices=FEEDS, default=list(FEEDS))
    parser.add_argument("--registry", type=Path, default=ROOT / "data/antilles-guyane-enterprises.sqlite")
    parser.add_argument("--output", type=Path, default=ROOT / "data/private/agro971-public-evidence.json")
    args = parser.parse_args()
    try:
        result = refresh(args.output, args.registry, sorted(set(args.regions)), sorted(set(args.sources)))
    except (OSError, ValueError, sqlite3.Error) as error:
        parser.exit(1, f"Actualisation impossible : {error}\n")
    print(json.dumps(result, ensure_ascii=False))
    return 2 if result["errors"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
