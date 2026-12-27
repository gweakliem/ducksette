# Box plot by trip-distance quintile

Goal: a more expressive visualization than the starter bar/line charts — the distribution of
`fare_amount` across five equal-sized groups of trips ordered by `trip_distance`.

## Approach

The canned query `fare_by_distance_quintile` in `config/datasets.json` computes everything
in SQL and returns five rows; Vega-Lite only draws them. This follows the rule that chart
specs aggregate in SQL first (Vega-Lite runs browser-side over the result rows, and loading
~2.87M raw trips to feed `mark: "boxplot"` is not an option).

SQL outline:

1. `trips`: `fare_amount`, `trip_distance`, `ntile(5) OVER (ORDER BY trip_distance) AS distance_quintile`
   from `taxi.yellow_trips_2024_01`, filtered to `trip_distance > 0 AND trip_distance <= 100 AND fare_amount > 0`.
2. `stats`: per quintile `count(*)`, min/max distance and fare, `quantile_cont` for Q1/median/Q3.
3. `bounded`: whiskers clamped to the observed extremes,
   `greatest(fare_min, q1 - 1.5*(q3-q1))` and `least(fare_max, q3 + 1.5*(q3-q1))`.
4. Final `SELECT`: rounded stats plus `outliers` = trips outside the whiskers
   (`LEFT JOIN trips USING (distance_quintile)` + `count(*) FILTER (...)`), `GROUP BY ALL`.

Filters remove 60,371 trips with `trip_distance <= 0`, 38,341 with `fare_amount <= 0`, and
59 with `trip_distance > 100` (the worst offender was 312,722 mi, which blew up the Q5
distance range and IQR). Remaining: 2,869,658 trips. The 100-mile cap is a sanity filter,
not a statistical claim.

Results on the deployed site (`_format=json`, DuckDB-Wasm 1.5.4 over R2, 7.2 s):

| quintile | trips | distance (mi) | fare min | Q1 | median | Q3 | fare max | low whisker | high whisker | outliers |
|---|---|---|---|---|---|---|---|---|---|---|
| Q1 | 573,932 | 0.01–0.90 | 0.01 | 5.80 | 6.50 | 7.90 | 820.0 | 2.65 | 11.05 | 29,291 |
| Q2 | 573,932 | 0.90–1.40 | 0.01 | 8.60 | 9.30 | 10.70 | 350.0 | 5.45 | 13.85 | 34,472 |
| Q3 | 573,932 | 1.40–2.10 | 0.01 | 10.70 | 12.10 | 14.20 | 500.0 | 5.45 | 19.45 | 15,685 |
| Q4 | 573,931 | 2.10–3.90 | 0.01 | 14.90 | 17.00 | 19.80 | 650.0 | 7.55 | 27.15 | 15,718 |
| Q5 | 573,931 | 3.90–99.00 | 0.01 | 27.55 | 38.00 | 59.00 | 2221.3 | 0.01 | 106.18 | 5,327 |

Notes:
- `ntile(5)` splits ties at a boundary across adjacent quintiles, so the min/max distance
  columns overlap at the cut values (e.g. 0.9 mi in both Q1 and Q2). The groups are
  equal-count by construction, not equal-width.
- Q5 has `low_whisker = 0.01` because `q1 - 1.5*IQR` is negative and the clamp allows the
  observed minimum. That is truthful to the Tukey-clamp definition used; a floor would
  be a modelling choice not made here.
- The CLI prototype (DuckDB 2.0.1 on the local Parquet, 0.14 s) gives almost identical stats
  (Q5 Q1 27.57 vs 27.55, high whisker 106.17 vs 106.18) but slightly different `quantile_cont`
  rounding, which shifts outlier counts by tens (e.g. Q1 29,203 vs 29,291); the table above
  uses the Wasm values the page displays.

## Chart spec

Layered Vega-Lite spec (`layer` of 5 marks, shared y scale), in `config/datasets.json`:

- `rule` from `low_whisker` to `high_whisker` (whisker line)
- two `tick` layers at `low_whisker` and `high_whisker` (caps, `size: 60`)
- `bar` from `q1` to `q3` (box, `size: 60`), carrying a `tooltip` array with quintile, trips,
  distance min/max, fare min/max, Q1/median/Q3 and outlier count
- `tick` at `median` (median line, `size: 60`, dark)

x is `quintile` (ordinal, explicit `sort: ["Q1".."Q5"]`), y is the fare scale; the axis
domain comes from the five layer fields, so it is ~0–110 and the 2,221 max fare does not
squash the boxes (extremes are in tooltip/table). Height 320 vs the 280 default.

Supporting changes:
- `lib/config/loader.ts`: chart validation accepts either top-level `mark`+`encoding` or a
  non-empty `layer` array where every layer has `mark`+`encoding`.
- `pages/q/[datasetId]/[queryId].vue`: a query with a single chart spans both grid columns
  (`lg:col-span-2`).

## Verification

- `pnpm typecheck` exit 0; `pnpm generate` prerenders successfully.
- Local dev, `/q/nyc-taxi/fare_by_distance_quintile`: 5 rows, 1 figure / 1 SVG, no chart
  error, caption + description rendered, grid child class `lg:col-span-2`, svg text
  contains Q1–Q5 and "Fare ($)" axis, 5 bars + 5 rules + 15 ticks (whiskers, caps, medians).
- Tooltip: dispatching `mouseover`/`mousemove` on the Q4 box shows all 10 tooltip fields
  (trips 573,931; distance 2.10–3.90; Q1 14.90; median 17.00; Q3 19.80; max 650.00;
  outliers 15,718 in that run).
- `_format=json` includes `charts: [{id: "fare_boxplot", ..., spec}]` with the 5-layer spec
  and the 5 result rows.
- Timing: live site first run 24.8 s (`5 rows · 24768 ms`; cold attach + full read of
  `fare_amount`/`trip_distance` from R2), live JSON run 7.2 s; local dev warm reload 6.3 s
  query / 8.7 s wall.
- Live deploy: Pages run `52047014273` succeeded for commit `ee8cf0d`; the live page
  `https://eighty-twenty.net/ducksette/q/nyc-taxi/fare_by_distance_quintile` renders 1
  figure/1 SVG, no chart error, caption and description, `lg:col-span-2`, Q1–Q5 labels, and
  5 rows; live JSON exposes charts `["fare_boxplot"]` and the 5 quintile rows.

## Open / possible next steps

- Draw outliers as points (would need another query or a sampled/aggregated set of outlier
  trips; not included to keep the result at 5 rows).
- Alternative filters (e.g. 50 mi cap, minimum fare) as URL params (`$max_distance`) if the
  choice should be visible in the URL.
- Data-quality caveats are documented here and in the query description, not surfaced in
  the UI beyond the description text.