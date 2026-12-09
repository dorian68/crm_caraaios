#!/usr/bin/env python3
"""Build the compact, ordered serving layer for frequently activated prospects."""

from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path

import duckdb


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / "data" / "prospects-db" / "prospects_master.duckdb"
DEFAULT_BODACC_DB = ROOT / "data" / "bodacc-guadeloupe.sqlite"
DEFAULT_FINANCIAL_DB = ROOT / "data" / "detailed-financial-statements.sqlite"
DEFAULT_GOLD_OUTPUT = ROOT / "data" / "prospects-db" / "prospect_factory_gold.parquet"
DEFAULT_ALL_OUTPUT = ROOT / "data" / "prospects-db" / "prospect_factory_all.parquet"
DEFAULT_BROWSE_OUTPUT = ROOT / "data" / "prospects-db" / "prospect_factory_browse.parquet"
DEFAULT_BROWSE_LIMIT = 100_000

EMAIL_VALID = r"regexp_full_match(lower(trim(coalesce(email, ''))), '[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]{2,}')"
PHONE_VALID = r"length(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g')) BETWEEN 7 AND 15"
IDENTIFIED = r"trim(coalesce(company_name, '')) <> '' AND trim(coalesce(dedupe_key, '')) <> ''"
TRACEABLE = r"trim(coalesce(record_origin, '')) <> '' AND trim(coalesce(source_type, '')) <> '' AND trim(coalesce(source_urls, '')) <> ''"
JOINABLE = r"(trim(coalesce(siren, '')) <> '' OR trim(coalesce(siret, '')) <> '' OR trim(coalesce(business_id, '')) <> '' OR trim(coalesce(address, '')) <> '')"
DATED = r"(trim(coalesce(source_reference_date, '')) <> '' OR trim(coalesce(retrieved_at, '')) <> '')"


def sql_path(path: Path) -> str:
    return str(path).replace("'", "''")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--database", type=Path, default=DEFAULT_DB)
    parser.add_argument("--bodacc-db", type=Path, default=DEFAULT_BODACC_DB)
    parser.add_argument("--financial-db", type=Path, default=DEFAULT_FINANCIAL_DB)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--scope", choices=("gold", "all", "browse"), default="gold")
    parser.add_argument("--all-serving", type=Path, default=DEFAULT_ALL_OUTPUT)
    parser.add_argument("--browse-limit", type=int, default=DEFAULT_BROWSE_LIMIT)
    args = parser.parse_args()
    database = args.database.resolve()
    default_output = {
        "gold": DEFAULT_GOLD_OUTPUT,
        "all": DEFAULT_ALL_OUTPUT,
        "browse": DEFAULT_BROWSE_OUTPUT,
    }[args.scope]
    output = (args.output or default_output).resolve()
    temporary = output.with_suffix(output.suffix + ".partial")
    if not database.exists():
        raise SystemExit(f"DuckDB introuvable: {database}")
    if args.scope == "browse" and not 1 <= args.browse_limit <= 1_000_000:
        raise SystemExit("--browse-limit doit être compris entre 1 et 1 000 000")
    output.parent.mkdir(parents=True, exist_ok=True)
    if temporary.exists():
        temporary.unlink()

    started = time.perf_counter()
    connection = duckdb.connect(str(database), read_only=True)
    connection.execute("SET threads=4")
    connection.execute("SET memory_limit='4GB'")
    connection.execute("SET preserve_insertion_order=false")
    connection.execute("SET max_temp_directory_size='16GB'")
    connection.execute("SET temp_directory='{}'".format(sql_path(output.parent / ".prospect-factory-tmp")))
    capital_sources: list[str] = []
    if args.bodacc_db.resolve().exists():
        capital_sources.append(
            f"""
            SELECT regexp_replace(coalesce(siren, ''), '[^0-9]', '', 'g') AS capital_siren,
                   try_cast(capital AS DOUBLE) AS capital_social,
                   coalesce(nullif(trim(capital_currency), ''), 'EUR') AS capital_currency,
                   try_cast(publication_date AS DATE) AS capital_reference_date,
                   'BODACC' AS capital_source,
                   2 AS source_priority
            FROM sqlite_scan('{sql_path(args.bodacc_db.resolve())}', 'bodacc_events')
            WHERE capital IS NOT NULL
              AND regexp_replace(coalesce(siren, ''), '[^0-9]', '', 'g') <> ''
            """
        )
    if args.financial_db.resolve().exists():
        capital_sources.append(
            f"""
            SELECT regexp_replace(coalesce(siren, ''), '[^0-9]', '', 'g') AS capital_siren,
                   try_cast(capital AS DOUBLE) AS capital_social,
                   'EUR' AS capital_currency,
                   try_cast(closing_date AS DATE) AS capital_reference_date,
                   'Comptes annuels détaillés' AS capital_source,
                   1 AS source_priority
            FROM sqlite_scan('{sql_path(args.financial_db.resolve())}', 'detailed_financial_statements')
            WHERE capital IS NOT NULL
              AND date_quality = 'published'
              AND regexp_replace(coalesce(siren, ''), '[^0-9]', '', 'g') <> ''
            """
        )
    capital_cte = """
      capital_observations AS (
        SELECT * FROM (
          {sources}
        ) observations
      ),
      capital_latest AS (
        SELECT capital_siren, capital_social, capital_currency, capital_reference_date, capital_source,
               row_number() OVER (
                 PARTITION BY capital_siren
                 ORDER BY capital_reference_date DESC NULLS LAST, source_priority DESC
               ) AS capital_rank
        FROM capital_observations
      )
    """.format(sources=" UNION ALL ".join(capital_sources) if capital_sources else "SELECT NULL::VARCHAR AS capital_siren, NULL::DOUBLE AS capital_social, NULL::VARCHAR AS capital_currency, NULL::DATE AS capital_reference_date, NULL::VARCHAR AS capital_source, 0 AS source_priority WHERE FALSE")
    gold = f"({IDENTIFIED}) AND ({TRACEABLE}) AND ({DATED}) AND (({EMAIL_VALID}) OR ({PHONE_VALID}))"
    silver = f"({IDENTIFIED}) AND ({TRACEABLE}) AND ({JOINABLE}) AND NOT (({DATED}) AND (({EMAIL_VALID}) OR ({PHONE_VALID})))"
    bronze = f"({IDENTIFIED}) AND NOT (({TRACEABLE}) AND ({JOINABLE}))"
    certification = f"CASE WHEN {gold} THEN 'gold' WHEN {silver} THEN 'silver' WHEN {bronze} THEN 'bronze' ELSE 'blocked' END"
    if args.scope == "browse":
        all_serving = args.all_serving.resolve()
        if not all_serving.exists():
            raise SystemExit(
                f"Couche complète introuvable: {all_serving}. "
                "Exécuter d'abord le build --scope all."
            )
        if all_serving == output:
            raise SystemExit("La sortie browse doit être distincte de la couche complète.")
        connection.execute(
            f"""
            COPY (
              SELECT *
              FROM read_parquet('{sql_path(all_serving)}')
              ORDER BY lead_score_int DESC, id ASC
              LIMIT {args.browse_limit}
            ) TO '{sql_path(temporary)}'
            (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 100000)
            """
        )
    else:
        scope_filter = gold if args.scope == "gold" else "TRUE"
        # The serving query sorts each requested page with keyset pagination.
        # Avoid sorting the entire 25M-row export here: it creates several
        # gigabytes of temporary spill without improving read correctness.
        connection.execute(
            f"""
            COPY (
              WITH {capital_cte}
              SELECT
                id, dedupe_key, company_name, commercial_name, country, territory, region, city, vertical,
                activity_category, activity_detail, employee_count, employee_range, employee_min, employee_max,
                employee_data_type, employee_scope, employee_year, contact_name, email, phone, website, fax,
                website_status, no_website_signal, google_review_count, google_rating, google_maps_url,
                coalesce(try_cast(lead_score AS INTEGER), 0) AS lead_score_int,
                priority_segment, record_origin, source_type, source_urls, source_reference_date,
                retrieved_at, administrative_status, siren, siret, business_id, address, postal_code,
                creation_date, legal_category, employer_status, persona, icp, approach_angle, source_count,
                data_quality, employee_data_status,
                cap.capital_social, cap.capital_currency, cap.capital_reference_date, cap.capital_source,
                {EMAIL_VALID} AS email_valid_shape,
                {PHONE_VALID} AS phone_valid_shape,
                trim(coalesce(website, '')) <> '' AS website_observed,
              {TRACEABLE} AS traceable,
              {JOINABLE} AS joinable,
              {DATED} AS dated,
              {certification} AS certification
              FROM prospects_unique AS p
              LEFT JOIN capital_latest AS cap
                ON regexp_replace(coalesce(p.siren, ''), '[^0-9]', '', 'g') = cap.capital_siren
               AND cap.capital_rank = 1
              WHERE {scope_filter}
            ) TO '{sql_path(temporary)}'
            (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 100000)
            """
        )
    connection.close()
    os.replace(temporary, output)
    elapsed_ms = round((time.perf_counter() - started) * 1000)
    validation = duckdb.connect()
    row_count = validation.execute("SELECT count(*) FROM read_parquet(?)", [str(output)]).fetchone()[0]
    if args.scope == "browse":
        source_count = validation.execute(
            "SELECT count(*) FROM read_parquet(?)", [str(args.all_serving.resolve())]
        ).fetchone()[0]
        expected = min(source_count, args.browse_limit)
        if row_count != expected:
            raise SystemExit(f"Couche browse incomplète: {row_count} lignes au lieu de {expected}")
    validation.close()
    print(json.dumps({"scope": args.scope, "output": str(output), "rows": row_count, "bytes": output.stat().st_size, "elapsedMs": elapsed_ms}, ensure_ascii=False))


if __name__ == "__main__":
    main()
