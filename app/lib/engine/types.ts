export interface ColumnInfo {
  name: string
  type: string
  nullable: boolean
}

export interface QueryResult {
  columns: ColumnInfo[]
  rows: Record<string, unknown>[]
  elapsedMs: number
}

export interface TableInfo {
  schema: string
  name: string
  type: 'table' | 'view' | 'other'
}

export interface TableHandle {
  name: string
  source: string
  format: 'parquet' | 'csv' | 'json'
}

export interface Engine {
  readonly kind: 'duckdb-wasm' | 'duckdb-native'
  init(): Promise<void>
  /** Make a configured table queryable by name (register a file, create a view, ...). */
  registerTable(table: TableHandle): Promise<void>
  /** Attach a read-only frozen DuckLake catalog (`.ducklake`) under an SQL alias. */
  attachLake(alias: string, catalogUrl: string): Promise<void>
  /** Attach an optional summary DuckDB file (precomputed rollups/facets/sample) under an SQL alias. */
  attachSummary(alias: string, summaryUrl: string): Promise<void>
  query(sql: string): Promise<QueryResult>
  listTables(): Promise<TableInfo[]>
  describeTable(schema: string, table: string): Promise<ColumnInfo[]>
  close(): Promise<void>
}
