# ducksette

A stateless, publishable data browser for DuckDB — "what Datasette does for SQLite, rebuilt around how DuckDB and Parquet actually work". The app is a static Nuxt SPA with DuckDB-Wasm querying Parquet over HTTP byte ranges, either through a frozen DuckLake catalog or a plain Parquet/CSV/JSON URL. Every view is just a URL, and every view has a `_format=json` equivalent.

See `ducksette-design.md` for the design notes, `docs/decisions.md` for implementation decisions and the reasons behind them, and `notes/` for per-milestone measurements.

## Requirements

- Node.js 24+ and pnpm 12. Install pnpm with `curl -fsSL https://get.pnpm.io/install.sh | sh -` (standalone, no Node needed), `npx get-pnpm`, or `npm install -g pnpm@latest`; verify with `pnpm --version`.
- [uv](https://docs.astral.sh/uv/) for the Python prepare CLI (`prepare/`, pinned to `duckdb==1.5.4`; uv installs Python 3.11+ itself).
- For publishing only: a bucket on any S3-compatible object store (Cloudflare R2, AWS S3, Google Cloud Storage via its S3/XML interoperability API, Hugging Face Storage Buckets, MinIO, …) with public read access.

## Quick start

```bash
pnpm install
pnpm dev        # http://localhost:3000
```

That is enough to browse the demo dataset: `config/datasets.json` points at the public R2 copies of the NYC TLC yellow-taxi tables, so no local data or credentials are needed. The index page lists the two tables, the canned queries (with Vega-Lite charts), the profile pages, and the SQL editor.

## Try it on your own dataset

### 1. Write a prepare spec

The prepare CLI takes Parquet, CSV or JSON input (a path, a glob, or a list of paths) and writes a sorted, optionally Hive-partitioned Parquet layout, a small summary `.duckdb`, and a frozen DuckLake catalog. Put raw inputs under `data/` (gitignored) and create `config/prepare/<dataset>.json`:

```json
{
  "dataset": "my-data",
  "base_url": "http://localhost:8787/prepared",
  "out": "data/prepared",
  "tables": [
    {
      "name": "events",
      "input": "data/raw/events-*.parquet",
      "format": "parquet",
      "sort_by": ["event_time"],
      "partitions": ["event_type"],
      "row_group_size": 122880,
      "compression": "zstd"
    }
  ]
}
```

Dataset-level fields: `dataset` (must match the id used in `config/datasets.json`), `out` (output directory, required), `base_url` (public URL that will serve `out`; the catalog stores absolute Parquet URLs under `${base_url}/parquet/...`).

Per-table fields:

- `name` — table name; a plain SQL identifier, used in SQL and URLs.
- `input` — file path, glob, or list of paths. `format` is `parquet`, `csv` or `json` (inferred from the extension if omitted).
- `sort_by` — columns to sort by, so Parquet min/max statistics prune row groups. `COPY` runs single-threaded so row groups are globally sorted.
- `partitions` — optional Hive partition columns (`col=value/part_0.parquet`). Partition columns still appear in the schema.
- `row_group_size` (default 122880) and `compression` (default `zstd`).

### 2. Build it

The catalog builder HEADs each Parquet file as it adds it, so serve `data/` locally with Range + CORS first:

```bash
pnpm serve:data                                      # terminal 1: http://localhost:8787, serves data/
pnpm prepare:build config/prepare/my-data.json       # terminal 2
```

`prepare:build` writes:

```
data/prepared/parquet/<table>/...        Parquet (Hive partitions, or part_0.parquet when unpartitioned)
data/prepared/summary/<dataset>.duckdb   summary artifact (stats, facets, sample rows)
data/prepared/lake/<dataset>.ducklake    frozen DuckLake catalog (absolute URLs from base_url)
```

and verifies row counts against the input. If the output is not reachable over HTTP yet, run `build` with `--no-catalog` (or `--no-summary`) and build the catalog later with `pnpm prepare:catalog <spec> --base-url <url>`. `pnpm prepare:summary <spec>` rebuilds just the summary from Parquet already written. `--out` and `--base-url` override the spec.

The summary artifact is optional but recommended for large tables: it holds unfiltered row counts, `SUMMARIZE` column stats, top-50 facet counts for every column with ≤500 distinct values, and a 100-row sample, so landing pages and profiles load instantly. Without it (or if it fails to fetch) the app falls back to live queries, which on millions of rows can take tens of seconds. `lake.summary` in the config is optional, so omit it to skip the summary entirely.

### 3. Point the app at it

Add the dataset to `config/datasets.json`:

```json
{
  "siteTitle": "ducksette",
  "datasets": [
    {
      "id": "my-data",
      "title": "My data",
      "description": "Optional blurb.",
      "lake": {
        "alias": "my",
        "catalog": "http://localhost:8787/prepared/lake/my-data.ducklake",
        "summary": "http://localhost:8787/prepared/summary/my-data.duckdb"
      },
      "tables": [
        { "name": "events", "title": "Events", "facets": ["event_type"], "sortable": ["event_time"] }
      ],
      "queries": []
    }
  ]
}
```

The config is imported at build time, so restart `pnpm dev` after editing it. `lake.alias` (`my` here) is the SQL schema name: tables are `my.events` in canned queries and the SQL editor. One lake can hold several tables in one dataset, which lets canned queries join them; joining across two datasets would need separate lake attachments.

To browse a single file without preparing anything, omit `lake` and give each table a direct `"source": "https://.../file.parquet"` (plus optional `"format": "parquet" | "csv" | "json"`). Direct sources also need HTTPS, Range and CORS; canned queries then need to spell out their own `read_parquet(...)` FROM clause. A dataset with `lake` ignores `source`.

### 4. Publish it (optional)

Data publishing is a local command using credentials in `.env`; the SPA is static and can be built on CI. The upload helpers speak the S3 API through `aws4fetch` and work with any S3-compatible endpoint; provider presets cover R2, AWS S3, GCS and Hugging Face Storage Buckets (see the table below).

1. Copy `.env.example` to `.env` and fill in `S3_PROVIDER`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and the public base URL (`S3_PUBLIC_URL`, no trailing slash). The legacy `R2_*` variables are still accepted when only R2 is configured.

   | Provider | `S3_PROVIDER` | API endpoint | Region | Public read URL (`S3_PUBLIC_URL`) |
   | --- | --- | --- | --- | --- |
   | Cloudflare R2 | `r2` | `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com` | `auto` | bucket Public Development URL or connected custom domain (required) |
   | AWS S3 | `s3` | `https://s3.<region>.amazonaws.com` | e.g. `us-east-1` | `https://<bucket>.s3.<region>.amazonaws.com`, CloudFront, or a website endpoint |
   | Google Cloud Storage | `gcs` | `https://storage.googleapis.com` | `auto` | `https://storage.googleapis.com/<bucket>` (or a custom domain / CDN) |
   | Hugging Face Storage Buckets | `hf` | `https://<HF_NAMESPACE>.s3.hf.co` | `us-east-1` | `https://huggingface.co/buckets/<namespace>/<bucket>/resolve` |
   | Other S3-compatible (MinIO, …) | `custom` | `S3_ENDPOINT` (required) | `auto` or set `S3_REGION` | required |

   Set `S3_ENDPOINT` to override the default endpoint, `S3_REGION` to override the signing region, and `S3_FORCE_PATH_STYLE=false` for virtual-hosted AWS S3 addressing (path-style is the default and is required by R2/GCS/HF). Provider credentials: R2 API token (Access Key ID/Secret), AWS IAM keys, GCS HMAC keys (`GOOG1…`), or S3 credentials generated from a Hugging Face access token (`HFAK…`).

   The bucket must be publicly readable and allow CORS from the site origin with `Range` headers. The bucket needs `GET`/`HEAD` with HTTP 206 to `Range`. Put your origins in `infra/cors.json`:

   ```json
   {
     "rules": [{
       "AllowedOrigins": ["http://localhost:3000", "https://your-site.example"],
       "AllowedMethods": ["GET", "HEAD"],
       "AllowedHeaders": ["Range", "If-Match", "If-None-Match"],
       "ExposeHeaders": ["Content-Range", "Content-Length", "Accept-Ranges", "ETag"],
       "MaxAgeSeconds": 3600
     }]
   }
   ```

   and apply it with `pnpm cors:put` (S3 `PutBucketCors`; works on R2, S3 and GCS). Hugging Face Storage Buckets do not support `PutBucketCors` through the S3 gateway and custom S3 endpoints may differ, so configure CORS in that provider's console/CDN instead. `node --experimental-strip-types scripts/check-remote.ts <url>` checks a remote URL for 206 + CORS headers.

2. Add `config/deploy/<dataset>.json`:

   ```json
   {
     "dataset": "my-data",
     "prepare": "config/prepare/my-data.json",
     "data_prefix": "prepared",
     "site_url": "https://your-site.example/"
   }
   ```

3. Run `pnpm deploy config/deploy/my-data.json` (defaults to `config/deploy/nyc-taxi.json`). It builds the Parquet (skipping catalog and summary in this step), uploads Parquet to `${S3_PUBLIC_URL}/${data_prefix}/parquet/...`, rebuilds the DuckLake catalog against that public URL (overriding the prepare spec's `base_url`), uploads the catalog, builds and uploads the summary, then HEAD-verifies every public URL it published. The catalog URL is `${S3_PUBLIC_URL}/${data_prefix}/lake/<dataset>.ducklake`; the summary URL mirrors it under `summary/`. Because the catalog bakes in the serving host, re-run `pnpm deploy` or `pnpm prepare:catalog --base-url <new>` whenever the host changes. `pnpm upload:data <file-or-dir> [prefix]` uploads manually if needed.

4. Update `config/datasets.json` to the public catalog/summary URLs, then build the SPA:

   ```bash
   pnpm generate   # static site in .output/public
   ```

   Deep links need an SPA fallback: `pnpm generate` emits `200.html` and `404.html`, so a host that serves the SPA shell for unknown paths works (GitHub Pages, Cloudflare Pages with single-page-application handling, Netlify `/* /200.html 200`). The included workflow `.github/workflows/pages.yml` builds with `NUXT_APP_BASE_URL=/ducksette/` and deploys to GitHub Pages on push to `main`; for a fork, change that path to `/<repo>/` (or `/` for a user site), add your origin to the bucket CORS list, and enable Pages once (`gh api -X POST repos/<owner>/<repo>/pages -f build_type=workflow`). `nuxt.config.ts` reads `NUXT_APP_BASE_URL` for sub-path hosting.

## Configuration reference (`config/datasets.json`)

Top level: `siteTitle`, `datasets`.

Dataset:

- `id` — URL segment (`/d/<id>/<table>`, `/q/<id>/<query>`); must match the prepare spec's `dataset` for the publish tooling.
- `title`, optional `description`.
- `lake` — optional frozen DuckLake:
  - `alias` — plain SQL identifier used as the schema name in SQL.
  - `catalog` — public URL of `<dataset>.ducklake`.
  - `summary` — optional public URL of `<dataset>.duckdb`.
- `tables` — list of:
  - `name` — table name (must match the DuckLake table or the prepare table `name`).
  - `title` — optional display title.
  - `source`, `format` — direct-file mode only.
  - `facets` — columns shown in the facet sidebar. Facet counts exclude the facet's own column filter, omit NULLs, and are live `GROUP BY`s except for the unfiltered summary snapshot; the UI shows the top 10 with "show N more" up to 50.
  - `sortable` — columns offered as sort options in the UI.
  - `charts` — reserved; not rendered on table views.
- `queries` — list of canned queries:
  - `id` (`[A-Za-z0-9_-]+`), `title`, optional `description`.
  - `sql` — a single DuckDB statement. Reference lake tables as `alias.table`. Declare parameters as `$name` in SQL and in `params`; values come from the URL query string (`?name=value`) and are substituted as escaped SQL literals (numbers bare, other values quoted, empty → `NULL`). A `$token` inside a SQL string literal would also be substituted, so avoid `$` followed by an identifier in literals.
  - `params` — `{ name, label?, description?, placeholder?, default? }`.
  - `charts` — optional Vega-Lite figures shown between the summary line and the results table: `{ id?, title?, description?, spec }`. `spec` is a Vega-Lite spec (top-level `mark` + `encoding`, or a `layer` array of specs); the query rows replace `data`, `width` defaults to `'container'`, `height` to `280`, and `title` becomes the figure caption. Charts appear in a two-column grid and are included in JSON output.

Config validation runs at load time and throws on duplicate ids, undeclared or unused `$params`, invalid chart specs, missing catalog URLs, or tables missing both a `lake` and a `source`.

## URLs and views

All views are plain URLs; state lives in the query string.

- `/` — dataset and table index.
- `/d/<dataset>/<table>` — table view:
  - `page` (1-based), `page_size` (10 / 25 / 50 / 100, default 25), `sort`, `order` (`asc` default, `desc`)
  - filters `f.<column>=<value>`, with operators `__ne`, `__gt`, `__gte`, `__lt`, `__lte`, `__contains` (case-insensitive substring)
  - `_format=json` — JSON rendering of the same result (columns, rows, total, facets, filters, sort, and which parts came from the summary vs live)

  Example: `/d/nyc-taxi/yellow_trips_2024_01?page=2&page_size=50&sort=fare_amount&order=desc&f.payment_type=1&f.trip_distance__gt=10`
- `/d/<dataset>/<table>/profile` — `SUMMARIZE`-style column profile (+ `_format=json`), served from the summary artifact when available.
- `/q/<dataset>/<queryId>` — canned query with parameter form, effective SQL, charts, results table (HTML capped at 500 rows), and `_format=json`.
- `/sql` and `/sql/<dataset>?sql=...` — read-only ad-hoc SQL editor with a schema sidebar; the statement is stored in the URL, HTML results cap at 500 rows, and JSON returns all rows. The guard is keyword-based and intended to stop accidents, not to sandbox untrusted SQL (the data is public and the engine runs in the browser).

The table page takes its unfiltered landing state (row count, default page rows, default facets) from the summary artifact when present; any filter, other sort, or later page runs live and reports `(live)` next to the timing. The profile does the same with column stats.

## Project layout

```
app/
  pages/index.vue                          dataset/table list
  pages/d/[datasetId]/[table]/index.vue    URL-driven table view (sort, filters, facets, paging, JSON)
  pages/d/[datasetId]/[table]/profile.vue  column profile view (+ JSON)
  pages/q/[datasetId]/[queryId].vue        canned query view (+ params, charts, JSON)
  pages/sql/index.vue                      SQL editor dataset picker
  pages/sql/[datasetId].vue                read-only SQL editor (+ schema sidebar, JSON)
  components/ChartView.vue                 lazy Vega-Lite renderer (vega-embed)
  lib/sql.ts                               read-only SQL guard, row cap, default LIMIT
  lib/summary.ts                           summary artifact queries
  lib/table.ts                             URL state parse/serialize, SQL builder, cell formatting
  lib/query.ts                             canned-query param resolution and SQL literal substitution
  lib/charts.ts                            chart spec preparation for rendering / JSON
  lib/engine/types.ts                      Engine interface
  lib/engine/wasm.ts                       DuckDB-Wasm implementation
  lib/config/loader.ts, types.ts           typed dataset config loader and validation
  composables/useDuckDB.ts                 singleton engine
config/datasets.json                       dataset + table + query registry
config/prepare/<dataset>.json              prepare spec (inputs, sort, partitions, row group size, base_url)
config/deploy/<dataset>.json               deploy spec (dataset, prepare spec, object key prefix, site URL)
prepare/                                   Python/uv prepare CLI (ducksette_prepare)
scripts/deploy.ts                          pnpm deploy: prepare, upload, catalog, summary, verify
scripts/lib/storage.ts                     S3-compatible upload helpers (aws4fetch)
scripts/serve-data.ts                      local Range/CORS data server with /__stats
scripts/check-remote.ts                    checks 206 + CORS headers on a remote URL
scripts/upload-data.ts                     pnpm upload:data
scripts/put-cors.ts                        applies infra/cors.json
scripts/build_lake.py                      legacy single-file DuckLake builder used by pnpm lake:build
infra/cors.json                            bucket CORS rules
.github/workflows/pages.yml                build the SPA and deploy to GitHub Pages
docs/decisions.md                          implementation decisions
notes/                                     per-milestone results and measurements
```

## pnpm scripts

| Script | What it does |
| --- | --- |
| `pnpm dev` | Nuxt dev server (http://localhost:3000) |
| `pnpm generate` | Static build into `.output/public` |
| `pnpm typecheck` | `nuxt typecheck` |
| `pnpm serve:data` | Serve `data/` on :8787 with Range, CORS and `/__stats` |
| `pnpm prepare:build <spec>` | Raw data → Parquet layout, summary, DuckLake catalog |
| `pnpm prepare:catalog <spec>` | Rebuild only the catalog (after upload or a `base_url` change) |
| `pnpm prepare:summary <spec>` | Rebuild only the summary artifact from prepared Parquet |
| `pnpm deploy [deploy-spec]` | Build + upload + catalog + summary + verify public URLs |
| `pnpm upload:data <file-or-dir> [prefix]` | Upload a file or directory tree to the bucket |
| `pnpm cors:put` | Apply `infra/cors.json` to the bucket |
| `pnpm lake:build` | Legacy single-file catalog builder (`scripts/build_lake.py`) |

## Checks

```bash
pnpm typecheck
pnpm generate
```

The notes in `notes/` describe the state when each feature was built (including timings and measurements) and may mention older commands that the `pnpm` scripts now wrap.
