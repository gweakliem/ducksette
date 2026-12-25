# Milestone 7 results — prepare CLI (raw -> Parquet layout -> frozen DuckLake catalog)

Verified 2026-12-25 locally (DuckDB 1.5.4 over HTTP Range to `localhost:8787`) and in
Chromium against R2.

## CLI

`prepare/` is a small Python package (`uv run --project prepare ducksette-prepare`, also
`pnpm prepare:build` / `pnpm prepare:catalog`), pinned to `duckdb==1.5.4` for the same reason
as `build_lake.py`: the catalog must be readable by DuckDB-Wasm.

```
ducksette-prepare build   <spec.json> [--out DIR] [--base-url URL] [--no-catalog]
ducksette-prepare catalog <spec.json> [--out DIR] [--base-url URL]
```

`config/prepare/nyc-taxi.json` describes the demo dataset:

```json
{
  "dataset": "nyc-taxi",
  "base_url": "https://pub-76caa2ddfbf34e93ae1e924bc8564c87.r2.dev/prepared",
  "out": "data/prepared",
  "tables": [{
    "name": "yellow_trips_2024_01",
    "input": "data/taxi/yellow_tripdata_2024-01.parquet",
    "format": "parquet",
    "sort_by": ["tpep_pickup_datetime"],
    "partitions": ["payment_type"],
    "row_group_size": 122880,
    "compression": "zstd"
  }]
}
```

- Inputs can be Parquet, CSV (`read_csv_auto`) or JSON (`read_json_auto`); `input` may be a
  path, glob or list. Format is inferred from the extension unless `format` is set.
- `build` writes `<out>/parquet/<table>/...` with `COPY ... TO` using `PARTITION_BY`
  (Hive-style `payment_type=1/part_0.parquet`), `ROW_GROUP_SIZE`, `COMPRESSION` and
  `FILENAME_PATTERN 'part_{i}'`. `ORDER BY` uses `SET threads=1` so row groups are globally
  sorted (monotonic min/max stats).
- The catalog is created with an explicit schema from `DESCRIBE` of the input (so partition
  columns are in the DuckLake schema even though Hive files omit them) and each file is added
  with `ducklake_add_data_files(..., hive_partitioning := true)`. Row counts are verified
  against the written files before the command succeeds.
- `catalog` rebuilds only the `.ducklake` file from Parquet already on disk — needed after
  uploading or when changing `base_url`, because `ducklake_add_data_files` HTTP-HEADs every
  file URL (it cannot be built before the files are reachable; `allow_missing` does not skip
  the check).
- `scripts/upload-data.ts` now accepts a directory and uploads it recursively (keys are
  `<prefix>/<relative path>`), so `pnpm upload:data data/prepared/parquet prepared/parquet`
  publishes the tree.

## Measured: NYC taxi (2,964,624 rows)

- Layout: 5 Parquet files (one per `payment_type` 0–4), 39.9 MB total (38.1 MiB) vs 49.96 MB
  original single file; 30 row groups (payment_type 0: 2, 1: 20, 2: 6, 3: 1, 4: 1).
- `pnpm prepare:build ... --base-url http://localhost:8787/prepared` ran in a few seconds;
  catalog `data/prepared/lake/nyc-taxi.ducklake` is 4.47 MB (DuckLake stores per-column
  row-group stats, which is also why the old catalog was the same size).
- R2: uploaded 5 Parquet files under `prepared/parquet/...`, rebuilt the catalog with the R2
  base URL, uploaded it to `prepared/lake/nyc-taxi.ducklake`; `config/datasets.json` now
  points at the prepared catalog.

Pruning (native DuckDB 1.5.4 over HTTP to `localhost:8787`, catalog warmed, `/__stats`
reset before each query, `EXPLAIN ANALYZE` file count):

| query (sum of `fare_amount`) | files read | rows | requests | bytes |
| --- | --- | --- | --- | --- |
| `WHERE payment_type = 0` | 1 | 140,162 | 6 | 1.05 MB |
| `WHERE payment_type = 0 AND pickup in 2024-01-02` | 1 | 2,158 | 1 | 0.24 MB |
| no filter | 5 | 2,964,624 | 32 | 2.81 MB |

So the partition column skips the other four files and the sorted row groups let a one-day
window read one range (0.24 MB vs 1.05 MB for the whole partition). `count(*)` is answered
from catalog metadata (0 data bytes).

## Verified in Chromium against R2 (prepared catalog)

- `/d/nyc-taxi/yellow_trips_2024_01`: 2,964,624 rows; count 137 ms, page 4008 ms, facets
  3169 ms.
- `?f.payment_type=1&sort=fare_amount&order=desc`: 2,319,046 rows; count 435 ms, page
  10283 ms, facets 11096 ms; rows sorted descending; `payment_type` facet rendered (1183 ms).
- `/profile`: 19 columns · 2,964,624 rows · SUMMARIZE 23,720 ms (same as before).
- `/q/nyc-taxi/trips_by_hour`: 24 rows · 4784 ms, 2 SVG charts with captions.
- `/q/nyc-taxi/top_zones`: 10 rows · 1531 ms, 1 SVG chart.
- `/q/nyc-taxi/fare_threshold?min_fare=50&_format=json`: 5 rows, `params {min_fare: "50"}`,
  `charts [payment_type_bar]`.
- `pnpm typecheck` and `pnpm generate` pass.
- Error paths: unknown sort column, empty `tables`, and `catalog` with no Parquet on disk all
  exit 1 with a clear message; a CSV input with `--no-catalog` works.

## Limits / next

- The catalog embeds absolute URLs, so changing the host requires `catalog` + re-upload.
- No deploy/upload step inside the CLI yet (upload is `pnpm upload:data <dir> <prefix>`).
- Optional summary `.duckdb` (rollups, facet counts, sample for instant landing pages) from
  the design notes is not built yet.
- Only one input schema per table; schema evolution across files is not handled.
- Next: deploy step or summary artifact; table-view charts remain deferred.
