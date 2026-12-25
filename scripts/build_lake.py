#!/usr/bin/env python3
"""Build a Frozen DuckLake catalog whose tables point at already-published Parquet files.

Follows https://ducklake.select/2025/10/24/frozen-ducklake/ :
  ATTACH local catalog -> CREATE TABLE ... WITH NO DATA -> ducklake_add_data_files(https URL)

The catalog file is tiny and safe to copy to object storage; the Parquet files stay where
they are and are addressed by their public HTTPS (or local dev HTTP) URLs.

Pin the writer DuckDB to the version of the engine that will read the lake: the
DuckDB-Wasm build used by the app is DuckDB v1.5.4, and newer DuckDB releases write
catalog files it cannot open (storage version 999 vs max 68). So run with
duckdb==1.5.4, not the newest release.

Usage:
  uv run --no-project --with duckdb==1.5.4 scripts/build_lake.py \
    --catalog data/lake/nyc-taxi.ducklake \
    --base-url http://localhost:8787 \
    --table yellow_trips_2024_01=taxi/yellow_tripdata_2024-01.parquet

  # two parquet files in one table
  --table trips=part-1.parquet,part-2.parquet
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import duckdb


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--catalog", required=True, help="local path of the .ducklake catalog to write")
    p.add_argument(
        "--base-url",
        required=True,
        help="public base URL where the Parquet files are served (no trailing slash)",
    )
    p.add_argument(
        "--table",
        action="append",
        required=True,
        metavar="NAME=relative/path.parquet[,relative/path2.parquet]",
        help="table name and one or more Parquet paths relative to --base-url",
    )
    p.add_argument(
        "--data-path",
        default=None,
        help="unused DATA_PATH stored in the catalog (default: a local _unused dir beside the catalog; "
        "must be local because DuckLake checks it and HTTPFileSystem has no DirectoryExists)",
    )
    p.add_argument(
        "--ducklake-version",
        default=None,
        choices=["1.0", "1.1"],
        help="optional catalog format version (only newer ducklake extensions accept this option)",
    )
    return p.parse_args()


def main() -> int:
    args = parse_args()
    base = args.base_url.rstrip("/")
    tables: list[tuple[str, list[str]]] = []
    for spec in args.table:
        if "=" not in spec:
            sys.exit(f"bad --table {spec!r}: expected NAME=path[,path]")
        name, paths = spec.split("=", 1)
        tables.append((name.strip(), [p.strip() for p in paths.split(",") if p.strip()]))

    catalog = Path(args.catalog)
    catalog.parent.mkdir(parents=True, exist_ok=True)
    catalog.unlink(missing_ok=True)

    con = duckdb.connect()
    con.sql("INSTALL ducklake")
    con.sql("LOAD ducklake")
    con.sql("INSTALL httpfs")
    con.sql("LOAD httpfs")

    # The DATA_PATH is never written to (tables stay empty); every data file is added explicitly
    # with its public URL, so DATA_PATH only needs to be an existing local directory.
    data_path = Path(args.data_path) if args.data_path else catalog.parent / "_unused"
    data_path.mkdir(parents=True, exist_ok=True)
    version_opt = f", DUCKLAKE_VERSION '{args.ducklake_version}'" if args.ducklake_version else ""
    con.sql(f"ATTACH 'ducklake:{catalog}' AS lake (DATA_PATH '{data_path}/'{version_opt})")

    for name, paths in tables:
        if not paths:
            sys.exit(f"table {name!r} has no files")
        first_url = f"{base}/{paths[0].lstrip('/')}"
        # WITH NO DATA: take the schema from the first Parquet file, write no rows.
        con.sql(f"CREATE TABLE lake.{name} AS SELECT * FROM read_parquet('{first_url}') WITH NO DATA")
        for rel in paths:
            url = f"{base}/{rel.lstrip('/')}"
            con.sql(f"CALL ducklake_add_data_files('lake', '{name}', '{url}')")
        rows = con.sql(f"SELECT count(*) FROM lake.{name}").fetchall()[0][0]
        files = con.sql(f"SELECT count(*) FROM ducklake_list_files('lake', '{name}')").fetchall()[0][0]
        print(f"{name}: {files} file(s), {rows} rows")

    con.sql("DETACH lake")
    con.close()

    size = catalog.stat().st_size
    print(f"wrote {catalog} ({size} bytes); publish it under {base}/lake/{catalog.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
