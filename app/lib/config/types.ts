export interface ChartConfig {
  /** Reserved for the visualization milestone; not rendered yet. */
  title?: string
  mark?: string
  spec?: Record<string, unknown>
}

/** A frozen DuckLake catalog that hosts this dataset's tables. */
export interface LakeConfig {
  /** SQL alias for the attached lake, e.g. `taxi` -> taxi.<table> */
  alias: string
  /** Public URL of the frozen `.ducklake` catalog file */
  catalog: string
}

export interface TableConfig {
  name: string
  title?: string
  /** Direct file URL. Required unless the dataset has a `lake`; ignored when it does. */
  source?: string
  /** File format for `source`; defaults to parquet. */
  format?: 'parquet' | 'csv' | 'json'
  facets?: string[]
  sortable?: string[]
  charts?: ChartConfig[]
}

export interface DatasetConfig {
  id: string
  title: string
  description?: string
  lake?: LakeConfig
  tables: TableConfig[]
}

export interface SiteConfig {
  siteTitle: string
  datasets: DatasetConfig[]
}
