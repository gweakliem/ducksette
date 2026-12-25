# Milestone 6 results — canned queries and config

Verified 2026-12-25 in Chromium against R2 public URLs.

## Config

Canned queries live under a dataset in `config/datasets.json` (`DatasetConfig.queries`):

```json
{
  "id": "fare_threshold",
  "title": "Payment types above a fare threshold",
  "description": "Leave the parameter empty to include all trips.",
  "params": [{ "name": "min_fare", "label": "Minimum fare ($)", "placeholder": "e.g. 50" }],
  "sql": "SELECT payment_type, count(*) AS trips, ... FROM taxi.yellow_trips_2024_01 WHERE ($min_fare IS NULL OR fare_amount >= $min_fare) GROUP BY 1 ORDER BY 2 DESC"
}
```

- `QueryConfig`: `id`, `title`, optional `description`, `sql`, optional `params` (`name`,
  `label`, `description`, `placeholder`, `default`), reserved `charts`.
- SQL references tables as `alias.table` for lake datasets (same as `tableSource`).
- Config validation (`loader.ts`) runs at import: unique query ids matching
  `[A-Za-z0-9_-]+`, non-empty title/sql, parameter names are plain identifiers not starting
  with `_`, every `$name` used in SQL is declared, and every declared parameter is used.
- Three starter queries for `nyc-taxi`: `trips_by_hour` (24 rows), `top_zones` (10 rows),
  `fare_threshold` (param `min_fare`, 5 rows).

## Pages and URLs

- `/q/<dataset>/<queryId>` — title, description, param form (if any), collapsible SQL, summary
  (`N rows · X ms`), results table. `_format=json` renders
  `{ url, dataset, query, title, sql, params, columns, rowCount, elapsedMs, rows }`.
- Parameters are URL query params with the same name as in SQL: `?min_fare=50`. Submitting
  the form `router.replace`s the URL; values equal to a param's `default` are omitted from
  the URL so links stay canonical. Effective SQL and values are shown in the SQL block and
  in the JSON.
- The index page lists each dataset's canned queries under its tables.
- Missing query → "Query not found" page. Unknown extra URL params are ignored.
- HTML table caps at 500 rows (`QUERY_HTML_MAX_ROWS`) with a note; JSON has all rows.

## Parameters and safety

- `$name` tokens are replaced with SQL literals in `lib/query.ts`: empty/absent → `NULL`
  (so optional filters work via `($p IS NULL OR ...)`), numeric-looking values
  (`^-?(0|[1-9]\d*)(\.\d+)?$`) stay bare, everything else is single-quoted with `'` doubled.
  DuckDB casts string literals to the compared column type (so dates like `2024-01-15` work).
- Not SQL injection: `?min_fare=1' OR 1=1 --` becomes
  `WHERE ('1'' OR 1=1 --' IS NULL OR fare_amount >= '1'' OR 1=1 --')` and errors with
  `Conversion Error: Could not convert string ... to DOUBLE`; the query never runs.
- Limitation: substitution is textual, so a `$token` inside a string literal would also be
  replaced (documented; write `$` params outside literals). Real prepared statements
  (`conn.prepare`) are the future native-engine path.

## Measurements (R2 r2.dev, Chromium, 3M rows)

- `trips_by_hour`: 24 rows, 8,171 ms (first canned query in the session, includes lake
  attach + cold reads; a scan of the timestamp/fare/distance columns).
- `top_zones`: 10 rows, 652 ms.
- `fare_threshold` no param: 5 rows, 710 ms; row 1 = `1 | 2,319,046 | 18.56 | 2500`.
- `fare_threshold?min_fare=50`: 5 rows, 404–502 ms; payment_type 1 drops to 148,821 trips,
  avg fare 71.79. JSON row 0 matches.
- Column types render as DuckDB names (BIGINT, DOUBLE, …) via a small Arrow→DuckDB map.

## Still open

- SQL editor page (design lists it separately from canned queries) — not part of M6.
- Visualizations (chart specs) — next; `charts` field reserved on tables and queries.
- M7 prepare CLI.
