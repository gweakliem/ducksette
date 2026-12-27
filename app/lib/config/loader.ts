import raw from '../../../config/datasets.json'
import type { DatasetConfig, QueryConfig, SiteConfig, TableConfig } from './types'
import { SUMMARY_ALIAS } from '../summary'

const config = raw as SiteConfig

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
const PARAM_TOKEN = /\$([A-Za-z_][A-Za-z0-9_]*)/g

function validateQueries(ds: DatasetConfig): void {
  const ids = new Set<string>()
  for (const q of ds.queries ?? []) {
    if (!q.id) throw new Error(`dataset ${ds.id}: query missing id`)
    if (!/^[A-Za-z0-9_-]+$/.test(q.id)) throw new Error(`dataset ${ds.id}: query id ${q.id} must match [A-Za-z0-9_-]+`)
    if (ids.has(q.id)) throw new Error(`dataset ${ds.id}: duplicate query id ${q.id}`)
    ids.add(q.id)
    if (!q.title) throw new Error(`dataset ${ds.id}/${q.id}: query missing title`)
    if (!q.sql || !q.sql.trim()) throw new Error(`dataset ${ds.id}/${q.id}: query missing sql`)
    const declared = new Set<string>()
    for (const p of q.params ?? []) {
      if (!IDENT.test(p.name) || p.name.startsWith('_')) {
        throw new Error(`dataset ${ds.id}/${q.id}: parameter ${p.name} must be a plain identifier not starting with _`)
      }
      if (declared.has(p.name)) throw new Error(`dataset ${ds.id}/${q.id}: duplicate parameter ${p.name}`)
      declared.add(p.name)
    }
    const referenced = new Set<string>()
    for (const m of q.sql.matchAll(PARAM_TOKEN)) referenced.add(m[1]!)
    for (const name of referenced) {
      if (!declared.has(name)) throw new Error(`dataset ${ds.id}/${q.id}: SQL uses $${name} but it is not declared in params`)
    }
    for (const name of declared) {
      if (!referenced.has(name)) throw new Error(`dataset ${ds.id}/${q.id}: parameter ${name} is declared but never used in SQL`)
    }
    const chartIds = new Set<string>()
    for (const [i, c] of (q.charts ?? []).entries()) {
      if (c.id !== undefined) {
        if (!/^[A-Za-z0-9_-]+$/.test(c.id)) throw new Error(`dataset ${ds.id}/${q.id}: chart id ${c.id} must match [A-Za-z0-9_-]+`)
        if (chartIds.has(c.id)) throw new Error(`dataset ${ds.id}/${q.id}: duplicate chart id ${c.id}`)
        chartIds.add(c.id)
      }
      const where = `dataset ${ds.id}/${q.id}: chart ${c.id ?? i}`
      if (!c.spec || typeof c.spec !== 'object') throw new Error(`${where} missing spec object`)
      const spec = c.spec as { mark?: unknown; encoding?: unknown; layer?: unknown }
      if (spec.layer !== undefined) {
        // Layered specs (e.g. a box plot built from rule/tick/bar layers) carry
        // mark+encoding per layer instead of at the top level.
        if (!Array.isArray(spec.layer) || spec.layer.length === 0) {
          throw new Error(`${where} spec layer must be a non-empty array`)
        }
        for (const [li, layer] of spec.layer.entries()) {
          const l = layer as { mark?: unknown; encoding?: unknown } | null
          if (!l || typeof l !== 'object' || !l.mark) throw new Error(`${where} layer ${li} missing mark`)
          if (!l.encoding || typeof l.encoding !== 'object') throw new Error(`${where} layer ${li} missing encoding`)
        }
      } else {
        if (!spec.mark) throw new Error(`${where} spec missing mark`)
        if (!spec.encoding || typeof spec.encoding !== 'object') throw new Error(`${where} spec missing encoding`)
      }
    }
  }
}

function validate(c: SiteConfig): void {
  const ids = new Set<string>()
  for (const ds of c.datasets) {
    if (!ds.id) throw new Error('dataset missing id')
    if (ids.has(ds.id)) throw new Error(`duplicate dataset id: ${ds.id}`)
    ids.add(ds.id)
    if (ds.lake) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ds.lake.alias)) {
        throw new Error(`dataset ${ds.id}: lake alias ${ds.lake.alias} must be a plain SQL identifier`)
      }
      if (!ds.lake.catalog) throw new Error(`dataset ${ds.id}: lake missing catalog URL`)
      if (ds.lake.summary !== undefined && (typeof ds.lake.summary !== 'string' || !ds.lake.summary)) {
        throw new Error(`dataset ${ds.id}: lake summary must be a non-empty URL string when present`)
      }
    }
    const names = new Set<string>()
    for (const t of ds.tables) {
      if (!t.name) throw new Error(`dataset ${ds.id}: table missing name`)
      if (names.has(t.name)) throw new Error(`dataset ${ds.id}: duplicate table name ${t.name}`)
      names.add(t.name)
      if (!ds.lake && !t.source) throw new Error(`dataset ${ds.id}/${t.name}: table missing source (and dataset has no lake)`)
    }
    validateQueries(ds)
  }
}

validate(config)

export function siteConfig(): SiteConfig {
  return config
}

export function getDataset(id: string): DatasetConfig | undefined {
  return config.datasets.find((d) => d.id === id)
}

export function getTable(datasetId: string, tableName: string): TableConfig | undefined {
  return getDataset(datasetId)?.tables.find((t) => t.name === tableName)
}

export function getQuery(datasetId: string, queryId: string): QueryConfig | undefined {
  return getDataset(datasetId)?.queries?.find((q) => q.id === queryId)
}

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

/** DuckDB FROM expression for a configured table. */
export function tableSource(dataset: DatasetConfig, t: TableConfig): string {
  if (dataset.lake) {
    return `${quoteIdent(dataset.lake.alias)}.${quoteIdent(t.name)}`
  }
  const reader = t.format === 'csv' ? 'read_csv_auto' : t.format === 'json' ? 'read_json_auto' : 'read_parquet'
  return `${reader}('${(t.source ?? '').replaceAll("'", "''")}')`
}

const prepared = new WeakMap<object, Map<string, Promise<void>>>()

/**
 * Start-up steps an engine needs before a dataset's tables are queryable.
 * Idempotent per engine+dataset; concurrent callers share the same in-flight
 * promise so a page that runs a query and loads schema in parallel only
 * attaches the lake once.
 */
export async function prepareDataset(
  engine: import('../engine/types').Engine,
  dataset: DatasetConfig,
): Promise<void> {
  let map = prepared.get(engine)
  if (!map) {
    map = new Map()
    prepared.set(engine, map)
  }
  let pending = map.get(dataset.id)
  if (!pending) {
    pending = (async () => {
      if (dataset.lake) {
        await engine.attachLake(dataset.lake.alias, dataset.lake.catalog)
      }
      for (const t of dataset.tables) {
        if (t.source) {
          await engine.registerTable({ name: t.name, source: t.source, format: t.format ?? 'parquet' })
        }
      }
    })()
    map.set(dataset.id, pending)
    pending.catch(() => {
      if (map!.get(dataset.id) === pending) map!.delete(dataset.id)
    })
  }
  await pending
}

const summaries = new WeakMap<object, Map<string, Promise<boolean>>>()

/**
 * Attach the optional summary `.duckdb` for a dataset under the `summary` alias.
 * Returns false (and caches the failure for this engine) when no summary is
 * configured or it cannot be fetched/attached, so callers fall back to live queries.
 */
export async function ensureSummary(
  engine: import('../engine/types').Engine,
  dataset: DatasetConfig,
): Promise<boolean> {
  const url = dataset.lake?.summary
  if (!url) return false
  let map = summaries.get(engine)
  if (!map) {
    map = new Map()
    summaries.set(engine, map)
  }
  let pending = map.get(dataset.id)
  if (!pending) {
    pending = engine
      .attachSummary(SUMMARY_ALIAS, url)
      .then(() => true)
      .catch((err) => {
        console.warn(
          `summary artifact unavailable for ${dataset.id}: ${err instanceof Error ? err.message : String(err)}`,
        )
        return false
      })
    map.set(dataset.id, pending)
  }
  return pending
}
