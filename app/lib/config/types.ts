/** A Vega-Lite chart attached to a canned query. */
export interface ChartConfig {
  id?: string
  title?: string
  description?: string
  /**
   * Vega-Lite spec (mark, encoding, transforms, ...). `data` is replaced at render
   * time with the query result rows; `width`/`height`/`title` get defaults when absent.
   */
  spec: Record<string, unknown>
}

export interface QueryParamConfig {
  /** Name used in SQL as `$name` and in the URL as `?name=value`; must be a plain identifier. */
  name: string
  label?: string
  description?: string
  placeholder?: string
  /** Used when the URL does not supply a value. */
  default?: string
}

/** A saved (canned) query, listed under a dataset and addressable at /q/<dataset>/<id>. */
export interface QueryConfig {
  id: string
  title: string
  description?: string
  /** DuckDB SQL. Reference tables as alias.table for lake datasets; `$name` params come from the URL. */
  sql: string
  params?: QueryParamConfig[]
  charts?: ChartConfig[]
}

/** A frozen DuckLake catalog that hosts this dataset's tables. */
export interface LakeConfig {
  /** SQL alias for the attached lake, e.g. `taxi` -> taxi.<table> */
  alias: string
  /** Public URL of the frozen `.ducklake` catalog file */
  catalog: string
  /** Optional public URL of the small summary `.duckdb` (instant counts, facets, stats, sample) */
  summary?: string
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
  /** Reserved: charts on table views are not rendered yet; attach charts to canned queries instead. */
  charts?: ChartConfig[]
}

export interface DatasetConfig {
  id: string
  title: string
  description?: string
  lake?: LakeConfig
  tables: TableConfig[]
  queries?: QueryConfig[]
}

export interface SiteConfig {
  siteTitle: string
  datasets: DatasetConfig[]
}
