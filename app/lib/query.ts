import type { QueryConfig } from './config/types'

/** `$name` placeholders in canned-query SQL. */
export const PARAM_TOKEN = /\$([A-Za-z_][A-Za-z0-9_]*)/g

/** Row cap for the HTML rendering of a canned query; the JSON view is uncapped. */
export const QUERY_HTML_MAX_ROWS = 500

export interface ResolvedParam {
  name: string
  label: string
  description?: string
  placeholder?: string
  defaultValue?: string
  /** Effective value (URL value, else default, else ''). */
  value: string
  /** True when the URL supplied a non-empty value. */
  fromUrl: boolean
}

function firstString(v: unknown): string | undefined {
  const raw = Array.isArray(v) ? v[0] : v
  if (raw === undefined || raw === null) return undefined
  return String(raw)
}

/** Resolve declared params against the URL query string. */
export function resolveParams(q: QueryConfig, urlQuery: Record<string, unknown>): ResolvedParam[] {
  return (q.params ?? []).map((p) => {
    const fromUrlValue = firstString(urlQuery[p.name])
    const fromUrl = fromUrlValue !== undefined && fromUrlValue !== ''
    const value = fromUrl ? fromUrlValue : (p.default ?? '')
    return {
      name: p.name,
      label: p.label ?? p.name,
      description: p.description,
      placeholder: p.placeholder,
      defaultValue: p.default,
      value,
      fromUrl,
    }
  })
}

/**
 * Turn a parameter value into a SQL literal. Numbers stay bare; everything else
 * is single-quoted with quotes doubled (DuckDB casts string literals to the
 * compared column's type). Empty means NULL, so optional filters can be
 * written as `($p IS NULL OR col >= $p)`.
 */
export function sqlLiteral(value: string): string {
  if (value === '') return 'NULL'
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)) return value
  return `'${value.replaceAll("'", "''")}'`
}

/** Substitute `$name` tokens with SQL literals; throws when a token has no value. */
export function substituteParams(sql: string, values: Record<string, string>): string {
  return sql.replace(PARAM_TOKEN, (_match, name: string) => {
    if (!(name in values)) throw new Error(`missing value for query parameter $${name}`)
    return sqlLiteral(values[name]!)
  })
}

/** Map Arrow type names to the DuckDB type names used elsewhere in the UI. */
export function displayType(arrowType: string): string {
  const t = arrowType.trim()
  const ints: Record<string, string> = {
    Int8: 'TINYINT',
    Int16: 'SMALLINT',
    Int32: 'INTEGER',
    Int64: 'BIGINT',
    UInt8: 'UTINYINT',
    UInt16: 'USMALLINT',
    UInt32: 'UINTEGER',
    UInt64: 'UBIGINT',
  }
  if (ints[t]) return ints[t]!
  if (t === 'Float64') return 'DOUBLE'
  if (t === 'Float32') return 'FLOAT'
  if (t === 'Utf8' || t === 'LargeUtf8') return 'VARCHAR'
  if (t === 'Bool') return 'BOOLEAN'
  if (t.startsWith('Timestamp')) return 'TIMESTAMP'
  if (t.startsWith('Date')) return 'DATE'
  if (t.startsWith('Decimal')) return 'DECIMAL'
  return t
}

/** Build the effective SQL for a canned query given the URL query string. */
export function renderQuerySql(q: QueryConfig, urlQuery: Record<string, unknown>): {
  sql: string
  params: ResolvedParam[]
  values: Record<string, string>
} {
  const params = resolveParams(q, urlQuery)
  const values: Record<string, string> = {}
  for (const p of params) values[p.name] = p.value
  return { sql: substituteParams(q.sql, values), params, values }
}
