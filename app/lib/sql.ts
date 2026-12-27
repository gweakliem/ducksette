/** Row cap for the HTML rendering of an ad-hoc query; the JSON view is uncapped. */
export const SQL_HTML_MAX_ROWS = 500

/** Starter query shown when the URL has no `sql` parameter. */
export const DEFAULT_SQL_LIMIT = 20

const ALLOWED_START = [
  'SELECT',
  'WITH',
  'FROM',
  'TABLE',
  'VALUES',
  'DESCRIBE',
  'SUMMARIZE',
  'SHOW',
  'EXPLAIN',
  'PIVOT',
  'UNPIVOT',
]

const FORBIDDEN = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'REPLACE',
  'CREATE',
  'DROP',
  'ALTER',
  'TRUNCATE',
  'ATTACH',
  'DETACH',
  'COPY',
  'EXPORT',
  'IMPORT',
  'INSTALL',
  'LOAD',
  'CALL',
  'CHECKPOINT',
  'VACUUM',
  'GRANT',
  'REVOKE',
  'USE',
]

/**
 * Blank out comments, string literals and quoted identifiers (keeping length
 * and quote characters) so keyword/semicolon checks cannot be fooled by them.
 */
function maskSql(sql: string): string {
  const out = sql.split('')
  const n = sql.length
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < n; k++) {
      if (out[k] !== '\n') out[k] = ' '
    }
  }
  let i = 0
  while (i < n) {
    const c = sql[i]!
    const next = sql[i + 1]
    if (c === '-' && next === '-') {
      const start = i
      while (i < n && sql[i] !== '\n') i++
      blank(start, i)
      continue
    }
    if (c === '/' && next === '*') {
      const start = i
      i += 2
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i++
      i = Math.min(n, i + 2)
      blank(start, i)
      continue
    }
    if (c === "'" || c === '"') {
      const quote = c
      const start = i
      i++
      while (i < n) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      if (i - start > 2) blank(start + 1, i - 1)
      continue
    }
    if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))
      if (m) {
        const tag = m[0]
        const start = i
        const end = sql.indexOf(tag, i + tag.length)
        i = end === -1 ? n : end + tag.length
        blank(start + tag.length, end === -1 ? n : end)
        continue
      }
    }
    i++
  }
  return out.join('')
}

export type SqlCheck =
  | { ok: true; sql: string }
  | { ok: false; error: string }

/**
 * Read-only guard for the ad-hoc SQL editor: one statement, starting with a
 * read-only verb, with no write/DDL/attach/IO keywords anywhere. This is not a
 * sandbox — the browser engine only ever sees a read-only lake and virtual
 * files — but it stops accidental writes and full-file COPY/CREATE AS scans.
 */
export function checkReadOnlySql(input: string): SqlCheck {
  const masked = maskSql(input)
  if (!masked.trim()) return { ok: false, error: 'enter a SQL statement' }

  // Split on semicolons outside literals/comments; ignore empty trailing pieces.
  const statements: string[] = []
  let start = 0
  for (let i = 0; i <= masked.length; i++) {
    if (i === masked.length || masked[i] === ';') {
      if (masked.slice(start, i).trim() !== '') statements.push(input.slice(start, i).trim())
      start = i + 1
    }
  }
  if (!statements.length) return { ok: false, error: 'enter a SQL statement' }
  if (statements.length > 1) return { ok: false, error: 'only one SQL statement per query' }

  const sql = statements[0]!
  const maskedStmt = maskSql(sql).trim()

  let lead = maskedStmt
  while (lead.startsWith('(')) lead = lead.slice(1).trimStart()
  const first = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(lead)
  if (!first) return { ok: false, error: 'statement must start with a SQL keyword' }
  const verb = first[1]!.toUpperCase()
  if (!ALLOWED_START.includes(verb)) {
    return {
      ok: false,
      error: `read-only editor: statements must start with one of ${ALLOWED_START.join(', ')} (got ${verb})`,
    }
  }

  const bad = new RegExp(`\\b(${FORBIDDEN.join('|')})\\b`, 'i').exec(maskedStmt)
  if (bad) {
    return {
      ok: false,
      error: `read-only editor: ${bad[1]!.toUpperCase()} is not allowed`,
    }
  }

  return { ok: true, sql }
}
