import raw from '../../../config/datasets.json'
import type { DatasetConfig, SiteConfig, TableConfig } from './types'

const config = raw as SiteConfig

function validate(c: SiteConfig): void {
  const ids = new Set<string>()
  for (const ds of c.datasets) {
    if (!ds.id) throw new Error('dataset missing id')
    if (ids.has(ds.id)) throw new Error(`duplicate dataset id: ${ds.id}`)
    ids.add(ds.id)
    const names = new Set<string>()
    for (const t of ds.tables) {
      if (!t.name) throw new Error(`dataset ${ds.id}: table missing name`)
      if (names.has(t.name)) throw new Error(`dataset ${ds.id}: duplicate table name ${t.name}`)
      names.add(t.name)
      if (!t.source) throw new Error(`dataset ${ds.id}/${t.name}: table missing source`)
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

/** Build the DuckDB FROM expression for a configured table (registered with the engine first). */
export function tableSource(t: TableConfig): string {
  const reader = t.format === 'parquet' ? 'read_parquet' : t.format === 'csv' ? 'read_csv_auto' : 'read_json_auto'
  return `${reader}('${t.name.replaceAll("'", "''")}')`
}
