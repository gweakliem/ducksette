# Milestone 3 results — URL-driven table view

Verified 2026-12-25 in Chromium against R2 public URLs (no local data server running).

## Routes

- `/` — dataset/table list from `config/datasets.json`.
- `/d/<dataset>/<table>` — paginated table view; all state in the query string:
  - `page` (1-based, default 1), `page_size` (10/25/50/100, default 25)
  - `sort=<column>`, `order=asc|desc` (default asc, `NULLS LAST`)
  - `f.<column>=<v>` (eq) and `f.<column>__ne|gt|gte|lt|lte|contains=<v>`
  - `_format=json` — client-rendered JSON of the same result (columns, rows, total, filters, sort)
- Sorting by clicking a column header; filter editor above the table; per-page selector;
  prev/next/first/last pagination. Every change calls `router.replace` with `stateToQuery(state)`.

Design notes on URL shape: filters use an `f.` prefix and `__op` suffix rather than Datasette's
bare `col__op=value` keys, so column names never collide with view controls (`sort`, `page`, …).
Filters with an unknown column fail loudly ("unknown column ... in filter") instead of being dropped.
One filter per (column, op) key — repeated keys aren't emitted.

## SQL the page runs

- Columns: `DESCRIBE SELECT * FROM <from>` (works for registered tables and attached catalogs;
  returns `column_name`, `column_type`).
- Count: `SELECT count(*) AS n FROM <from> [WHERE ...]`.
- Page: `SELECT * FROM <from> [WHERE ...] ORDER BY "<sort>" <ASC|DESC> NULLS LAST LIMIT n OFFSET m`.
- Identifiers are quoted with `"` only after checking them against the described columns; filter
  values are single-quoted string literals with `'` doubled (DuckDB casts literals to the column type;
  `contains` compares `CAST(col AS VARCHAR) ILIKE '%v%'`).
- `prepareDataset` is memoised per engine+dataset (`WeakMap`), so `INSTALL/LOAD ducklake` and
  `ATTACH` run once per page session, not per query.

## Measurements (R2 r2.dev origin, Chromium)

- Cold deep link `/d/nyc-taxi/yellow_trips_2024_01?page_size=10`: count 28 ms, page 584 ms
  (after engine + catalog warm-up).
- `page_size=10&sort=fare_amount&order=desc&f.payment_type=1&page=2`: total 2,319,046,
  count 262 ms, page 1019 ms, rows 11–20 correct (fare 480 at the top of page 2).
- `f.passenger_count=2`: total 405,103; count 77 ms, page 243 ms. Clear filter back to
  2,964,624 in 16 ms.
- Sorting by header, page-size change to 50, JSON link, and direct reload of a deep link all
  produce the same state from the URL.

## Fixes found during verification

- Timestamp cells were rendered as raw epoch milliseconds because `formatCell` matched the Arrow
  schema type (`Timestamp[Millisecond, tz=UTC]`) against an exact `TIMESTAMP` list. It now matches
  the substring, so timestamps display as `2024-01-29 22:55:48`.
- The milestone 2 `index.vue` spike page was replaced by the dataset list; its timings live in
  `notes/spike-2-results.md`.

## Static hosting / deep links

`pnpm generate` with `ssr: false` emits `index.html`, `200.html`, `404.html` and no per-route HTML.
A host must serve `200.html` for unknown paths (Cloudflare Pages: `not_found_handling:
single-page-application`; Netlify: `/* /200.html 200`). On the local data server, `/d/...`
isn't relevant; `nuxt dev` handles it.

## Open / next

- Facets (M4), `SUMMARIZE` profile page (M5), canned queries (M6), visualizations.
- JSON equivalent is rendered inside the SPA; true content-negotiated JSON needs a server or
  pre-generated static JSON files (candidate for the prepare CLI).
- Column filter UI commits on change/blur, not per keystroke; acceptable for now.
- Default sort is the first column; Datasette sorts by primary key, which DuckLake tables here don't declare.
