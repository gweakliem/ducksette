import raw from '../../../config/datasets.json'
import type { DatasetConfig, SiteConfig, TableConfig } from './types'

const config = raw as SiteConfig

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
    }
    const names = new Set<string>()
    for (const t of ds.tables) {
      if (!t.name) throw new Error(`dataset ${ds.id}: table missing name`)
      if (names.has(t.name)) throw new Error(`dataset ${ds.id}: duplicate table name ${t.name}`)
      names.add(t.name)
      if (!ds.lake && !t.source) throw new Error(`dataset ${ds.id}/${t.name}: table missing source (and dataset has no lake)`)
    }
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

const prepared = new WeakMap<object, Set<string>>()

/** Start-up steps an engine needs before a dataset's tables are queryable. Idempotent per engine+dataset. */
export async function prepareDataset(
  engine: import('../engine/types').Engine,
  dataset: DatasetConfig,
): Promise<void> {
  let done = prepared.get(engine)
  if (!done) {
    done = new Set<string>()
    prepared.set(engine, done)
  }
  if (done.has(dataset.id)) return
  if (dataset.lake) {
    await engine.attachLake(dataset.lake.alias, dataset.lake.catalog)
  }
  for (const t of dataset.tables) {
    if (t.source) {
      await engine.registerTable({ name: t.name, source: t.source, format: t.format ?? 'parquet' })
    }
  }
  done.add(dataset.id)
}
