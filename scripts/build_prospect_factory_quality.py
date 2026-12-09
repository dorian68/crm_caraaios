#!/usr/bin/env python3
"""Build the small, read-optimized quality snapshot used by Prospect Factory.

The 25M-row master remains untouched. The UI reads this JSON for global counters
and only queries DuckDB for explicitly filtered result pages.
"""

from __future__ import annotations

import argparse
import json
import time
from datetime import datetime, timezone
from pathlib import Path

import duckdb


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / "data" / "prospects-db" / "prospects_master.duckdb"
DEFAULT_OUTPUT = ROOT / "data" / "prospects-db" / "prospect_factory_quality_snapshot.json"


FLAGS_SQL = r"""
SELECT
  *,
  trim(coalesce(company_name, '')) <> '' AND trim(coalesce(dedupe_key, '')) <> '' AS identified,
  trim(coalesce(record_origin, '')) <> ''
    AND trim(coalesce(source_type, '')) <> ''
    AND trim(coalesce(source_urls, '')) <> '' AS traceable,
  regexp_full_match(lower(trim(coalesce(email, ''))), '[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]{2,}') AS email_valid_shape,
  length(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g')) BETWEEN 7 AND 15 AS phone_valid_shape,
  trim(coalesce(website, '')) <> '' AS website_observed,
  trim(coalesce(siren, '')) <> '' OR trim(coalesce(siret, '')) <> ''
    OR trim(coalesce(business_id, '')) <> '' OR trim(coalesce(address, '')) <> '' AS joinable,
  trim(coalesce(source_reference_date, '')) <> '' OR trim(coalesce(retrieved_at, '')) <> '' AS dated
FROM prospects_unique
"""


def rows_as_dicts(cursor: duckdb.DuckDBPyConnection) -> list[dict[str, object]]:
    columns = [item[0] for item in cursor.description]
    return [dict(zip(columns, row, strict=True)) for row in cursor.fetchall()]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--database", type=Path, default=DEFAULT_DB)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()

    started = time.perf_counter()
    database = args.database.resolve()
    output = args.output.resolve()
    if not database.exists():
        raise SystemExit(f"DuckDB introuvable: {database}")

    connection = duckdb.connect(str(database), read_only=True)
    connection.execute("SET threads=4")
    connection.execute("SET memory_limit='4GB'")

    summary_cursor = connection.execute(
        f"""
        WITH quality AS ({FLAGS_SQL})
        SELECT
          count(*) AS total,
          count_if(identified) AS identified,
          count_if(traceable) AS traceable,
          count_if(joinable) AS joinable,
          count_if(trim(coalesce(email, '')) <> '') AS email_observed,
          count_if(email_valid_shape) AS email_valid_shape,
          count_if(trim(coalesce(phone, '')) <> '') AS phone_observed,
          count_if(phone_valid_shape) AS phone_valid_shape,
          count_if(website_observed) AS website_observed,
          count_if(identified AND traceable AND joinable) AS enrichable,
          count_if(email_valid_shape OR phone_valid_shape) AS contact_candidate,
          count_if(identified AND traceable AND dated AND (email_valid_shape OR phone_valid_shape)) AS gold,
          count_if(identified AND traceable AND joinable AND NOT (dated AND (email_valid_shape OR phone_valid_shape))) AS silver,
          count_if(identified
            AND NOT (traceable AND dated AND (email_valid_shape OR phone_valid_shape))
            AND NOT (traceable AND joinable AND NOT (dated AND (email_valid_shape OR phone_valid_shape)))) AS bronze,
          count_if(NOT identified) AS blocked,
          count(DISTINCT dedupe_key) FILTER (WHERE trim(coalesce(dedupe_key, '')) <> '') AS distinct_dedupe_keys
        FROM quality
        """
    )
    summary = rows_as_dicts(summary_cursor)[0]

    dimension_query = """
      WITH quality AS (__FLAGS_SQL__)
      SELECT
        __DIMENSION__ AS value,
        count(*) AS total,
        count_if(email_valid_shape) AS email_candidates,
        count_if(phone_valid_shape) AS phone_candidates,
        count_if(website_observed) AS websites,
        count_if(identified AND traceable AND joinable) AS enrichable,
        count_if(identified AND traceable AND dated AND (email_valid_shape OR phone_valid_shape)) AS gold,
        count_if(identified AND traceable AND joinable AND NOT (dated AND (email_valid_shape OR phone_valid_shape))) AS silver,
        count_if(identified
          AND NOT (traceable AND dated AND (email_valid_shape OR phone_valid_shape))
          AND NOT (traceable AND joinable AND NOT (dated AND (email_valid_shape OR phone_valid_shape)))) AS bronze,
        count_if(NOT identified) AS blocked
      FROM quality
      GROUP BY 1
      ORDER BY total DESC
      LIMIT __LIMIT__
    """

    dimensions: dict[str, list[dict[str, object]]] = {}
    for name, expression, limit in (
        ("countries", "coalesce(nullif(trim(country), ''), 'Non renseigné')", 100),
        ("territories", "coalesce(nullif(trim(territory), ''), 'Non renseigné')", 150),
        ("origins", "coalesce(nullif(trim(record_origin), ''), 'Non renseigné')", 100),
        ("verticals", "coalesce(nullif(trim(vertical), ''), 'Non renseigné')", 100),
    ):
        dimensions[name] = rows_as_dicts(
            connection.execute(
                dimension_query.replace("__FLAGS_SQL__", FLAGS_SQL)
                .replace("__DIMENSION__", expression)
                .replace("__LIMIT__", str(limit))
            )
        )

    connection.close()
    payload = {
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "database": str(database),
        "elapsedMs": round((time.perf_counter() - started) * 1000),
        "definitions": {
            "bronze": "Identité exploitable pour analyse, mais provenance ou clé d'enrichissement incomplète.",
            "silver": "Identité traçable et joignable à d'autres sources; contact ou fraîcheur à confirmer.",
            "gold": "Identité traçable, observation datée et contact techniquement plausible; revalidation et opposition encore requises avant campagne.",
            "blocked": "Nom ou clé de déduplication absent; activation interdite tant que l'identité n'est pas réparée.",
            "emailValidShape": "Validation syntaxique uniquement; ne prouve ni délivrabilité ni consentement.",
            "phoneValidShape": "Longueur numérique plausible uniquement; ne prouve ni attribution ni consentement.",
        },
        "summary": summary,
        "dimensions": dimensions,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(output), "elapsedMs": payload["elapsedMs"], "total": summary["total"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
