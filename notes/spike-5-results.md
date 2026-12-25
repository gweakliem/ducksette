# Milestone 5 results — profile view (`SUMMARIZE`)

Verified 2026-12-25 in Chromium against R2 public URLs.

## Route and layout

- `/d/<dataset>/<table>/profile` — the table view moved from `[table].vue` to
  `[table]/index.vue` so `profile.vue` can live in the same folder; no parent layout file, so
  `/d/<ds>/<table>` and `/d/<ds>/<table>/profile` are sibling routes (no nested router view).
- Links: "Profile" next to the table name on the table page, "profile" next to each table on
  the index page, "Table view" and "JSON" on the profile page. `_format=json` on the profile
  page renders the JSON equivalent, same convention as the table view.
- State is just the route (`_format=json`); there are no filters or sort on the profile view.

## Query

```sql
SUMMARIZE SELECT * FROM "taxi"."yellow_trips_2024_01"
```

`SUMMARIZE` returns one row per column with: `column_name`, `column_type`, `min`, `max`,
`approx_unique`, `avg`, `std`, `q25`, `q50`, `q75`, `count`, `null_percentage`. All
min/max/avg/std/quantile values are VARCHAR in DuckDB's output, so they render as-is;
`approx_unique` and `count` are formatted with thousands separators; `null_percentage`
(DECIMAL) is formatted as `4.73%`; NULLs (e.g. `std` for timestamp columns) show as `∅`.
`count` is the table row count (not the non-null count); `null_percentage` carries the null
share (e.g. `passenger_count` 4.73%).

Summary line: `19 columns · 2,964,624 rows · SUMMARIZE 24703 ms`.
JSON: `{ url, table, rowCount, columnCount, elapsedMs, columns: [ ...SUMMARIZE rows ] }`.

## Timings

- R2 r2.dev, Chromium, 3M rows: 25,211 ms (first), 24,703 ms, 22,764 ms, 23,034 ms.
- Local DuckDB CLI on the same Parquet file: ~2.4 s. So most of the ~23 s is range-read
  latency over r2.dev plus single-threaded Wasm compute for exact quantiles across all 19
  columns (SUMMARIZE reads every column, unlike a facet's column projection).
- UX: the page shows "Running SUMMARIZE… (scans every column…)" while waiting. This is the
  first view where the remote-origin cost is uncomfortable; candidates are a pre-aggregated
  summary `.duckdb` / cached profile (design doc already suggests a summary artifact for
  landing pages) or a sampled profile, deferred until after the prepare CLI (M7).

## Bugs found / fixed

- `null_percentage` (DECIMAL(9,2)) came back from Arrow as a 128-bit word array and
  `normalizeValue` turned it into `{0:0,1:0,2:0,3:0}`. Fixed in `app/lib/engine/wasm.ts`:
  `query()` now reads decimal precision/scale from the Arrow schema and `normalizeDecimal`
  converts the little-endian 128-bit words (two's complement) to a number when precision
  <= 15, else a string. Other typed-array values no longer become `{0:...}` objects either.
  This also fixes DECIMAL columns in the table view and JSON.

## Checks

- Profile HTML: 19 rows, `passenger_count` null_percentage 4.73%, timestamp min/max strings
  correct, std for timestamps `∅`.
- Profile JSON: keys `['url','table','rowCount','columnCount','elapsedMs','columns']`,
  rowCount 2964624, columnCount 19, `null_percentage` is a float (4.73).
- `pnpm typecheck` and `pnpm generate` pass.

## Next

- M6: canned queries + config.
