export interface ChartConfig {
  /** Reserved for the visualization milestone; not rendered yet. */
  title?: string
  mark?: string
  spec?: Record<string, unknown>
}

export interface TableConfig {
  name: string
  title?: string
  source: string
  format: 'parquet' | 'csv' | 'json'
  facets?: string[]
  sortable?: string[]
  charts?: ChartConfig[]
}

export interface DatasetConfig {
  id: string
  title: string
  description?: string
  tables: TableConfig[]
}

export interface SiteConfig {
  siteTitle: string
  datasets: DatasetConfig[]
}
