export interface ColumnMeta {
  name: string
  type: string
}

export type FilterOp = 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains'

export const FILTER_OPS: { value: FilterOp; label: string }[] = [
  { value: 'eq', label: '=' },
  { value: 'ne', label: '≠' },
  { value: 'gt', label: '>' },
  { value: 'gte', label: '≥' },
  { value: 'lt', label: '<' },
  { value: 'lte', label: '≤' },
  { value: 'contains', label: 'contains' },
]

export interface Filter {
  column: string
  op: FilterOp
  value: string
}

export interface TableState {
  page: number
  pageSize: number
  sort: string | null
  order: 'asc' | 'desc'
  filters: Filter[]
}

export const DEFAULT_PAGE_SIZE = 25
export const PAGE_SIZES = [10, 25, 50, 100]

function firstString(v: unknown): string | null {
  if (typeof v === 'string') return v
  if (Array.isArray(v) && typeof v[0] === 'string') return v[0]
  return null
}

export function parseTableState(query: Record<string, unknown>): TableState {
  const filters: Filter[] = []
  for (const [key, raw] of Object.entries(query)) {
    if (!key.startsWith('f.')) continue
    const rest = key.slice(2)
    const sep = rest.lastIndexOf('__')
    const maybeOp = sep > 0 ? rest.slice(sep + 2) : ''
    const column = sep > 0 && FILTER_OPS.some((o) => o.value === maybeOp) ? rest.slice(0, sep) : rest
    const op: FilterOp = sep > 0 && FILTER_OPS.some((o) => o.value === maybeOp) ? (maybeOp as FilterOp) : 'eq'
    if (!column) continue
    for (const value of Array.isArray(raw) ? raw : [raw]) {
      if (typeof value === 'string' && value !== '') filters.push({ column, op, value })
    }
  }
  const pageRaw = Number(firstString(query.page) ?? '1')
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1
  const sizeRaw = Number(firstString(query.page_size) ?? String(DEFAULT_PAGE_SIZE))
  const pageSize = PAGE_SIZES.includes(sizeRaw) ? sizeRaw : DEFAULT_PAGE_SIZE
  const sort = firstString(query.sort) || null
  const order = firstString(query.order) === 'desc' ? 'desc' : 'asc'
  return { page, pageSize, sort, order, filters }
}

export function stateToQuery(state: TableState): Record<string, string> {
  const q: Record<string, string> = {}
  if (state.page > 1) q.page = String(state.page)
  if (state.pageSize !== DEFAULT_PAGE_SIZE) q.page_size = String(state.pageSize)
  if (state.sort) q.sort = state.sort
  if (state.order === 'desc') q.order = 'desc'
  for (const f of state.filters) {
    if (f.value === '') continue
    q[`f.${f.column}${f.op === 'eq' ? '' : `__${f.op}`}`] = f.value
  }
  return q
}

export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

function whereClause(columns: ColumnMeta[], filters: Filter[]): string {
  const byName = new Map(columns.map((c) => [c.name, c]))
  const clauses: string[] = []
  for (const f of filters) {
    if (f.value === '') continue
    const col = byName.get(f.column)
    if (!col) throw new Error(`unknown column "${f.column}" in filter`)
    const ident = quoteIdent(col.name)
    const lit = sqlLiteral(f.value)
    switch (f.op) {
      case 'eq':
        clauses.push(`${ident} = ${lit}`)
        break
      case 'ne':
        clauses.push(`${ident} <> ${lit}`)
        break
      case 'gt':
        clauses.push(`${ident} > ${lit}`)
        break
      case 'gte':
        clauses.push(`${ident} >= ${lit}`)
        break
      case 'lt':
        clauses.push(`${ident} < ${lit}`)
        break
      case 'lte':
        clauses.push(`${ident} <= ${lit}`)
        break
      case 'contains':
        clauses.push(`CAST(${ident} AS VARCHAR) ILIKE ${sqlLiteral(`%${f.value}%`)}`)
        break
    }
  }
  return clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''
}

export function buildQueries(
  from: string,
  columns: ColumnMeta[],
  state: TableState,
): { countSql: string; rowsSql: string } {
  if (!columns.length) throw new Error('table has no columns')
  const names = new Set(columns.map((c) => c.name))
  const sortCol = state.sort && names.has(state.sort) ? state.sort : columns[0]!.name
  const where = whereClause(columns, state.filters)
  const countSql = `SELECT count(*) AS n FROM ${from}${where}`
  const dir = state.order === 'desc' ? 'DESC' : 'ASC'
  const limit = state.pageSize
  const offset = (state.page - 1) * state.pageSize
  const rowsSql =
    `SELECT * FROM ${from}${where} ORDER BY ${quoteIdent(sortCol)} ${dir} NULLS LAST LIMIT ${limit} OFFSET ${offset}`
  return { countSql, rowsSql }
}

const TS_TYPES = ['TIMESTAMP', 'TIMESTAMP_S', 'TIMESTAMP_MS', 'TIMESTAMP_NS', 'TIMESTAMPTZ']

const isTimestampType = (type: string): boolean => {
  const t = type.toUpperCase()
  return TS_TYPES.some((x) => t.includes(x))
}

/** Render a cell value for the HTML table, given its DuckDB column type. */
export function formatCell(value: unknown, type: string): string {
  if (value === null || value === undefined) return '∅'
  if (typeof value === 'number' && isTimestampType(type) && value > 1e11) {
    return new Date(value).toISOString().replace('T', ' ').slice(0, 19)
  }
  if (typeof value === 'string' && isTimestampType(type)) return value
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

export interface FacetValue {
  value: unknown
  n: number
}

export interface FacetResult {
  column: string
  values: FacetValue[]
  ms: number
  /** true when the query hit the value cap and there are more distinct values */
  truncated: boolean
}

export const FACET_LIMIT = 50

/** Configured facet columns that actually exist on the table. */
export function facetColumns(configured: string[] | undefined, columns: ColumnMeta[]): string[] {
  if (!configured?.length) return []
  const names = new Set(columns.map((c) => c.name))
  return configured.filter((name) => names.has(name))
}

/**
 * Facet counts exclude filters on the facet's own column, so the list still shows
 * what you could switch to (same behaviour as Datasette). NULLs are omitted.
 */
function facetWhere(columns: ColumnMeta[], filters: Filter[], column: string): string {
  const others = whereClause(
    columns,
    filters.filter((f) => f.column !== column),
  )
  const notNull = `${quoteIdent(column)} IS NOT NULL`
  return others ? `${others} AND ${notNull}` : ` WHERE ${notNull}`
}

export function buildFacetSql(
  from: string,
  columns: ColumnMeta[],
  state: TableState,
  column: string,
  limit = FACET_LIMIT + 1,
): string {
  if (!columns.some((c) => c.name === column)) throw new Error(`unknown column "${column}" in facets`)
  const where = facetWhere(columns, state.filters, column)
  return (
    `SELECT ${quoteIdent(column)} AS value, count(*) AS n FROM ${from}${where} ` +
    `GROUP BY 1 ORDER BY 2 DESC, 1 ASC LIMIT ${limit}`
  )
}

/** Counts for selected facet values that did not make the top list. */
export function buildFacetSelectedSql(
  from: string,
  columns: ColumnMeta[],
  state: TableState,
  column: string,
  selected: string[],
): string {
  const where = facetWhere(columns, state.filters, column)
  const inList = selected.map(sqlLiteral).join(', ')
  return (
    `SELECT ${quoteIdent(column)} AS value, count(*) AS n FROM ${from}${where} ` +
    `AND ${quoteIdent(column)} IN (${inList}) GROUP BY 1 ORDER BY 2 DESC, 1 ASC`
  )
}
