# Milestone 8: deploy results

Published SPA: https://eighty-twenty.net/ducksette/ (GitHub Pages, repo `gweakliem/ducksette`,
project path `/ducksette/`, custom domain already attached to the repo's Pages site).
Data: R2 bucket `ducksette-nyc-taxi` under `prepared/`.

## Pipeline

```
pnpm deploy          # data: prepare -> upload parquet -> rebuild catalog at public URL -> upload catalog -> verify
git push origin main # SPA: GitHub Actions builds with NUXT_APP_BASE_URL=/ducksette/ and deploys .output/public to Pages
```

`config/deploy/nyc-taxi.json` names the dataset, the prepare spec, the R2 key prefix and the
public site URL. `scripts/deploy.ts` uses `R2_*` from `.env` (via `node --env-file=.env`) and
shells out to `uv run --project prepare ducksette-prepare …`; upload helpers moved to
`scripts/lib/r2.ts` (shared by `scripts/upload-data.ts`).

Deploy run on 2026-12-27:

- build: 5 Parquet files, 2,964,624 rows, 38.1 MB
- upload: 5 Parquet objects to `prepared/parquet/...`
- catalog rebuilt with `--base-url https://pub-76caa2ddfbf34e93ae1e924bc8564c87.r2.dev/prepared`
  (4,468,736 bytes) and uploaded to `prepared/lake/nyc-taxi.ducklake`
- verification: HEAD on the catalog + 5 Parquet URLs, all `200`

## Hosting details

- Nuxt `app.baseURL` is `process.env.NUXT_APP_BASE_URL || '/'`; the Pages workflow sets
  `NUXT_APP_BASE_URL=/ducksette/`. Generated HTML references `/ducksette/_nuxt/...` and the
  client router uses the same base, so `/ducksette/d/...` and `/ducksette/q/...` resolve.
- `.output/public` contains `index.html`, `200.html`, `404.html`. GitHub Pages serves
  `404.html` for unknown paths; because Nuxt's `404.html` is the full SPA shell it boots and
  the client router renders the deep link. Direct requests to
  `/ducksette/d/nyc-taxi/yellow_trips_2024_01` and `/ducksette/q/nyc-taxi/trips_by_hour`
  return HTTP 404 with the SPA shell and render correctly.
- The repo's Pages site has the custom domain `eighty-twenty.net` (`gh api
  repos/gweakliem/ducksette/pages` reports `html_url: http://eighty-twenty.net/ducksette/`);
  `https://gweakliem.github.io/ducksette/` 301s there.
- R2 CORS `AllowedOrigins` now includes `https://eighty-twenty.net` and
  `https://gweakliem.github.io` in addition to the two localhost origins. CORS header changes
  on R2 take a few seconds to propagate; `scripts/check-remote.ts --origin` passes for the
  catalog and a Parquet partition.
- GitHub Pages must be enabled with `build_type=workflow`
  (`gh api -X POST repos/gweakliem/ducksette/pages -f build_type=workflow`), otherwise the
  `pages.yml` workflow fails at deploy.

## Verification (Chromium, live site)

- `/ducksette/` — lists NYC TLC Yellow Taxi, `yellow_trips_2024_01` + profile link, and the
  three canned queries.
- `/ducksette/d/nyc-taxi/yellow_trips_2024_01?f.payment_type=0&sort=fare_amount&order=desc`
  — rows 1–25 of 140,162 (exact URL filter), count 228 ms, page 789 ms, facets 1083 ms.
- `/ducksette/q/nyc-taxi/trips_by_hour` — 24 rows, 19.6 s, 2 SVG charts with captions
  ("Trips by pickup hour", "Average fare by pickup hour").
- `/ducksette/q/nyc-taxi/fare_threshold?min_fare=50&_format=json` — 5 rows, `charts` and
  `params` present.
- Workflow run `52041067184`: build 26 s, deploy 11 s. Non-blocking annotation: GitHub warns
  that `actions/deploy-pages@v4` still targets Node 20 and is forced onto Node 24.

## Not built / deferred

- No custom `CNAME` file in the repo — the custom domain is a Pages setting, so a fresh fork
  deploys to `https://<owner>.github.io/<repo>/` without it. A different repo/owner needs
  `NUXT_APP_BASE_URL` updated in `.github/workflows/pages.yml` and its origin added to
  `infra/r2-cors.json` (plus `pnpm cors:put`).
- Data publishing stays a local command (uses local R2 credentials); SPA publishing is CI on
  push. No GitHub Actions secrets are configured for R2.
- Old R2 objects from milestones 1–2 (`taxi/`, `lake/`) were left in place; nothing references
  them now.
