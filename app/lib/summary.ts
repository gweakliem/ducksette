import type { Engine } from './engine/types'
import { quoteIdent, type ColumnMeta, type FacetValue } from './table'

export const SUMMARY_ALIAS = 'summary'
export const SUMMARY_SAMPLE_ROWS = 100

function sqlStr(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

export interface SummaryTableInfo {
  rowCount: number
  columnCount: number | null
}

export async function summaryRowCount(e: Engine, tableName: string): Promise<SummaryTableInfo | null> {
  const res = await e.query(
    `SELECT "row_count", "column_count" FROM ${SUMMARY_ALIAS}.tables WHERE "table_name" = ${sqlStr(tableName)}`,
  )
  const row = res.rows[0]
  if (!row) return null
  return {
    rowCount: Number(row.row_count),
    columnCount: row.column_count === null || row.column_count === undefined ? null : Number(row.column_count),
  }
}

/** The same columns SUMMARIZE returns, in table column order. */
export async function summaryColumnStats(
  e: Engine,
  tableName: string,
): Promise<Record<string, unknown>[]> {
  const res = await e.query(
    `SELECT "column_name", "column_type", "min", "max", "approx_unique", "avg", "std",
            "q25", "q50", "q75", "count", "null_percentage"
     FROM ${SUMMARY_ALIAS}.column_stats
     WHERE "table_name" = ${sqlStr(tableName)}
     ORDER BY "ordinal_position"`,
  )
  return res.rows
}

function coerceFacetValue(raw: unknown, columnType: string): unknown {
  if (typeof raw !== 'string') return raw
  const t = columnType.toUpperCase()
  if (t === 'BOOLEAN' || t === 'BOOL') return raw === 'true'
  if (/^(U?(TINY|SMALL|BIG)?INT|INTEGER|HUGEINT|DECIMAL|DOUBLE|FLOAT|REAL|NUMERIC)/.test(t)) {
    const n = Number(raw)
    return Number.isFinite(n) ? n : raw
  }
  return raw
}

/**
 * Precomputed unfiltered facet counts for the configured columns that the
 * summary builder included. Columns absent from the map were not summarized
 * (too many distinct values) and the caller should query them live.
 */
export async function summaryFacets(
  e: Engine,
  tableName: string,
  columns: string[],
  columnMeta: ColumnMeta[],
): Promise<Map<string, { values: FacetValue[]; truncated: boolean }>> {
  const out = new Map<string, { values: FacetValue[]; truncated: boolean }>()
  if (!columns.length) return out
  const types = new Map(columnMeta.map((c) => [c.name, c.type]))
  const inList = columns.map(sqlStr).join(', ')
  const res = await e.query(
    `SELECT "column_name", "value", "n", "truncated"
     FROM ${SUMMARY_ALIAS}.facets
     WHERE "table_name" = ${sqlStr(tableName)} AND "column_name" IN (${inList})
     ORDER BY "column_name", "rank"`,
  )
  for (const row of res.rows) {
    const column = String(row.column_name)
    let entry = out.get(column)
    if (!entry) {
      entry = { values: [], truncated: Boolean(row.truncated) }
      out.set(column, entry)
    }
    entry.values.push({
      value: coerceFacetValue(row.value, types.get(column) ?? ''),
      n: Number(row.n),
    })
  }
  return out
}

/** Rows from the precomputed sample table, ordered like the default table view. */
export async function summarySampleRows(
  e: Engine,
  tableName: string,
  sortColumn: string,
  limit: number,
): Promise<{ columns: ColumnMeta[]; rows: Record<string, unknown>[] }> {
  const res = await e.query(
    `SELECT * EXCLUDE ("__summary_order") FROM ${SUMMARY_ALIAS}.${quoteIdent(`sample_${tableName}`)}
     ORDER BY "__summary_order"
     LIMIT ${Math.max(1, Math.floor(limit))}`,
  )
  return { columns: res.columns, rows: res.rows }
}
