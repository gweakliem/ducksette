# Spike 1 results — DuckDB-Wasm over HTTP, milestone 1

Date: 2026-12-24. Local dev server (`scripts/serve-data.ts`, Range + CORS + Timing-Allow-Origin), Nuxt dev server, Chromium via browser automation.

## Versions chosen

- `@duckdb/duckdb-wasm@1.33.1-dev57.0` (exact). GitHub release `v1.33.0` exists but npm never got a `1.33.0`; the release notes say there is no functional difference from 1.32.0 — the release was to fix npm publishing. `1.33.1-dev57.0` is the npm `latest` tag cut after it. Not independently verified that it is byte-for-byte the tag.
- `typescript@~5.9.3`: npm `latest` is TypeScript 7, and `vue-tsc@3.4.4` fails under it. Pinned.
- `nuxt@4.7.1`, `apache-arrow@21.2.0`, `tailwindcss@4.3.5`, Node 24.13.0, pnpm 12.15.0.

## Data

NYC TLC yellow taxi, January 2024 — 2,964,624 rows, 49,961,641 bytes, 19 columns.

## Finding: remote file access must use the JS filesystem, not the SQL httpfs extension

First run used `SELECT ... FROM read_parquet('http://localhost:8787/...')` inside DuckDB-Wasm with default settings. The local server's `/__stats` showed 5 requests totalling **49,961,641 bytes = 100% of the file**; the only GET had no `Range` header. This matches duckdb-wasm issue #2153 / #2228 (full-file download, range detection broken on 1.30+).

Fix, now in `app/lib/engine/wasm.ts`:

```ts
await db.open({ filesystem: { forceFullHTTPReads: false, allowFullHTTPReads: true, reliableHeadRequests: false } })
await db.registerFileURL(name, url, DuckDBDataProtocol.HTTP, false)
```

and query `read_parquet('<registered name>')`.

Second run, after the change: **28 range requests, 27,237,034 bytes (54.5% of the file)** for the whole spike page (count(*), first 20 rows, filtered count). Request log shows 16 KB → 64 KB → 256 KB → 1 MB → 4 MB → 16 MB exponential read-ahead chunks plus an 8 KB footer read; no request overlapped the whole file. `SELECT count(*)` and `LIMIT 20` are served from metadata plus small reads; the filtered count over `payment_type` and `passenger_count` is what pulls larger chunks (row-group scans, single row group in this file).

Range behaviour therefore works and is measurable, but be aware the read-ahead grows to 16 MB chunks on a single-row-group file. For large multi-row-group / multi-file DuckLake datasets the skipped row groups keep the transfer much lower; verify again with the real DuckLake in M2.

## Timing (warm-ish browser, localhost, dev server)

| Step | ms |
|---|---|
| engine ready (fetch wasm ~1.4 MB? bundle, instantiate, connect) | 1466 |
| count(*) over 2.96M rows | 399 |
| SELECT * LIMIT 20 | 201 |
| filtered count (payment_type=1, passenger_count=1) → 1,812,609 | 183 |

Eagerly built bundles are `.output/public` ~76 MB total, 17.9 MB gzip: `duckdb-eh.wasm` 34 MB and `duckdb-mvp.wasm` 39 MB are both emitted by the build, but `selectBundle` loads only the matching one at runtime (plus its ~0.8 MB worker).

## Measurement gotchas

- `PerformanceResourceTiming` in the main page does not see the worker's parquet fetches (the one entry is the page's own HEAD request). Server-side counters (`/__stats`) gave the real byte numbers.
- DuckDB `BIGINT`/`DECIMAL` come back as BigInt from Arrow; `JSON.stringify` throws on it, which broke Vue rendering until `normalizeRow()` in the engine converts BigInt to Number/String.
- `PULocationID`/`DOLocationID` etc. are fine; timestamps arrive as epoch ms numbers.
- Nuxt `generate` creates a `dist` symlink to `.output/public` — gitignore `dist`, not just `dist/`.

## Not done (blocked on credentials)

- R2 bucket, CORS apply (`wrangler r2 bucket cors put`), and `upload:data` were not exercised: no bucket or API token. `infra/r2-cors.json`, `scripts/upload-data.ts`, `scripts/check-remote.ts` are written and typecheck, but upload and the 206/CORS probe against R2 are unverified.
- Frozen DuckLake on R2 (M2), table view/facets/profile/canned queries (M3–M6), visualizations, and the Python prepare CLI with `uv` (M7) are out of scope for milestone 1.
