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

# 1. Fetch the demo dataset (NYC TLC yellow taxi, Jan 2024, ~50 MB)
mkdir -p data/taxi
curl -L -o data/taxi/yellow_tripdata_2024-01.parquet \
  https://d37ci6vzurychx.cloudfront.net/trip-data/yellow_tripdata_2024-01.parquet

# 2. Serve it with Range + CORS (separate terminal)
pnpm serve:data     # http://localhost:8787/__stats shows bytes sent

# 3. Run the app (separate terminal)
pnpm dev            # http://localhost:3000
```

To use object storage instead, copy `.env.example` to `.env`, fill in the R2/S3 values, upload the file with `pnpm upload:data data/taxi/yellow_tripdata_2024-01.parquet taxi`, apply `infra/r2-cors.json` to the bucket, and change the table `source` in `config/datasets.json` to the public HTTPS URL.

## Layout

```
app/
  pages/index.vue         milestone-1 spike page (timings + sample rows)
  lib/engine/types.ts     Engine interface (query, registerTable, listTables, describeTable)
  lib/engine/wasm.ts      DuckDB-Wasm implementation
  lib/config/             typed dataset config loader
  composables/useDuckDB.ts singleton engine
config/datasets.json      dataset + table registry (add any dataset here)
scripts/serve-data.ts     local Range/CORS server (with /__stats)
scripts/check-remote.ts   checks 206 + CORS headers on a remote URL
scripts/upload-data.ts    S3-API upload (R2 by default)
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
