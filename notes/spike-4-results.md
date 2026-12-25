# Milestone 4 results — facets

Verified 2026-12-25 in Chromium against R2 public URLs (local data server not running).

## Config

Facet columns are declared per table in `config/datasets.json`:

```json
"facets": ["payment_type", "passenger_count", "PULocationID"]
```

The list was already in the config since milestone 1. Facet names are checked against
`DESCRIBE` output; names that don't exist on the table are silently skipped. No URL param
to pick facets yet — the config is the source of truth (Datasette's `_facet=` is a candidate
for later, e.g. for ad-hoc facets in the SQL editor).

## Behaviour

- Sidebar lists each configured facet with top values and counts; top 10 shown, "show N more"
  expands up to 50 fetched values, "top 50 values" note when the query hit the cap.
- Clicking a value adds `f.<column>=<value>` to the URL (an exact filter); clicking it again
  removes it. Clicking a different value in the same facet replaces the exact filter on that
  column (multiple exact values on one column would just yield 0 rows). Page resets to 1.
- A selected value that isn't in the top 50 is still shown: a second query counts the selected
  values via `IN (...)` and prepends them, so you can always deselect from the facet panel.
- Facet counts exclude filters on the facet's own column (Datasette behaviour), so switching
  values works; other facets are computed with the current filters applied.
- Facets recompute only when filters change (`facetKey` = JSON of filters), not on sort, page,
  or page-size changes.
- NULLs are omitted from facet counts (no way to represent a null filter in the URL yet).
  Example: `passenger_count` counts sum to 2,824,462 vs 2,964,624 rows — ~140k NULLs.
- JSON view (`_format=json`) includes `facets: { column: [{ value, n }, ...] }` (top 50 per
  facet) and waits until all facet queries finish before rendering, so the JSON is complete.

## SQL

Per facet column, with all current filters except those on that column:

```sql
SELECT "payment_type" AS value, count(*) AS n
FROM "taxi"."yellow_trips_2024_01"
WHERE "passenger_count" = '1' AND "payment_type" IS NOT NULL
GROUP BY 1 ORDER BY 2 DESC, 1 ASC LIMIT 51
```

Missing selected values:

```sql
SELECT "payment_type" AS value, count(*) AS n
FROM ... WHERE <other filters> AND "payment_type" IS NOT NULL
  AND "payment_type" IN ('9') GROUP BY 1 ORDER BY 2 DESC, 1 ASC
```

Columns are validated against `DESCRIBE` and quoted; values are single-quoted literals with
`'` doubled.

## Measurements (R2 r2.dev origin, Chromium, 2,964,624 rows)

Facet queries scan the table (column projection only) over R2 range reads, one query per facet,
sequentially on the single Wasm connection. Each facet heading shows its own ms; the summary
shows the total.

- First cold load in this session (count/page/facets queued together): count 146 ms,
  page 5282 ms, facets 6352 ms — inflated by queueing on the single connection plus cold R2
  ranges. (Earlier cold load: count 41 ms, page 927 ms, facets 1214 ms.)
- Steady state, no filters: facets 606 ms total; later filtered runs ~900–990 ms total.
  Per-facet headings in the queued cold run read payment_type 1,648 ms, passenger_count
  4,186 ms, PULocationID 518 ms (inflated by waiting behind count/page); warm per-facet
  times are roughly 100–400 ms each.
- Click `payment_type=2`: total 439,191, count 244 ms, page 497 ms, facets 900 ms.
  `passenger_count` top value drops to 324,460 (was 2,188,739); `payment_type` facet still
  shows all five values with their unfiltered counts.
- Replace with `payment_type=1`: total 2,319,046, count 248 ms, page 557 ms, facets 988 ms.
- Deselect: total 2,964,624, count 128 ms, page 375 ms, facets 606 ms.
- `PULocationID`: 265 distinct values; 50 fetched, 10 shown, expands to 50 with the cap note.

Cost note: every filter change re-runs all facet queries (full scans) in addition to count
and page. Three facets on 3M rows over r2.dev is roughly 0.6–1.0 s. This is the headline
benchmark the design asked for; the pre-aggregated summary `.duckdb` (milestone 7 prepare CLI)
is the obvious way to make landing-page facets instant, and a single `GROUPING SETS` scan
could cut the common case of no filters on facet columns to one pass — both deferred.

## Fixes found during verification

- JSON view could render before the facet queries finished streaming (partial `facets` object,
  missing PULocationID). Added `facetsComplete` so the JSON `<pre>` waits for every configured
  facet.

## Open / next

- M5: `SUMMARIZE` profile view per table.
- NULL facet row / `IS NULL` filter encoding; URL-selected facets (`_facet=`).
- Single-pass facet query (GROUPING SETS) when no facet column is filtered.
