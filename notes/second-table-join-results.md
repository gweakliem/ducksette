# Milestone 12: second table and a join

Added the NYC TLC taxi zone lookup as a second table in the `nyc-taxi` dataset and a
canned query that joins trips to it. Both tables live in the same frozen DuckLake
(`nyc-taxi.ducklake`), because a dataset page attaches one lake/catalog; a join across
two top-level datasets would require the SPA to attach both lakes.

## Source and layout

- Source: `https://d37ci6vzurychx.cloudfront.net/misc/taxi_zone_lookup.csv`
  (265 rows, 4 columns, 3,887-byte raw CSV). Saved at `data/taxi/taxi_zone_lookup.csv`
  (same TLC CloudFront host as the January 2024 trip parquet).
- Schema inferred from CSV: `LocationID BIGINT`, `Borough VARCHAR`, `Zone VARCHAR`,
  `service_zone VARCHAR`. No NULLs in Borough/Zone; `LocationID` is unique across 265 rows.
- Prepare spec (`config/prepare/nyc-taxi.json`) adds `taxi_zones`: `format: csv`,
  unpartitioned, `sort_by: ["LocationID"]`.
- Layout: `data/prepared/parquet/taxi_zones/part_0.parquet` (3,887 bytes, 1 row group,
  265 rows); the trip table is unchanged (5 files, 2,964,624 rows, 38.1 MB).
- Rebuilt catalog: `data/prepared/lake/nyc-taxi.ducklake` 4,993,024 bytes with both tables.
- Rebuilt summary: `data/prepared/summary/nyc-taxi.duckdb` 1,585,152 bytes;
  `tables` has rows for both tables, `taxi_zones` has 4 facet columns and 100 sample rows.

Prepare bug fixed while doing this: without `PARTITION_BY`, DuckDB's
`COPY ... TO '<out>/parquet/<table>'` writes a **regular file** at that path rather than
a directory, even with `FILENAME_PATTERN`, so `scan_table` found no Parquet files on the
next step. `write_table` now writes unpartitioned tables explicitly to
`<out>/parquet/<table>/part_0.parquet` (and handles an existing stale file at the old
path), while partitioned tables keep the `part_{i}` pattern under Hive partitions.
`pnpm deploy` then ran end-to-end for the first time (build Parquet -> upload 6 files ->
build catalog -> upload -> build summary -> upload -> HEAD-verify all public URLs; 10.1 s).

## SPA

- `config/datasets.json`: second table `taxi_zones` with title, facets
  `["Borough", "service_zone"]`, sortable `["Zone", "Borough", "LocationID"]`.
- New canned query `trips_by_borough`:
  `taxi.yellow_trips_2024_01 t JOIN taxi.taxi_zones z ON t.PULocationID = z.LocationID`,
  grouped by `z.Borough`, returns trips / avg_fare / avg_distance, ordered by trips,
  with a horizontal bar chart (`trips_by_borough_bar`) and fare/distance tooltips.
- `/d/nyc-taxi/taxi_zones` uses the summary artifact for unfiltered count, facets and
  default page; `/profile` uses the summary stats (`source: summary`, `elapsedMs: 16`).
- Filtered zones (`f.Borough=Queens`) and page 2 go live, as expected; both return the
  same 265-row total and page 2 starts at `LocationID` 26.
- Join query local cold/warm: `8 rows` in ~1.6-1.8 s (both tables in the same DuckLake;
  the zone parquet is a single tiny file).

Local join output (verified against the raw CSV/parquet with DuckDB 2.0.1):

| borough | trips | avg_fare | avg_distance |
| --- | ---: | ---: | ---: |
| Manhattan | 2,646,948 | 14.71 | 2.66 |
| Queens | 273,128 | 49.84 | 12.30 |
| Brooklyn | 25,258 | 28.50 | 13.11 |
| Unknown | 10,360 | 21.23 | 3.09 |
| Bronx | 6,905 | 32.44 | 6.55 |
| N/A | 1,658 | 82.33 | 4.43 |
| EWR | 295 | 88.18 | 1.08 |
| Staten Island | 72 | 43.75 | 6.74 |

All 2,964,624 pickups resolve to a zone (`PULocationID` 1..265); totals match the trip
table exactly. The borough labels come straight from the lookup (`Unknown`, `N/A`, `EWR`).

## Verification

- `pnpm prepare:build` -> `pnpm deploy` -> all eight public URLs returned HTTP 200.
- `pnpm typecheck` and `pnpm generate` passed.
- Local browser: zones page `rows 1–25 of 265 · count 10 ms (summary) · page 67 ms
  (summary) · facets 23 ms (summary)`; profile summary; joined query chart rendered
  (16 paths, 8 boroughs); filtered zones and page 2 live.
- Pages run `52055596060` (head `d9fbe6e`) succeeded (build 21 s, deploy 15 s).
- Live: `/d/nyc-taxi/taxi_zones` `rows 1–25 of 265 · count 12 ms (summary) · page 58 ms
  (summary) · facets 27 ms (summary)`; page 2 JSON `total: 265`, sources
  `{count: summary, rows: live, facets: summary}`, first IDs `[26, 27, 28]`.
- Live join query `/q/nyc-taxi/trips_by_borough`: `8 rows` in 21,029 ms cold and 2,143 ms
  warm; JSON `elapsedMs: 2247`; chart SVG 16 paths with all 8 borough labels (Manhattan
  2,646,948, Queens 273,128, ...); values match the local cross-check.

## Note on scope

A top-level second dataset is still not present: `config/datasets.json` has one dataset
(`nyc-taxi`) with two tables. The join exercise needs shared lake attachment, so the
lookup belongs in the same dataset. A separate dataset would test dataset switching/catalog
independence but not a SQL join.
