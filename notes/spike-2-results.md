# Milestone 2 spike — frozen DuckLake in DuckDB-Wasm

Goal: a Frozen DuckLake catalog (metadata-only, Parquet stays where it is) that the
browser-only app can attach and query, first over the local Range server, then on R2.

## Versions

| Piece | Version |
| --- | --- |
| npm `@duckdb/duckdb-wasm` | 1.33.1-dev57.0 (bundles **DuckDB v1.5.4**) |
| Wasm `ducklake` extension | `v1.5.4`, fetched from extensions.duckdb.org at runtime (`INSTALL ducklake; LOAD ducklake`) |
| Catalog writer | Python `duckdb==1.5.4` (via `uv run --no-project --with duckdb==1.5.4`) |
| Native DuckDB CLI | v2.0.1 (can read the catalog; must **not** write it) |

## Findings

1. **The catalog writer must be DuckDB ≤ 1.5.4.** DuckDB 2.0.1 wrote the `.ducklake`
   catalog (a DuckDB database file) in storage version 999; DuckDB-Wasm v1.5.4 only
   reads storage versions 64–68, so `ATTACH` failed with
   `incompatible storage version 999` / `can only read between 64 and 68`.
   Building the catalog with Python `duckdb==1.5.4` (same engine as the Wasm build)
   attaches cleanly. The 1.5.4 `ducklake` extension also does not accept the
   `DUCKLAKE_VERSION` attach option (2.0.1 does), so the build script omits it by default.

2. **DATA_PATH must be a local directory at build time.** Passing the public HTTP URL as
   `DATA_PATH` fails at `ducklake_add_data_files` time with
   `HTTPFileSystem: DirectoryExists is not implemented!` — DuckLake checks that the data
   path exists. Since every file is added explicitly by absolute URL, `DATA_PATH` is never
   written to; the build script uses a local `_unused/` directory beside the catalog.

3. **Frozen-DuckLake attach syntax that works in Wasm:**
   ```sql
   INSTALL ducklake; LOAD ducklake;
   ATTACH 'ducklake:http://localhost:8787/lake/nyc-taxi.ducklake' AS taxi (READ_ONLY);
   SELECT count(*) FROM taxi.yellow_trips_2024_01;
   ```

4. **Byte ranges still hold through DuckLake.** The `ducklake` extension fetches both the
   catalog and the Parquet data through the same JS filesystem HTTP range path. Server log
   shows `206` range GETs for `/lake/nyc-taxi.ducklake` and
   `/taxi/yellow_tripdata_2024-01.parquet` (sizes 16 KB → 16 MB; total well under the
   49,961,641-byte Parquet file).

5. **Runtime extension download.** `ducklake` is not compiled into duckdb-wasm; `INSTALL
   ducklake` fetches `…/v1.5.4/wasm_eh/ducklake.duckdb_extension.wasm` from
   extensions.duckdb.org (~800 ms first load, then cached by the browser). Self-hosting the
   extension (custom_extension_repository) is the follow-up for fully offline static
   hosting.

## Local measurements (Chromium, http://localhost:3000/)

Page `/` with dataset `nyc-taxi` attached from `http://localhost:8787/lake/nyc-taxi.ducklake`:

| Step | ms |
| --- | --- |
| engine ready (fetch wasm, instantiate, connect) | 1151 |
| lake attached (ducklake extension load ~796) | 868 |
| `count(*)` over full table (2,964,624 rows) | 152 |
| first 20 rows | 257 |
| filtered count (`payment_type=1 AND passenger_count=1` → 1,812,609) | 194 |

Bytes for the full page's 5 statements: 54 range GETs, 35.0 MB total (catalog 4.47 MB,
Parquet ~30.5 MB of 50.0 MB = ~61%). A 5-statement probe (attach, tables, count, filtered
count, sample) moved 13.0 MB.

Catalog file size: 4,468,736 bytes (DuckDB database with schema, file list and column
statistics; the Parquet data is not copied).

## R2 status

The cloud half (`R2_BUCKET`, credentials, CORS) is still waiting on bucket access. The
catalog is a plain object: upload the Parquet files under `taxi/`, the catalog under
`lake/`, and point `lake.catalog` in `config/datasets.json` at its public HTTPS URL.
The plan for that is in `infra/r2-cors.json`, `scripts/upload-data.ts` and
`scripts/check-remote.ts`.
