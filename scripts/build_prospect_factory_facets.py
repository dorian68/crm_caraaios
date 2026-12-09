#!/usr/bin/env python3
"""Build the exact compact cube used by Prospect Factory cascading filters."""

from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path

import duckdb


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SOURCE = ROOT / "data" / "prospects-db" / "prospect_factory_all.parquet"
DEFAULT_OUTPUT = ROOT / "data" / "prospects-db" / "prospect_factory_facets.parquet"


def sql_path(path: Path) -> str:
    return str(path).replace("'", "''")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    source = args.source.resolve()
    output = args.output.resolve()
    temporary = output.with_suffix(output.suffix + ".partial")
    if not source.exists():
        raise SystemExit(f"Couche complète introuvable: {source}. Lancez d’abord prospects:serving:all.")
    output.parent.mkdir(parents=True, exist_ok=True)
    if temporary.exists():
        temporary.unlink()

    started = time.perf_counter()
    connection = duckdb.connect()
    connection.execute("SET threads=4")
    connection.execute("SET memory_limit='2GB'")
    connection.execute(
        f"""
        COPY (
          SELECT country, territory, vertical, record_origin, certification,
            coalesce(email_valid_shape, false) AS email_valid_shape,
            coalesce(phone_valid_shape, false) AS phone_valid_shape,
            coalesce(website_observed, false) AS website_observed,
            lead_score_int, count(*)::BIGINT AS row_count
          FROM read_parquet('{sql_path(source)}')
          GROUP BY ALL
          ORDER BY country, territory, vertical, record_origin, certification, lead_score_int
        ) TO '{sql_path(temporary)}' (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 50000)
        """
    )
    cube_rows, prospect_count = connection.execute(
        "SELECT count(*), sum(row_count) FROM read_parquet(?)", [str(temporary)]
    ).fetchone()
    expected_count = connection.execute("SELECT count(*) FROM read_parquet(?)", [str(source)]).fetchone()[0]
    if prospect_count != expected_count:
        raise RuntimeError(f"Cube incomplet: {prospect_count} lignes agrégées sur {expected_count}")
    connection.close()
    os.replace(temporary, output)
    print(
        json.dumps(
            {
                "output": str(output),
                "rows": cube_rows,
                "prospects": prospect_count,
                "bytes": output.stat().st_size,
                "elapsedMs": round((time.perf_counter() - started) * 1000),
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
