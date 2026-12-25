# Visualizations results — Vega-Lite chart specs on canned queries

Verified 2026-12-25 in Chromium against R2 public URLs.

## Approach

- Charts are Vega-Lite specs in config, attached to canned queries (`QueryConfig.charts`).
  This follows the design notes ("chart specs" in declarative config, served read-only);
  charts on table views (`TableConfig.charts`) are still reserved and not rendered — a
  table page only has one paginated slice of rows, so charting it would need its own
  aggregate SQL; canned queries already are that aggregate.
- `ChartConfig`: `id?`, `title?`, `description?`, `spec` (Vega-Lite object with `mark` and
  `encoding`). Loader validates: unique `id` matching `[A-Za-z0-9_-]+`, spec has `mark` and
  `encoding`.
- `lib/charts.ts` `renderChartSpec(chart, rows)` spreads the spec, replaces `data` with
  `{ values: rows }` (so config specs carry no data), and defaults `width: 'container'`,
  `height: 280`. The config `title` is shown as the figure caption, not injected into the
  spec (avoids a doubled title inside the SVG).
- `app/components/ChartView.vue` lazy-imports `vega-embed` on mount (separate ~843 KB JS
  chunk; main bundle unchanged), renders SVG with `actions: false`, `theme: 'latimes'`,
  re-embeds when rows change (e.g. a query parameter change), finalizes on unmount, and
  shows an inline error if the spec is invalid.
- Query page renders charts in a responsive grid (`#charts`, two columns on `lg`) between
  the summary line and the results table. JSON output gained `charts: [{id,title,
  description,spec}]`; the data is the same JSON's `rows`.

## Starter charts (config/datasets.json)

- `trips_by_hour`: `trips_per_hour` (bar, ordinal hour × trips) and `avg_fare_per_hour`
  (line with points, hour × avg fare). Tooltips show formatted values.
- `top_zones`: `top_zones_bar` (horizontal bar, nominal pickup_zone sorted by `-x`).
- `fare_threshold`: `payment_type_bar` (bar, nominal payment_type × trips); re-renders when
  `min_fare` changes.

## Verified

- `/q/nyc-taxi/trips_by_hour`: 24 rows · 8,252 ms; 2 SVGs rendered (683×377), no chart
  errors; bar chart shows the 0–23 hour shape (peak ~213k at hour 18), line chart for avg
  fare. Screenshot inspected.
- `/q/nyc-taxi/top_zones`: 10 rows · 907 ms; 1 SVG, horizontal bars, zones 132/161/237/236/…
  in descending order. Screenshot inspected.
- `/q/nyc-taxi/fare_threshold?min_fare=50`: 5 rows · 476–999 ms; 1 SVG with the filtered
  payment-type bars. Screenshot inspected.
- `_format=json`: keys now include `charts` with `payment_type_bar` spec; `rows` unchanged.
- `pnpm typecheck` and `pnpm generate` pass; vega/vega-lite/vega-embed added
  (vega 6.4.4, vega-lite 6.5.0, vega-embed 8.0.0).

## Limits / next

- Vega-Lite runs in the browser over the query's result rows; very large result sets should
  be aggregated in SQL first (canned queries already do this).
- No chart builder/editor UI (specs are authored in config, per the design's "publishing
  target" framing); no PNG/SVG export button (`actions: false`).
- Table-view charts and the SQL editor page remain open.
- M7 prepare CLI next.
