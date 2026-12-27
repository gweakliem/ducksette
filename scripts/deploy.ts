// Publish a dataset: prepare Parquet -> upload -> rebuild catalog at the public URL -> upload
// catalog -> verify the public URLs. The static SPA is built and deployed to GitHub Pages by
// .github/workflows/pages.yml on push to main.
//
// usage: node --env-file=.env --experimental-strip-types scripts/deploy.ts [config/deploy/<dataset>.json]

import { spawnSync } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { storageConfig, uploadPath, walkFiles } from './lib/storage.ts'

interface PrepareSpec {
  dataset: string
  base_url: string
  out: string
  tables: Array<{ name: string; partitions?: string[] }>
}

interface DeploySpec {
  dataset: string
  prepare: string
  data_prefix: string
  site_url?: string
}

const specArg = process.argv[2] ?? 'config/deploy/nyc-taxi.json'
const deploy = JSON.parse(await readFile(specArg, 'utf8')) as DeploySpec
for (const key of ['dataset', 'prepare', 'data_prefix'] as const) {
  if (!deploy[key]) {
    console.error(`deploy spec ${specArg}: missing ${key}`)
    process.exit(1)
  }
}

const preparePath = deploy.prepare
const prepare = JSON.parse(await readFile(preparePath, 'utf8')) as PrepareSpec
if (prepare.dataset !== deploy.dataset) {
  console.error(`deploy spec dataset ${deploy.dataset} does not match prepare spec dataset ${prepare.dataset}`)
  process.exit(1)
}

const { publicBase } = storageConfig()
const dataPrefix = deploy.data_prefix.replace(/^\/+|\/+$/g, '')
const dataBase = `${publicBase}/${dataPrefix}`
const outDir = prepare.out
const parquetDir = join(outDir, 'parquet')
const lakeDir = join(outDir, 'lake')
const summaryDir = join(outDir, 'summary')
const catalogUrl = `${dataBase}/lake/${deploy.dataset}.ducklake`
const summaryUrl = `${dataBase}/summary/${deploy.dataset}.duckdb`

function step(name: string): () => void {
  const t0 = Date.now()
  console.log(`\n== ${name}`)
  return () => console.log(`-- ${name} done in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
}

function run(cmd: string, args: string[]): void {
  console.log(`$ ${cmd} ${args.join(' ')}`)
  const res = spawnSync(cmd, args, { stdio: 'inherit' })
  if (res.status !== 0) {
    throw new Error(`${cmd} exited with status ${res.status}`)
  }
}

async function verifyPublic(): Promise<void> {
  const targets = [catalogUrl, summaryUrl]
  for (const file of await walkFiles(parquetDir)) {
    targets.push(`${dataBase}/parquet/${relative(parquetDir, file).split(sep).join('/')}`)
  }
  let failed = 0
  for (const url of targets) {
    const res = await fetch(url, { method: 'HEAD' })
    const ok = res.ok
    if (!ok) failed++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${res.status} ${url}`)
  }
  if (failed > 0) throw new Error(`${failed} public URL(s) failed verification`)
}

try {
  const donePrepare = step('build Parquet layout')
  run('uv', [
    'run',
    '--project',
    'prepare',
    'ducksette-prepare',
    'build',
    preparePath,
    '--no-catalog',
    '--no-summary',
  ])
  donePrepare()

  const doneParquetUpload = step('upload Parquet to object storage')
  await uploadPath(parquetDir, `${dataPrefix}/parquet`, console.log)
  doneParquetUpload()

  const doneCatalog = step('build frozen DuckLake catalog for the public URL')
  run('uv', [
    'run',
    '--project',
    'prepare',
    'ducksette-prepare',
    'catalog',
    preparePath,
    '--out',
    outDir,
    '--base-url',
    dataBase,
  ])
  doneCatalog()

  const doneCatalogUpload = step('upload catalog to object storage')
  await uploadPath(lakeDir, `${dataPrefix}/lake`, console.log)
  doneCatalogUpload()

  const doneSummary = step('build summary artifact from prepared Parquet')
  run('uv', [
    'run',
    '--project',
    'prepare',
    'ducksette-prepare',
    'summary',
    preparePath,
    '--out',
    outDir,
  ])
  doneSummary()

  const doneSummaryUpload = step('upload summary artifact to object storage')
  await uploadPath(summaryDir, `${dataPrefix}/summary`, console.log)
  doneSummaryUpload()

  const doneVerify = step('verify public URLs')
  await verifyPublic()
  doneVerify()

  const catalogStat = await stat(join(lakeDir, `${deploy.dataset}.ducklake`))
  const summaryStat = await stat(join(summaryDir, `${deploy.dataset}.duckdb`))
  console.log(
    `\npublished dataset ${deploy.dataset}: catalog ${catalogUrl} (${catalogStat.size} bytes), ` +
      `summary ${summaryUrl} (${summaryStat.size} bytes)`,
  )
  if (deploy.site_url) {
    console.log(`SPA: ${deploy.site_url} (built from config/datasets.json and deployed by GitHub Pages on push to main)`)
    console.log('to redeploy the SPA without a new commit: gh workflow run pages.yml')
  }
} catch (e) {
  console.error(`\ndeploy failed: ${e instanceof Error ? e.message : e}`)
  process.exit(1)
}
