import * as duckdb from '@duckdb/duckdb-wasm'
import ehWasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url'
import ehWorkerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url'
import mvpWasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url'
import mvpWorkerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url'
import type { ColumnInfo, Engine, QueryResult, TableHandle, TableInfo } from './types'

const BUNDLES: duckdb.DuckDBBundles = {
  eh: { mainModule: ehWasmUrl, mainWorker: ehWorkerUrl },
  mvp: { mainModule: mvpWasmUrl, mainWorker: mvpWorkerUrl },
}

export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

/**
 * DuckDB returns BIGINT/DECIMAL as BigInt and timestamps as numbers. JSON and
 * Vue templates cannot serialise BigInt, so turn it into a number when safe
 * and a string otherwise. Also flatten nested LIST/STRUCT values lightly.
 */
function normalizeValue(v: unknown): unknown {
  if (typeof v === 'bigint') {
    return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString()
  }
  if (Array.isArray(v)) return v.map(normalizeValue)
  if (ArrayBuffer.isView(v)) return Array.from(v as unknown as ArrayLike<number>, (x) => Number(x))
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    return normalizeRow(v as Record<string, unknown>)
  }
  return v
}

/**
 * Arrow decimals arrive as 128-bit little-endian word arrays (Uint32Array, or
 * an object with numeric keys after toJSON). Convert them using the scale from
 * the column's Arrow type; return a number when the precision fits safely in a
 * double and a string otherwise.
 */
function normalizeDecimal(v: unknown, precision: number, scale: number): unknown {
  if (v === null || v === undefined) return v
  const words: ArrayLike<number> =
    ArrayBuffer.isView(v) || Array.isArray(v)
      ? (v as ArrayLike<number>)
      : Array.from({ length: 4 }, (_, i) => Number((v as Record<string, number>)[i] ?? 0))
  let big = 0n
  for (let i = words.length - 1; i >= 0; i--) big = (big << 32n) + BigInt(words[i]! >>> 0)
  // two's complement 128-bit
  if (big >= 1n << 127n) big -= 1n << 128n
  const sign = big < 0n ? -1 : 1
  const abs = big < 0n ? -big : big
  if (precision <= 15) {
    const n = Number(abs) / 10 ** scale
    return sign * n
  }
  const digits = abs.toString().padStart(scale + 1, '0')
  const whole = digits.slice(0, digits.length - scale)
  const frac = scale > 0 ? `.${digits.slice(digits.length - scale)}` : ''
  return `${sign < 0 ? '-' : ''}${whole}${frac}`
}

function decimalSpecs(fields: readonly { name: string; type: unknown }[] | undefined) {
  const specs = new Map<string, { precision: number; scale: number }>()
  for (const f of fields ?? []) {
    const t = f.type as { precision?: number; scale?: number } | undefined
    if (t && typeof t.precision === 'number' && typeof t.scale === 'number') {
      specs.set(f.name, { precision: t.precision, scale: t.scale })
    }
  }
  return specs
}

function normalizeRow(
  row: Record<string, unknown>,
  decimals?: Map<string, { precision: number; scale: number }>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) {
    const spec = decimals?.get(k)
    out[k] = spec ? normalizeDecimal(v, spec.precision, spec.scale) : normalizeValue(v)
  }
  return out
}

export class WasmEngine implements Engine {
  readonly kind = 'duckdb-wasm' as const
  private db?: duckdb.AsyncDuckDB
  private conn?: duckdb.AsyncDuckDBConnection
  private bootTimings: Record<string, number> = {}

  get timings(): Record<string, number> {
    return this.bootTimings
  }

  async init(): Promise<void> {
    const t0 = performance.now()
    const bundle = await duckdb.selectBundle(BUNDLES)
    const worker = new Worker(bundle.mainWorker!)
    const logger = new duckdb.VoidLogger()
    this.db = new duckdb.AsyncDuckDB(logger, worker)
    await this.db.instantiate(bundle.mainModule, bundle.pthreadWorker ?? null)
    // Use the JS filesystem for remote reads (it issues byte-range GETs); the SQL
    // httpfs extension can fall back to downloading whole files (duckdb-wasm #2153).
    await this.db.open({
      filesystem: {
        forceFullHTTPReads: false,
        allowFullHTTPReads: true,
        reliableHeadRequests: false,
      },
    })
    this.bootTimings.instantiateMs = performance.now() - t0
    const t1 = performance.now()
    this.conn = await this.db.connect()
    this.bootTimings.connectMs = performance.now() - t1
  }

  async registerTable(table: TableHandle): Promise<void> {
    if (!this.db) throw new Error('engine not initialised')
    await this.db.registerFileURL(table.name, table.source, duckdb.DuckDBDataProtocol.HTTP, false)
  }

  async attachLake(alias: string, catalogUrl: string): Promise<void> {
    if (!this.conn) throw new Error('engine not initialised')
    const t0 = performance.now()
    // ducklake is not compiled into duckdb-wasm; it is fetched from extensions.duckdb.org
    // for the engine's exact version (v1.5.4 for this Wasm build) and cached by the browser.
    await this.conn.query('INSTALL ducklake')
    await this.conn.query('LOAD ducklake')
    this.bootTimings.ducklakeLoadMs = performance.now() - t0
    const t1 = performance.now()
    await this.conn.query(
      `ATTACH IF NOT EXISTS 'ducklake:${catalogUrl.replaceAll("'", "''")}' AS ${quoteIdent(alias)} (READ_ONLY)`,
    )
    this.bootTimings.attachLakeMs = performance.now() - t1
  }

  async attachSummary(alias: string, summaryUrl: string): Promise<void> {
    if (!this.db || !this.conn) throw new Error('engine not initialised')
    const t0 = performance.now()
    // The summary artifact is tiny (hundreds of KB), so fetch it once into the
    // Wasm virtual FS instead of issuing HTTP range reads for it.
    const res = await fetch(summaryUrl)
    if (!res.ok) throw new Error(`summary ${summaryUrl}: HTTP ${res.status}`)
    const data = new Uint8Array(await res.arrayBuffer())
    const file = `summary-${alias}.duckdb`
    await this.db.registerFileBuffer(file, data)
    await this.conn.query(`ATTACH IF NOT EXISTS '${file}' AS ${quoteIdent(alias)} (READ_ONLY)`)
    this.bootTimings.attachSummaryMs = performance.now() - t0
  }

  async query(sql: string): Promise<QueryResult> {
    if (!this.conn) throw new Error('engine not initialised')
    const t0 = performance.now()
    const table = await this.conn.query(sql)
    const columns: ColumnInfo[] = table.schema.fields.map((f) => ({
      name: f.name,
      type: String(f.type),
      nullable: f.nullable,
    }))
    const decimals = decimalSpecs(table.schema.fields)
    const rows = table
      .toArray()
      .map((r) => normalizeRow((r as unknown as { toJSON(): Record<string, unknown> }).toJSON(), decimals))
    return { columns, rows, elapsedMs: performance.now() - t0 }
  }

  async listTables(): Promise<TableInfo[]> {
    const res = await this.query(
      `SELECT table_schema AS schema, table_name AS name, table_type AS type
       FROM information_schema.tables ORDER BY 1, 2`,
    )
    return res.rows.map((r) => ({
      schema: String(r.schema),
      name: String(r.name),
      type: String(r.type).toUpperCase().includes('VIEW') ? 'view' : 'table',
    }))
  }

  async describeTable(schema: string, table: string): Promise<ColumnInfo[]> {
    const res = await this.query(
      `SELECT column_name AS name, data_type AS type, is_nullable AS nullable
       FROM information_schema.columns
       WHERE table_schema = '${schema.replaceAll("'", "''")}'
         AND table_name = '${table.replaceAll("'", "''")}'
       ORDER BY ordinal_position`,
    )
    return res.rows.map((r) => ({
      name: String(r.name),
      type: String(r.type),
      nullable: String(r.nullable).toUpperCase() === 'YES',
    }))
  }

  async close(): Promise<void> {
    await this.conn?.close()
    await this.db?.terminate()
  }
}
