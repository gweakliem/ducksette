# ducksette — design notes

These notes are a working record of decisions, and can be revised as the prototype teaches us things.

## What it is

A stateless, publishable data browser for DuckDB: what Datasette does for SQLite, rebuilt around how DuckDB and Parquet actually work.

**Datasette parts to keep:**
- Every view (filters, facets, sort, query) is fully described by its URL.
- Every page has a JSON equivalent.
- Canned (saved) queries.
- Read-only publishing.

**Parts to drop or rethink:**
- Row pages and foreign-key navigation. Lake data has no rowids or primary keys.
- In their place: column profiling (`SUMMARIZE`), schema and partition views, and sampling.

**Where it sits:** at the consuming and publishing end, not the authoring end. Notebooks (the DuckDB UI, marimo, Jupyter) are where people explore. ducksette is the publish target: saved queries, facet configs and chart specs, served read-only.

## Prior art

- **datasette-parquet** (cldellow): DuckDB under Datasette, by faking a sqlite3 interface and transpiling queries with sqlglot. It shows that shimming Datasette fights its SQLite assumptions: facets get disabled, there are no joins with SQLite tables, and it's read-only.
- **The DuckDB local UI** (`duckdb -ui`): a notebook-style workbench for authoring, not publishing.
- **Simon Willison, June 2026:** research showing DuckDB can be sandboxed for untrusted SQL as well as SQLite can, or better. `read_only=True` alone is not enough. This matters for any future native server.
- **AccessMRF** (duckdb.org, Dec 15 2026): about 10 TB, roughly 150k Parquet files, served as a frozen DuckLake and queried by DuckDB-Wasm in the browser. Static storage only, a daily rebuild, and a fixed hosting cost. This is the model for prototype 1. See the writeup at [Making Healthcare Pricing Data Accessible in the Browser](https://duckdb.org/2026/12/15/accessmrf-browser-healthcare-prices)
- [dux](https://duckdb.org/2026/12/16/dux-preview) is also interesting with its integration with local LLMs.

## Architecture

### Engine abstraction (from day one)
One front end and a small engine interface: run SQL and return Arrow or rows, plus listing tables and schemas.
- **Engine A (prototype 1):** DuckDB-Wasm in the browser.
- **Engine B (later):** a native Rust single binary that serves the same SPA (duckdb-rs `bundled`, axum, rust-embed).

The UI, the URL format and the SQL generation are shared. Which engine runs them is a deployment choice.

### Data: frozen DuckLake
- A catalog plus Parquet files on static hosting (S3, R2 or a CDN). 
- The catalog doubles as the file manifest. HTTPS can't list directories, so globbing doesn't work. Partition and statistics metadata let DuckDB skip files.
- We should also be able to handle Iceberg, which means reading manifests and handling things like deletion vectors.
- **Build with S3, serve over HTTPS.** Build the catalog through the S3 API, which walks files faster, using relative paths. Then point the catalog root at the public HTTPS URL. No rebuild needed.
- Updates mean rebuilding the snapshot on a schedule. Staleness is accepted.

### Publishing = prepare + deploy
1. **Prepare** (a Python/uv CLI): take raw data and write well-laid-out Parquet. That means sensible row-group sizes, Hive-style partitions on common filter columns, and sorting so min/max statistics prune well. Build the frozen DuckLake catalog. Optionally build a small summary `.duckdb` with rollups, facet counts and a sample, for instant landing pages.
2. **Deploy:** upload the files and the static SPA, and point the SPA config at the catalog URL.

### Front end (Nuxt)
- Static SPA output (`ssr: false`, generated). No server.
- Pages: dataset list, then table view (filters, facets, sort), schema/profile view, SQL editor, canned queries.
- URL state is the single source of truth. Encode it compactly but keep it readable.
- Config is declarative (YAML/JSON): datasets, canned queries, default facets, chart specs. Hold off on a plugin system until there's a real need.

## Prototype 1 — milestones

1. **Spike:** load DuckDB-Wasm in a bare Nuxt page and query one remote Parquet file over HTTPS. Measure cold-start and first-query latency.
2. **Frozen DuckLake spike:** use a Python script to build a tiny DuckLake from sample Parquet, freeze it, host it statically (or locally with range-request support), and query it from Wasm. Confirm file pruning works over HTTP.
3. **Table view:** paginated rows, column filters, sort, all in the URL.
4. **Facets:** GROUP BY counts for chosen columns, click to filter. This is the headline feature; benchmark it.
5. **Profile view:** `SUMMARIZE` output per table.
6. **Canned queries and config file.**
7. **Prepare CLI:** go from raw data to Parquet layout to frozen catalog, ideally in one command.

## Risks and open questions

- **Wasm limits:** memory caps, less parallelism, cold-start size. Where does facet performance fall off, by rows and by number of files?
- **Caching:** AccessMRF doesn't describe its caching. Look at HTTP cache headers and CDN behavior for Parquet range requests, and whether DuckDB-Wasm caches fetched data within a session.
- **Maturity:** DuckLake support in DuckDB-Wasm is new. Verify which versions and extensions work, and pin them.
- **Abuse:** with static hosting, the only real exposure is bandwidth. Is there a need for rate limits or a CDN in front?
- **Private data** is out of scope for prototype 1. It's the main reason to build Engine B.
- **Sample dataset:** not chosen yet. Pick something with a few columns worth faceting, and big enough (tens of millions of rows or more) to stress the Wasm path.
