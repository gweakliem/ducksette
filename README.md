# ducksette

A stateless, publishable data browser for DuckDB — "what Datasette does for SQLite, rebuilt around how DuckDB and Parquet actually work". Prototype 1 is a static Nuxt SPA that queries remote Parquet over HTTP byte ranges with DuckDB-Wasm.

See `ducksette-design.md` for the design notes and `notes/spike-1-results.md` for milestone 1 measurements.

## Prerequisites

Node.js 24+ and pnpm 12. Install pnpm with one of:

```bash
# standalone binary (no Node needed for pnpm itself; recommended on macOS/Linux)
curl -fsSL https://get.pnpm.io/install.sh | sh -

# or via npm (Node 22.13+)
npx get-pnpm

# or as a global npm package
npm install -g pnpm@latest
```

If you already have pnpm 11.10+, upgrade with `pnpm self-update`. Verify with `pnpm --version` (12.x). See https://pnpm.io/installation for Windows and Docker options.

## Milestone 1 quick start

```bash
pnpm install

# 1. Fetch the demo dataset (NYC TLC yellow taxi, Jan 2024, ~50 MB) and its zone lookup
mkdir -p data/taxi
curl -L -o data/taxi/yellow_tripdata_2024-01.parquet \
  https://d37ci6vzurychx.cloudfront.net/trip-data/yellow_tripdata_2024-01.parquet
curl -L -o data/taxi/taxi_zone_lookup.csv \
  https://d37ci6vzurychx.cloudfront.net/misc/taxi_zone_lookup.csv

# 2. Serve it with Range + CORS (separate terminal)
pnpm serve:data     # http://localhost:8787/__stats shows bytes sent

# 3. Run the app (separate terminal)
pnpm dev            # http://localhost:3000
```

To use object storage instead, copy `.env.example` to `.env`, fill in the R2/S3 values, upload the file with `pnpm upload:data data/taxi/yellow_tripdata_2024-01.parquet taxi`, apply `infra/r2-cors.json` to the bucket, and change the table `source` in `config/datasets.json` to the public HTTPS URL.

## Milestone 2: frozen DuckLake

Milestone 2 attaches datasets through a Frozen DuckLake catalog (metadata only; Parquet
files stay where they are). The app is configured for local dev already, so after the
milestone 1 steps above build the catalog and reload the page:

```bash
# builds data/lake/nyc-taxi.ducklake pointing at http://localhost:8787/taxi/...
pnpm lake:build \
  --catalog data/lake/nyc-taxi.ducklake \
  --base-url http://localhost:8787 \
  --table yellow_trips_2024_01=taxi/yellow_tripdata_2024-01.parquet
```

`pnpm lake:build` runs `scripts/build_lake.py` with Python `duckdb==1.5.4` via uv — it must
match the DuckDB version in DuckDB-Wasm, because a catalog written by a newer DuckDB cannot
be opened in the browser. The `.ducklake` file lives under `data/lake/` so the existing
`pnpm serve:data` serves it too.

On R2, pass the public base URL to the builder (DuckLake records absolute file URLs, so
the catalog is specific to the host it was built for), upload both, apply CORS, then point
`lake.catalog` in `config/datasets.json` at the public HTTPS URL:

```bash
pnpm upload:data data/taxi/yellow_tripdata_2024-01.parquet taxi
pnpm lake:build --catalog data/lake/nyc-taxi.ducklake --base-url "$R2_PUBLIC_URL" \
  --table yellow_trips_2024_01=taxi/yellow_tripdata_2024-01.parquet
pnpm upload:data data/lake/nyc-taxi.ducklake lake
pnpm cors:put                                   # PutBucketCors from infra/r2-cors.json
node --experimental-strip-types scripts/check-remote.ts "$R2_PUBLIC_URL/lake/nyc-taxi.ducklake"
```

See `notes/spike-2-results.md` for measurements and findings.

## Milestone 3: URL-driven table view

`/` lists datasets/tables; `/d/<dataset>/<table>` is the table view. Every view is
reproducible from its URL — the query string holds the whole view state:

```
/d/nyc-taxi/yellow_trips_2024_01?page=2&page_size=50&sort=fare_amount&order=desc&f.payment_type=1&f.trip_distance__gt=10
```

- `page` (1-based), `page_size` (10 / 25 / 50 / 100, default 25), `sort`, `order` (`asc` default, `desc`)
- `f.<column>=<value>` — exact filter; operators as a suffix: `f.<column>__ne`, `__gt`, `__gte`,
  `__lt`, `__lte`, `__contains` (case-insensitive substring). Unknown columns produce an error state.
- `_format=json` — JSON rendering of the same result (columns, rows, total, filters, sort), linked
  from the table toolbar. It is rendered client-side as text by the SPA, not a separate HTTP response.
- Sorting: click a column header (click again to reverse). Filters: add/edit in the form above the
  table; changes update the URL and re-run the query.

Deep links work on static hosting through the SPA fallback: `pnpm generate` emits `200.html`
and `404.html`, so a host that maps unknown paths to `200.html` (Cloudflare Pages
`not_found_handling: single-page-application`, Netlify `/* /200.html 200`) serves
`/d/<dataset>/<table>` directly. See `notes/spike-3-results.md`.

## Milestone 4: facets

Facet columns are declared per table in `config/datasets.json` (`"facets": [...]`). The table
page shows a sidebar with value counts for each facet; clicking a value adds the exact filter
`f.<column>=<value>` to the URL, clicking it again removes it, and clicking another value in
the same facet replaces it. Facet counts exclude filters on the facet's own column (so you can
switch values), are recomputed only when filters change (not sort/page), and exclude NULLs.
Top 10 values are shown per facet with "show N more" up to 50 fetched values; a selected value
outside the top 50 is still fetched and shown. `_format=json` includes the same `facets`
object. See `notes/spike-4-results.md` for the SQL and benchmark numbers (~0.6–1.0 s for three
facets over 3M rows on r2.dev).

## Milestone 5: profile view

`/d/<dataset>/<table>/profile` runs `SUMMARIZE SELECT * FROM <table>` and shows one row per
column with `column_name`, `column_type`, `min`, `max`, `approx_unique`, `avg`, `std`, `q25`,
`q50`, `q75`, `count`, `null_percentage`, plus a summary line (columns, rows, SUMMARIZE ms).
The profile page has `_format=json` with `{ url, table, rowCount, columnCount, elapsedMs,
columns }`. The table page links to it next to the table name. Live SUMMARIZE
takes ~23–25 s over R2; the profile now reads precomputed `column_stats` from
the summary artifact (~15 ms) and only falls back to live SUMMARIZE when the
summary is unavailable. See `notes/spike-5-results.md` and
`notes/summary-artifact-results.md`.

## Milestone 6: canned queries

Canned queries are declared per dataset in `config/datasets.json` (`queries`: `id`, `title`,
`description`, `sql`, optional `params`, `charts`). Each is addressable at
`/q/<dataset>/<queryId>`; the index page lists them. SQL uses `$name` placeholders for
parameters; values come from the URL (`?min_fare=50`) and are substituted as SQL literals
(numbers bare, other values quoted, empty → `NULL`). The page shows a parameter form, the
effective SQL, timing, a results table (capped at 500 rows in HTML) and `_format=json`.
Validation at config load rejects duplicate ids, undeclared `$params`, and unused params.
Five NYC taxi examples are in the config (`trips_by_hour`, `top_zones`, `fare_threshold`,
`fare_by_distance_quintile`, `trips_by_borough`, the last joining trips to the zone lookup).
See `notes/spike-6-results.md`.

## Milestone 7: prepare CLI

`prepare/` is a Python/uv CLI (`uv run --project prepare ducksette-prepare`, wrapped as
`pnpm prepare:build` and `pnpm prepare:catalog`) that goes from raw data to a sorted,
partitioned Parquet layout and a frozen DuckLake catalog in one command:

```bash
pnpm prepare:build config/prepare/nyc-taxi.json --base-url http://localhost:8787/prepared
```

The spec (`config/prepare/nyc-taxi.json`) lists the dataset, `base_url`, output directory and
tables: `name`, `input` (Parquet/CSV/JSON path, glob or list), optional `sort_by`,
`partitions`, `row_group_size` (default 122880) and `compression` (default zstd). `build`
writes `<out>/parquet/<table>/...` (Hive-style `col=value/part_0.parquet` when partitioned,
a single `part_0.parquet` when not, with `ORDER BY` on a single thread so row groups are
globally sorted), then the summary artifact
(`<out>/summary/<dataset>.duckdb`), then `<out>/lake/<dataset>.ducklake` with absolute URLs
`${base_url}/parquet/...`, verifying row counts. Because DuckLake HEADs each file when it is
added, publish the Parquet first (or use `--base-url http://localhost:8787/prepared` with
`pnpm serve:data`); `ducksette-prepare catalog` rebuilds only the catalog after upload or a
`base_url` change, and `ducksette-prepare summary` (or `pnpm prepare:summary`) rebuilds only
the summary artifact from Parquet already written. `pnpm upload:data <dir> <prefix>` now
uploads a directory recursively. The demo dataset is now built this way: sorted by
`tpep_pickup_datetime`, partitioned by `payment_type`, catalog at
`.../prepared/lake/nyc-taxi.ducklake`. See `notes/prepare-results.md`.

## Milestone 8: deploy

The site is live at https://eighty-twenty.net/ducksette/ (GitHub Pages) with data served from
R2. Two steps publish everything:

```bash
pnpm deploy          # data: prepare -> upload Parquet -> rebuild catalog at public URL -> upload -> verify
git push origin main # SPA: GitHub Actions runs pnpm generate with NUXT_APP_BASE_URL=/ducksette/ and deploys Pages
```

`config/deploy/<dataset>.json` (`{ dataset, prepare, data_prefix, site_url }`) drives
`scripts/deploy.ts`, which shells out to `ducksette-prepare`, uploads Parquet, catalog and
the summary artifact with `scripts/lib/r2.ts`, and HEAD-checks every public URL (including
`<dataBase>/summary/<dataset>.duckdb`). `.github/workflows/pages.yml` builds the SPA on push to
`main` (or `gh workflow run pages.yml`) and deploys `.output/public` with
`actions/deploy-pages`. `nuxt.config.ts` sets `app.baseURL` from `NUXT_APP_BASE_URL` (default
`/`) for project-path hosting.

For a sub-path deploy: add the site origin to `infra/r2-cors.json` and run `pnpm cors:put`,
enable Pages once (`gh api -X POST repos/<owner>/<repo>/pages -f build_type=workflow`), and set
`NUXT_APP_BASE_URL` in the workflow. Deep links rely on GitHub Pages serving the SPA-shell
`404.html`. See `notes/deploy-results.md`.

## Milestone 9: SQL editor

`/sql/<dataset>` is a read-only ad-hoc SQL editor. The statement lives in the URL as
`?sql=<url-encoded SQL>`, so every result is a link; `/sql/<dataset>` with no `sql` runs a
starter `SELECT * FROM <first table> LIMIT 20`. The textarea runs on Run or ⌘/Ctrl+Enter,
errors are shown inline, HTML results cap at 500 rows, and `_format=json` returns
`{ url, dataset, sql, rowCount, elapsedMs, columns, rows }`. A schema sidebar lists each
table and its columns (click to insert). `lib/sql.ts` `checkReadOnlySql` allows one
statement starting with `SELECT/WITH/FROM/...` and rejects write/DDL/attach/IO keywords
(comments and literals are masked first), so the editor cannot accidentally write or
trigger full-file `COPY`/`CREATE AS` scans. `prepareDataset` now shares one in-flight
promise per engine+dataset so parallel query + schema loads attach the lake once.
`/sql` lists datasets, and `/` and the table page link to it. See
`notes/sql-editor-results.md`.

## Milestone 10: box plot by trip-distance quintile

`/q/nyc-taxi/fare_by_distance_quintile` shows the fare distribution across five
equal-sized groups of trips ordered by `trip_distance` (a box plot). The query computes
everything in SQL (`ntile(5)` over distance, `quantile_cont` for Q1/median/Q3, whiskers at
1.5×IQR clamped to the data, outlier counts) and returns five rows; a five-layer Vega-Lite
spec (`rule` whisker, two `tick` caps, `bar` box, `tick` median) draws them with a tooltip
carrying the distance range, extremes and outlier count. Trips with non-positive distance
or fare, or distance over 100 miles, are excluded (2,869,658 of 2,964,624 trips remain).
Chart validation now accepts layered specs (`layer` array, `mark`+`encoding` per layer),
and a query with a single chart spans both chart columns. See
`notes/box-plot-results.md`.

## Milestone 11: summary artifact

`ducksette-prepare summary` (also part of `pnpm deploy`) builds a small
`<out>/summary/<dataset>.duckdb` from the prepared Parquet: `tables` (row/column counts),
`column_stats` (same columns as `SUMMARIZE`), `facets` (top-50 non-NULL counts for every
column with ≤500 distinct values, unfiltered), and `sample_<table>` (first 100 rows ordered
by the table's first column, with an internal ordering column). `config/datasets.json` points
at it with the optional `lake.summary` URL. The SPA fetches it once with `registerFileBuffer`
and attaches it read-only as `summary`; the table page takes its unfiltered count, unfiltered
facets and default landing rows (page 1, ≤100 rows, default sort) from it, and the profile
takes its column stats from it. Filters, other sorts and later pages use live queries; any
missing or broken summary falls back to live queries, and the JSON/HTML report which path was
used. For the 3M-row taxi table the profile drops from ~24 s to under 100 ms and the landing
table page from ~21 s to under 100 ms. See `notes/summary-artifact-results.md`.

## Milestone 12: second table and a join

The demo dataset now has two tables in the same frozen DuckLake: the 2,964,624-row trip
table and the TLC taxi zone lookup (`taxi_zones`, 265 rows, from
`taxi_zone_lookup.csv`). `config/datasets.json` lists `taxi_zones` as a table view
(facets on `Borough` and `service_zone`) and adds the canned query `trips_by_borough`,
which joins `taxi.taxi_zones` on `PULocationID = LocationID` and returns trips /
average fare / average distance per pickup borough with a horizontal bar chart. Every
January 2024 pickup resolves to a zone. Adding an unpartitioned table exposed a prepare
bug: DuckDB's `COPY TO` without `PARTITION_BY` treats the target path as a file, so
`write_table` now writes `parquet/<table>/part_0.parquet` explicitly (and cleans stale
files at the old path). `pnpm deploy` ran end-to-end for the first time, publishing both
Parquet tables, the two-table catalog and the two-table summary. See
`notes/second-table-join-results.md`.

## Visualizations

Canned queries can carry `charts`: a list of `{ id, title, description, spec }` where `spec`
is a Vega-Lite spec (top-level `mark` + `encoding`, or a `layer` array of specs; `data` is
replaced with the query's rows). `lib/charts.ts` defaults `width: 'container'` and
`height: 280`; the chart `title` renders as the figure caption. `components/ChartView.vue`
lazy-loads `vega-embed` (separate chunk), renders SVG with `theme: 'latimes'`, re-renders
when rows change (e.g. a `$param` change), and shows an inline error for a bad spec. Charts
appear in a two-column grid between the summary line and the results table; the JSON output
includes `charts` alongside `rows`. The NYC taxi queries have starter charts (bar, line,
horizontal bar) plus the layered box plot. Table-view charts are reserved but not rendered
yet. See `notes/visualizations-results.md` and `notes/box-plot-results.md`.

## Layout

```
app/
  pages/index.vue                  dataset/table list
  pages/d/[datasetId]/[table]/index.vue    URL-driven table view (sort, filters, facets, paging, JSON)
  pages/d/[datasetId]/[table]/profile.vue  SUMMARIZE profile view (+ JSON)
  pages/q/[datasetId]/[queryId].vue        canned query view (+ params, charts, JSON)
  pages/sql/index.vue                      SQL editor dataset picker
  pages/sql/[datasetId].vue                ad-hoc read-only SQL editor (+ schema sidebar, JSON)
  components/ChartView.vue                 lazy Vega-Lite chart renderer (vega-embed)
  lib/sql.ts                       read-only SQL guard, row cap, default LIMIT
  lib/summary.ts                   summary artifact queries (tables, column_stats, facets, sample)
  lib/table.ts                     URL state parse/serialize, SQL builder, cell formatting
  lib/query.ts                     canned-query param resolution and SQL literal substitution
  lib/charts.ts                    chart spec preparation for rendering / JSON
  lib/engine/types.ts     Engine interface (query, registerTable, attachLake, listTables, describeTable)
  lib/engine/wasm.ts      DuckDB-Wasm implementation
  lib/config/             typed dataset config loader
  composables/useDuckDB.ts singleton engine
config/datasets.json      dataset + table registry (add any dataset here)
config/prepare/nyc-taxi.json  prepare spec: input, sort, partitions, row group size, base_url
config/deploy/nyc-taxi.json   deploy spec: dataset, prepare spec, R2 prefix, site URL
prepare/                  Python/uv prepare CLI (ducksette_prepare package)
.github/workflows/pages.yml   build the SPA and deploy to GitHub Pages
scripts/deploy.ts         pnpm deploy: prepare, upload data + catalog, verify public URLs
scripts/lib/r2.ts         shared S3-API upload helpers (R2 by default)
scripts/build_lake.py     writes a frozen DuckLake catalog (uv + python duckdb 1.5.4)
scripts/serve-data.ts     local Range/CORS server (with /__stats)
scripts/check-remote.ts   checks 206 + CORS headers on a remote URL
scripts/upload-data.ts    S3-API upload of a file or directory tree (R2 by default)
scripts/put-cors.ts       applies infra/r2-cors.json via S3 PutBucketCors
infra/r2-cors.json        bucket CORS rules
notes/                    spike results
```

## Checks

```bash
pnpm typecheck
pnpm generate       # static output in .output/public
```

## Decisions

- DuckDB-Wasm is pinned at `1.33.1-dev57.0` (npm) because GitHub release `v1.33.0` has no npm package.
- TypeScript is pinned to `~5.9` (`vue-tsc` doesn't work with the npm `latest` TypeScript 7 yet).
- Remote tables are registered with the JS filesystem (`registerFileURL`) rather than read through the SQL `httpfs` extension; measured byte ranges work with the former, while the extension downloaded the whole file.
- Frozen DuckLake catalogs are built with Python `duckdb==1.5.4` (the version bundled in DuckDB-Wasm) because newer DuckDB writes catalog files the browser engine cannot open.
- `ducklake` is loaded at runtime from extensions.duckdb.org (`INSTALL ducklake; LOAD ducklake`); self-hosting the Wasm extension is deferred until the app needs to run fully offline.
- Table view state lives entirely in the query string as `page`, `page_size`, `sort`, `order`, `f.<column>[__op]=value`, and `_format=json`; filters are prefixed `f.` so a column name can never collide with a view control. Unknown columns error rather than being silently dropped.
- The JSON view is rendered client-side inside the SPA (the URL ends in `_format=json`, not `.json`); real content-negotiated JSON would need a server or pre-generated files.
- Facets are config-driven (`facets` on a table) and use the existing `f.<column>=<value>` filter in the URL; there is no `_facet=` URL parameter yet. Facet counts exclude the facet's own column filters and omit NULLs; every filter change re-runs one full-scan `GROUP BY` per facet.
- The profile view is a separate route (`/d/<dataset>/<table>/profile`) rather than a tab/query param, so every view stays a plain URL; the table page moved to `[table]/index.vue` to make the two sibling routes.
- DECIMAL values are converted from Arrow's 128-bit words using the column scale in `engine/wasm.ts` (so `SUMMARIZE`'s `null_percentage` renders as `4.73%`); precision > 15 becomes a string to avoid losing digits.
- Canned queries are dataset-scoped config entries at `/q/<dataset>/<id>` with `$name` parameters supplied as URL query params (Datasette uses `:name`; DuckDB's native named-parameter syntax is `$name`). Values are substituted as escaped SQL literals rather than bound prepared parameters for now — safe against injection because non-numeric values are always quoted, but a `$token` inside a SQL string literal would also be substituted.
- Box-plot statistics are precomputed in SQL, not with Vega-Lite's `mark: "boxplot"`: that mark aggregates raw rows client-side, which would mean shipping millions of trips to the browser. The canned query returns one row per quintile (quartiles via `quantile_cont`, whiskers clamped to min/max at 1.5×IQR, outlier counts) and a layered spec draws the rule/tick/bar marks. Canned queries can also filter, e.g. the 100-mile distance cap that keeps one 312,722-mile record from dominating the top quintile; ties at a quintile boundary can land on either side, so the distance ranges of adjacent quintiles overlap at the cut value.
- Visualizations are Vega-Lite specs in config on canned queries (not a built-in chart builder, and no datasette-vega-style chart controls); `vega-embed` is lazy-loaded so the main bundle is unchanged. Table-view charts are deferred because a paginated table page is not a meaningful chart dataset without its own aggregate query.
- The SQL editor is a read-only, URL-addressed page (`/sql/<dataset>?sql=...`) on the same engine rather than a notebook-style workbench (the design's "publishing target, not authoring end" line): a single statement per query, enforced by `checkReadOnlySql` (allowed leading verbs, forbidden write/DDL/IO keywords, masked literals/comments); the URL stores the raw statement so reload/share reproduces the result, and submitting the dataset's starter query omits `sql=` to keep the URL clean. Results are materialised in Wasm memory, so the page caps HTML at 500 rows, returns all rows in JSON, and hints at `LIMIT`; it is a light guard, not a SQL sandbox. `prepareDataset` memoises the in-flight promise so the query and schema sidebar share one lake attach.
- Prepare is a separate Python/uv package (`prepare/`) pinned to `duckdb==1.5.4`, driven by a JSON spec rather than CLI flags per table; `build` does layout + catalog, and `catalog` rebuilds just the catalog because DuckLake checks each file URL with an HTTP HEAD when adding it. Partitioned tables get their schema from the input `DESCRIBE` (including partition columns) and files are added with `hive_partitioning := true`. `COPY` runs single-threaded so `ORDER BY` yields globally sorted row groups. The demo dataset's catalog now points at the prepared layout under `prepared/` on R2.
- Deploy is split by what needs credentials: data publishing is a local command (`pnpm deploy`, R2 keys from `.env`) and the SPA is built and deployed by GitHub Actions on push to `main`, with no R2 secrets in CI. Data is published before the SPA so the catalog URL in `config/datasets.json` exists when the build goes live. The SPA uses `app.baseURL` from `NUXT_APP_BASE_URL` (`/ducksette/` on Pages) and relies on GitHub Pages serving the SPA-shell `404.html` for deep links; the R2 bucket CORS list names the production origin explicitly.
- The summary artifact is a plain DuckDB file (`summary/<dataset>.duckdb`) attached read-only in Wasm, not a second DuckLake: it is a tiny precomputed snapshot of the prepared Parquet, so it is fetched once into Wasm memory (`registerFileBuffer`) rather than range-read. It covers only unfiltered access (count, facets, profile stats, the default first 100 rows); filtered or re-sorted views always go live, and the SPA reports the source per part in HTML and `_format=json`. The stored sample uses an internal `__summary_order` column so page sizes take a stable prefix; ties in the first-column sort remain arbitrary (as they are in live pagination), and a changed dataset requires rebuilding and re-uploading the summary (`pnpm deploy` does both). Facet values are stored as VARCHAR and coerced via the Arrow column type on read; summary facets cover all columns with ≤500 distinct values, not just configured facets.
- Multiple tables in one dataset share one DuckLake catalog (and one attached `taxi` alias), so joins work in canned queries and the SQL editor; a join across two top-level datasets would need multiple lake attachments. Unpartitioned prepare tables must be written to an explicit `parquet/<table>/part_0.parquet` file because DuckDB's `COPY TO` otherwise writes a regular file at the directory path (even with `FILENAME_PATTERN`), which the next step's `scan_table` cannot find.