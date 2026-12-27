<script setup lang="ts">
import { getDataset, prepareDataset, tableSource } from '~/lib/config/loader'
import type { ColumnInfo } from '~/lib/engine/types'
import { checkReadOnlySql, DEFAULT_SQL_LIMIT, SQL_HTML_MAX_ROWS } from '~/lib/sql'
import { displayType } from '~/lib/query'
import { formatCell } from '~/lib/table'

const route = useRoute()
const router = useRouter()
const { engine } = useDuckDB()

const datasetId = computed(() => String(route.params.datasetId))
const dataset = computed(() => getDataset(datasetId.value))
const jsonMode = computed(() => route.query._format === 'json')

function firstString(v: unknown): string | null {
  const s = Array.isArray(v) ? v[0] : v
  return typeof s === 'string' && s.trim() !== '' ? s : null
}

const sqlParam = computed(() => firstString(route.query.sql))

const defaultSql = computed(() => {
  const ds = dataset.value
  const t = ds?.tables[0]
  if (!ds || !t) return ''
  return `SELECT * FROM ${tableSource(ds, t)} LIMIT ${DEFAULT_SQL_LIMIT}`
})

const effectiveSql = computed(() => sqlParam.value ?? defaultSql.value)

const draft = ref('')
watch(
  effectiveSql,
  (sql) => {
    draft.value = sql
  },
  { immediate: true },
)

const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const error = ref<string | null>(null)
const result = ref<{
  sql: string
  columns: ColumnInfo[]
  rows: Record<string, unknown>[]
  elapsedMs: number
} | null>(null)

let runId = 0
async function run() {
  const id = ++runId
  const ds = dataset.value
  if (!ds) return
  const check = checkReadOnlySql(effectiveSql.value)
  if (!check.ok) {
    error.value = check.error
    result.value = null
    status.value = 'error'
    return
  }
  status.value = 'loading'
  error.value = null
  try {
    const e = await engine()
    await prepareDataset(e, ds)
    const t0 = performance.now()
    const res = await e.query(check.sql)
    const ms = performance.now() - t0
    if (id !== runId) return
    result.value = { sql: check.sql, columns: res.columns, rows: res.rows, elapsedMs: ms }
    status.value = 'ready'
  } catch (err) {
    if (id !== runId) return
    error.value = err instanceof Error ? err.message : String(err)
    result.value = null
    status.value = 'error'
  }
}

interface SchemaTable {
  name: string
  title?: string
  from: string
  columns: ColumnInfo[]
}
const schema = ref<SchemaTable[]>([])
let schemaFor: string | null = null

async function loadSchema() {
  const ds = dataset.value
  if (!ds || schemaFor === ds.id) return
  schemaFor = ds.id
  const want = ds.id
  schema.value = []
  try {
    const e = await engine()
    await prepareDataset(e, ds)
    const out: SchemaTable[] = []
    for (const t of ds.tables) {
      const from = tableSource(ds, t)
      try {
        const d = await e.query(`DESCRIBE SELECT * FROM ${from}`)
        out.push({
          name: t.name,
          title: t.title,
          from,
          columns: d.rows.map((r) => ({
            name: String(r.column_name),
            type: String(r.column_type),
            nullable: true,
          })),
        })
      } catch {
        out.push({ name: t.name, title: t.title, from, columns: [] })
      }
      if (schemaFor === want) schema.value = [...out]
    }
    if (schemaFor === want) schema.value = out
  } catch {
    // Schema sidebar is a convenience; the editor still works without it.
  }
}

watch(
  [datasetId, sqlParam],
  () => {
    void run()
    void loadSchema()
  },
  { immediate: true },
)

function submit() {
  const ds = dataset.value
  if (!ds) return
  const check = checkReadOnlySql(draft.value)
  const submitted = check.ok ? check.sql : draft.value.trim()
  // Keep the URL clean when the statement is the dataset's starter query.
  const nextSql = submitted === defaultSql.value.trim() ? null : submitted
  if (nextSql === sqlParam.value) {
    void run()
    return
  }
  const query: Record<string, string> = {}
  for (const [k, v] of Object.entries(route.query)) {
    const s = Array.isArray(v) ? v[0] : v
    if (typeof s === 'string') query[k] = s
  }
  if (nextSql === null) delete query.sql
  else query.sql = nextSql
  void router.replace({ path: route.path, query })
}

const textarea = ref<HTMLTextAreaElement | null>(null)
function insertText(text: string) {
  const el = textarea.value
  if (!el) {
    draft.value = draft.value ? `${draft.value} ${text}` : text
    return
  }
  const start = el.selectionStart ?? draft.value.length
  const end = el.selectionEnd ?? start
  draft.value = draft.value.slice(0, start) + text + draft.value.slice(end)
  const pos = start + text.length
  nextTick(() => {
    el.focus()
    el.setSelectionRange(pos, pos)
  })
}

const shownRows = computed(() => result.value?.rows.slice(0, SQL_HTML_MAX_ROWS) ?? [])

const jsonHref = computed(() => {
  const q: Record<string, string> = {}
  for (const [k, v] of Object.entries(route.query)) {
    const s = Array.isArray(v) ? v[0] : v
    if (typeof s === 'string') q[k] = s
  }
  q._format = 'json'
  return { path: route.path, query: q }
})
const htmlHref = computed(() => {
  const q: Record<string, string> = {}
  for (const [k, v] of Object.entries(route.query)) {
    const s = Array.isArray(v) ? v[0] : v
    if (typeof s === 'string' && k !== '_format') q[k] = s
  }
  return { path: route.path, query: q }
})
</script>

<template>
  <main class="mx-auto max-w-6xl px-4 py-8 font-sans text-slate-900">
    <p class="text-sm text-slate-500">
      <NuxtLink to="/" class="hover:underline">ducksette</NuxtLink>
      <span> / </span>
      <NuxtLink to="/sql" class="hover:underline">SQL editor</NuxtLink>
      <span v-if="dataset"> / {{ dataset.title }}</span>
    </p>

    <template v-if="!dataset">
      <h1 class="mt-2 text-2xl font-semibold">Dataset not found</h1>
      <p class="mt-2 text-sm text-slate-600">No configured dataset at {{ datasetId }}.</p>
    </template>

    <template v-else>
      <h1 class="mt-1 text-2xl font-semibold">SQL editor</h1>
      <p class="mt-1 text-sm text-slate-600">
        Dataset: <strong>{{ dataset.title }}</strong>
        <span v-if="dataset.lake"> · lake alias <code class="rounded bg-slate-100 px-1">{{ dataset.lake.alias }}</code></span>
        · read-only · <NuxtLink :to="jsonHref" class="text-blue-700 hover:underline">JSON</NuxtLink>
      </p>

      <template v-if="jsonMode">
        <p class="mt-3 text-sm">
          JSON equivalent · <NuxtLink :to="htmlHref" class="text-blue-700 hover:underline">HTML view</NuxtLink>
        </p>
        <p v-if="error" class="mt-3 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">{{ error }}</p>
        <p v-else-if="status !== 'ready' || !result" class="mt-3 text-sm text-slate-500">Running query…</p>
        <pre v-else id="json-out" class="mt-2 overflow-auto rounded bg-slate-100 p-3 text-xs">{{
          JSON.stringify(
            {
              url: route.fullPath,
              dataset: datasetId,
              sql: result.sql,
              rowCount: result.rows.length,
              elapsedMs: Math.round(result.elapsedMs),
              columns: result.columns,
              rows: result.rows,
            },
            null,
            2,
          )
        }}</pre>
      </template>

      <template v-else>
        <div class="mt-4 flex flex-col gap-4 lg:flex-row">
          <div class="min-w-0 flex-1">
            <form @submit.prevent="submit">
              <label for="sql-input" class="sr-only">SQL</label>
              <textarea
                id="sql-input"
                ref="textarea"
                v-model="draft"
                rows="8"
                spellcheck="false"
                autocomplete="off"
                autocapitalize="off"
                class="w-full rounded border border-slate-300 p-3 font-mono text-sm leading-relaxed focus:border-slate-500 focus:outline-none"
                @keydown.meta.enter.prevent="submit"
                @keydown.ctrl.enter.prevent="submit"
              />
              <div class="mt-2 flex flex-wrap items-center gap-2">
                <button
                  id="run"
                  type="submit"
                  class="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 disabled:opacity-50"
                  :disabled="status === 'loading'"
                >
                  {{ status === 'loading' ? 'Running…' : 'Run' }}
                </button>
                <span class="text-xs text-slate-500">⌘/Ctrl + Enter · statement is stored in the URL</span>
              </div>
            </form>

            <p v-if="error" id="sql-error" class="mt-3 whitespace-pre-wrap rounded border border-red-300 bg-red-50 p-3 font-mono text-sm text-red-800">{{ error }}</p>
            <p v-else-if="status !== 'ready' || !result" class="mt-3 text-sm text-slate-500">Running query…</p>

            <template v-if="result && status === 'ready'">
              <p id="summary" class="mt-3 text-sm text-slate-600">
                {{ result.rows.length.toLocaleString() }} rows · {{ result.elapsedMs.toFixed(0) }} ms
                <span v-if="result.rows.length > SQL_HTML_MAX_ROWS" class="text-slate-500">
                  · showing first {{ SQL_HTML_MAX_ROWS }} (JSON has all rows)
                </span>
              </p>
              <div class="mt-2 overflow-x-auto">
                <table class="w-full border-collapse text-xs">
                  <thead>
                    <tr class="border-b border-slate-300 text-left">
                      <th v-for="c in result.columns" :key="c.name" class="whitespace-nowrap px-2 py-1.5 font-semibold">
                        {{ c.name }}
                        <span class="font-normal text-slate-400">{{ displayType(c.type) }}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="(row, i) in shownRows" :key="i" class="border-b border-slate-200">
                      <td
                        v-for="c in result.columns"
                        :key="c.name"
                        class="whitespace-nowrap px-2 py-1.5 tabular-nums"
                        :class="{ 'text-slate-400': row[c.name] === null || row[c.name] === undefined }"
                      >
                        {{ formatCell(row[c.name], c.type) }}
                      </td>
                    </tr>
                    <tr v-if="!result.rows.length">
                      <td :colspan="result.columns.length" class="px-2 py-3 text-center text-slate-500">
                        query returned no rows
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </template>
          </div>

          <aside class="lg:w-72 lg:shrink-0" aria-label="Schema">
            <div class="rounded border border-slate-200 p-2 text-xs">
              <h2 class="mb-1 font-semibold text-slate-700">Schema</h2>
              <p class="mb-2 text-slate-500">Click a table or column to insert it into the editor.</p>
              <div v-for="t in schema" :key="t.name" class="mb-2" :data-schema-table="t.name">
                <button
                  type="button"
                  class="rounded px-1 text-left font-mono text-blue-700 hover:bg-slate-100"
                  :title="`Insert ${t.from}`"
                  @click="insertText(t.from)"
                >
                  {{ t.title ?? t.name }}
                </button>
                <ul class="mt-0.5 space-y-0.5">
                  <li v-for="c in t.columns" :key="c.name">
                    <button
                      type="button"
                      class="flex w-full items-baseline justify-between gap-2 rounded px-1 text-left hover:bg-slate-100"
                      :title="`Insert ${c.name}`"
                      @click="insertText(c.name)"
                    >
                      <span class="font-mono text-slate-800">{{ c.name }}</span>
                      <span class="shrink-0 text-slate-400">{{ displayType(c.type) }}</span>
                    </button>
                  </li>
                </ul>
              </div>
              <p v-if="!schema.length" class="text-slate-500">Loading schema…</p>
            </div>
            <p class="mt-2 px-1 text-xs text-slate-500">
              Results are fetched into the browser; add a <code>LIMIT</code> for large tables.
            </p>
          </aside>
        </div>
      </template>
    </template>
  </main>
</template>
