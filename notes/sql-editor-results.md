# Milestone 9: SQL editor results

Verified 2026-12-26 in Chromium against the deployed R2 lake (nyc-taxi, 2.96M rows,
19 columns) with the local dev server.

## Approach

- Route `/sql/<datasetId>` (plus `/sql` picker and a "SQL editor" link from `/` and the
  table page). The statement lives in the URL as `?sql=<url-encoded SQL>`, so every
  result is a link and reload reproduces it. With no `sql` param the page runs a starter
  query derived from the dataset's first table (`SELECT * FROM <from> LIMIT 20`) and
  keeps the URL clean; submitting the starter query again does not add `sql=`.
- Page layout: textarea (monospace, `#sql-input`), Run button (`#run`, disabled while
  running), ⌘/Ctrl+Enter shortcut, JSON link (`_format=json`), error box (`#sql-error`),
  summary line (`#summary`) and a results table reusing `displayType` + `formatCell`.
  HTML caps at 500 rows (`SQL_HTML_MAX_ROWS`); JSON returns all rows with keys
  `url, dataset, sql, rowCount, elapsedMs, columns, rows`.
- Schema sidebar lists each configured table (inserts `taxi."table"` or the
  `read_parquet('...')` expression for non-lake tables) and its columns/types from
  `DESCRIBE SELECT * FROM <from>`; clicking a column inserts its name at the caret.
- `lib/sql.ts` `checkReadOnlySql`: single statement, must start with `SELECT, WITH, FROM,
  TABLE, VALUES, DESCRIBE, SUMMARIZE, SHOW, EXPLAIN, PIVOT, UNPIVOT`, and no
  `INSERT/UPDATE/DELETE/MERGE/REPLACE/CREATE/DROP/ALTER/TRUNCATE/ATTACH/DETACH/COPY/EXPORT/
  IMPORT/INSTALL/LOAD/CALL/CHECKPOINT/VACUUM/GRANT/REVOKE/USE` keyword anywhere. Strings,
  dollar-quoted strings, quoted identifiers and `--`/`/* */` comments are masked before
  both checks, so semicolons or keywords inside literals/comments are ignored and a
  comment cannot hide a write (`/* x */ WITH ... DELETE` is rejected). Not a sandbox —
  honest scope is "read-only guard against accidents"; the engine only sees the
  READ_ONLY lake and the virtual FS anyway.
- `prepareDataset` now memoises the in-flight promise per engine+dataset (not just the
  finished set), so the editor's query and schema load can run in parallel without
  attaching the DuckLake twice on first load.

## Verified (dev server, devtools open)

- `/sql/nyc-taxi`: starter query `SELECT * FROM "taxi"."yellow_trips_2024_01" LIMIT 20` —
  20 rows, 19 columns, 2,904 ms cold; schema sidebar shows the table (title "Yellow trips,
  January 2024") and all 19 columns with types.
- Typed `SELECT payment_type, count(*) AS trips, round(avg(fare_amount), 2) AS avg_fare
  FROM taxi.yellow_trips_2024_01 GROUP BY 1 ORDER BY 2 DESC` → Run: 5 rows, 8,791 ms
  first run; URL becomes `?sql=SELECT+payment_type...`; reload gives the same 5 rows in
  1,213 ms (top row: payment_type 1, 2,319,046 trips, avg fare 18.56).
- Binder error (`SELECT nope ...`) shows DuckDB's message with candidate bindings in the
  red box; the failing statement stays in the URL.
- Read-only guard: `DROP TABLE ...`, `CREATE TABLE ... AS SELECT`, lowercase `copy (...) to
  'x.csv'`, and `/* hi */ WITH x AS (SELECT 1) DELETE FROM ...` are refused before the
  engine; `SELECT 1; SELECT 2` → "only one SQL statement per query";
  `SELECT 'a;b' AS s, 1 AS n;` and `-- delete from t\nSELECT 2 AS two -- drop` run fine.
- `DESCRIBE SELECT * FROM taxi.yellow_trips_2024_01`: 19 rows, 6 ms.
  `SUMMARIZE SELECT * FROM taxi.yellow_trips_2024_01`: 19 rows, 27,877 ms (same cost as
  the profile view).
- ⌘+Enter in the textarea submits (`SELECT 42 AS answer` → 1 row, 6 ms).
- `_format=json` via the page's JSON link: keys `columns, dataset, elapsedMs, rowCount,
  rows, sql, url`; `sql` is the submitted statement; HTML view link returns to the editor.
- `/sql` lists datasets linking to `/sql/nyc-taxi`; `/` shows the SQL editor link next to
  the dataset title; table page has the same link.
- Clicking a column in the schema sidebar inserts `VendorID` into the textarea.
- `pnpm typecheck` and `pnpm generate` pass (prerenders `/`, `/200.html`, `/404.html`,
  `/sql`).
- Live site after the Pages deploy: `https://eighty-twenty.net/ducksette/sql/nyc-taxi` —
  starter query renders 20 rows × 19 columns in 3,096 ms cold, schema sidebar has all 19
  columns, no error state; `/ducksette/` shows the SQL editor link.

## Limits / next

- Results are materialised in Wasm memory; a bare `SELECT *` over 3M rows is on the user
  (the page hints at `LIMIT`). A server-side/Wasm cap or paginated fetch would be needed
  for a real public editor.
- The guard is keyword-based, not a SQL parser: an unquoted identifier equal to a
  forbidden keyword (e.g. a column named `load`) is rejected with a clear message.
- No autocomplete engine, query history, saved-query creation from the editor, or
  cancel-query button (DuckDB-Wasm runs one connection; a running query blocks the next).
- Table-view charts and a "save as canned query" flow remain open.
