# Summary artifact results

Precomputed rollups, facet counts, column statistics and a sample, built by the
prepare CLI and attached read-only in DuckDB-Wasm for instant landing pages.

## What is built

`prepare/src/ducksette_prepare/summary.py` writes `<out>/summary/<dataset>.duckdb`
from the prepared Parquet layout. For the NYC taxi dataset:

- table: `yellow_trips_2024_01`, 2,964,624 rows, 19 columns
- file: `data/prepared/summary/nyc-taxi.duckdb`, 1,323,008 bytes
- build time: ~0.9 s (`uv run --project prepare ducksette-prepare summary config/prepare/nyc-taxi.json`)

Tables inside the summary DB:

| table/object | contents |
| --- | --- |
| `tables` | `table_name`, `row_count`, `column_count`, `sample_rows` |
| `column_stats` | the same columns `SUMMARIZE` returns, plus `table_name` and `ordinal_position` |
| `facets` | `table_name`, `column_name`, `value` (VARCHAR), `n`, `rank`, `truncated` — top 50 non-NULL values for every column with `approx_unique <= 500` (12 of 19 columns here) |
| `sample_<table>` | first 100 rows ordered by the table's first column, plus an internal `__summary_order` column so page-size slicing is a stable prefix |

The summary is built after the Parquet layout exists, so it does not require
the DuckLake catalog. `ducksette-prepare build` now builds Parquet, summary,
then catalog (each can be skipped: `--no-summary`, `--no-catalog`); the
standalone `ducksette-prepare summary` / `pnpm prepare:summary` rebuilds just
the summary. `scripts/deploy.ts` builds the summary after uploading the
catalog, uploads it to `<prefix>/summary/`, and HEAD-checks the public URL.

## How the SPA uses it

- `config/datasets.json` adds an optional `lake.summary` URL next to
  `lake.catalog`.
- `Engine.attachSummary(alias, url)` fetches the file into the Wasm virtual
  filesystem with `registerFileBuffer` and runs
  `ATTACH ... AS summary (READ_ONLY)`. The file is ~1.3 MB, so one GET is
  cheaper than range requests. `ensureSummary` in `lib/config/loader.ts`
  memoises the in-flight attach per engine+dataset and caches failure as
  `false`.
- Table page (`/d/<dataset>/<table>`):
  - unfiltered count comes from `summary.tables`
  - unfiltered facets come from `summary.facets` (values are stored as VARCHAR
    and coerced back using the Arrow column type); columns absent from the
    summary fall back to a live query
  - the default landing page (no filters, page 1, page size <= 100, default
    sort ascending) comes from `summary.sample_<table>`
  - any filter, other sort, or page > 1 uses live queries for rows and
    filtered facets (unfiltered count still comes from summary when there are
    no filters)
- Profile page (`/d/<dataset>/<table>/profile`): column stats come from
  `summary.column_stats`; live `SUMMARIZE` is the fallback.
- The summary line and `_format=json` report which path was used
  (`sources: { count, rows, facets }` on the table JSON, `source` on the
  profile JSON; the HTML appends `(summary)`).
- When `lake.summary` is missing or the fetch/attach fails, every path falls
  back to the existing live queries; the failure is logged once with
  `console.warn`.

## Measured

Local Chromium, R2-hosted summary and frozen DuckLake (3M rows), after warm
browser cache unless noted.

| view | before | with summary |
| --- | --- | --- |
| `/d/nyc-taxi/yellow_trips_2024_01` count | 435 ms | 2–4 ms |
| landing page rows | 10,283 ms | 21–61 ms |
| landing facets (3 configured) | 11,096 ms | 7–12 ms |
| `/d/nyc-taxi/yellow_trips_2024_01/profile` | 23,720–24,768 ms | 13–17 ms |

Verified in Chromium:

- Landing JSON: `total` 2,964,624, 25 rows, `sources` all `summary`, facets
  `payment_type` (5 values: 1→2,319,046 …), `passenger_count` (10),
  `PULocationID` (50).
- Page sizes 25/50/100 return prefixes of the same 100-row sample
  (`rows25 == rows50[:25]`, `rows50 == rows100[:50]`, 19 columns).
- `page=2`, `sort=fare_amount&order=desc`, and `f.payment_type=1` keep count
  summary where safe and use live rows/facets; filtered views report
  `sources` all `live` and return the same filtered total (2,319,046).
- Profile JSON: `source: "summary"`, `elapsedMs` 17, 19 columns, rowCount
  2,964,624; HTML summary line "summary artifact 13 ms".
- Fallback test: pointing `lake.summary` at a missing URL made the table page
  load live (rows still 25, total 2,964,624, all three facets) instead of
  erroring.
- `pnpm typecheck` and `pnpm generate` pass.
- Live check on `https://eighty-twenty.net/ducksette/` after deploy: table page
  "rows 1–25 of 2,964,624 · count 13 ms (summary) · page 72 ms (summary) ·
  facets 28 ms (summary)"; profile "19 columns · 2,964,624 rows · summary
  artifact 83 ms" (`elapsedMs` 73 in JSON, `source: "summary"`).

## Caveats

- The summary samples rows ordered by the table's **first column** (VendorID
  for the taxi table), matching the table view's default sort. VendorID has
  only a few distinct values, so its ties are resolved arbitrarily; the
  stored `__summary_order` keeps the sample internally consistent (page sizes
  agree) but live rows after page 1 (or with a different sort) can order tied
  rows differently from the sample. This tie-instability already existed in
  the live paginated query.
- Facet values are stored as strings, so very large exact DECIMALs could lose
  trailing formatting; integer/string/boolean values coerce cleanly. Facets
  are only used unfiltered; filtered facet counts still require a live scan.
- Summary facets cover all columns with <= 500 distinct values, not only the
  currently configured facet columns, so adding a facet column to config
  works without rebuilding the summary (until `facet_max_distinct` changes).
- The summary is a snapshot of the prepared Parquet: rebuild and upload it
  whenever the data changes. `pnpm deploy` does both.
