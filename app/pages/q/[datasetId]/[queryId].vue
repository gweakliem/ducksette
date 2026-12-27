<script setup lang="ts">
import { getDataset, getQuery, prepareDataset } from '~/lib/config/loader'
import { chartsJson } from '~/lib/charts'
import type { ColumnInfo } from '~/lib/engine/types'
import { displayType, QUERY_HTML_MAX_ROWS, renderQuerySql } from '~/lib/query'
import { formatCell } from '~/lib/table'

const route = useRoute()
const router = useRouter()
const { engine } = useDuckDB()

const datasetId = String(route.params.datasetId)
const queryId = String(route.params.queryId)
const dataset = getDataset(datasetId)
const query = getQuery(datasetId, queryId)

const jsonMode = computed(() => route.query._format === 'json')

const rendered = computed(() =>
  query ? renderQuerySql(query, route.query as Record<string, unknown>) : null,
)

const draft = ref<Record<string, string>>({})
watch(
  rendered,
  (r) => {
    if (!r) return
    const next: Record<string, string> = {}
    for (const p of r.params) next[p.name] = p.value
    draft.value = next
  },
  { immediate: true },
)

const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const error = ref<string | null>(null)
const result = ref<{
  columns: ColumnInfo[]
  rows: Record<string, unknown>[]
  elapsedMs: number
  sql: string
  values: Record<string, string>
} | null>(null)

let runId = 0
async function run() {
  const id = ++runId
  if (!dataset || !query || !rendered.value) return
  status.value = 'loading'
  error.value = null
  try {
    const e = await engine()
    await prepareDataset(e, dataset)
    const { sql, values } = rendered.value
    const t0 = performance.now()
    const res = await e.query(sql)
    const ms = performance.now() - t0
    if (id !== runId) return
    result.value = { columns: res.columns, rows: res.rows, elapsedMs: ms, sql, values }
    status.value = 'ready'
  } catch (err) {
    if (id !== runId) return
    error.value = err instanceof Error ? err.message : String(err)
    status.value = 'error'
  }
}

watch(
  () => route.query,
  () => {
    void run()
  },
  { immediate: true },
)

function submitParams() {
  if (!query) return
  const next: Record<string, string> = {}
  for (const [k, v] of Object.entries(route.query)) {
    const s = Array.isArray(v) ? v[0] : v
    if (s !== undefined && s !== null) next[k] = String(s)
  }
  for (const p of rendered.value?.params ?? []) {
    const value = (draft.value[p.name] ?? '').trim()
    if (value === '' || value === (p.defaultValue ?? '')) delete next[p.name]
    else next[p.name] = value
  }
  void router.replace({ path: route.path, query: next })
}

const shownRows = computed(() => result.value?.rows.slice(0, QUERY_HTML_MAX_ROWS) ?? [])
const htmlHref = computed(() => {
  const q: Record<string, string> = {}
  for (const [k, v] of Object.entries(route.query)) {
    const s = Array.isArray(v) ? v[0] : v
    if (k !== '_format' && s !== undefined && s !== null) q[k] = String(s)
  }
  return { path: route.path, query: q }
})
const jsonHref = computed(() => ({
  path: route.path,
  query: { ...htmlHref.value.query, _format: 'json' },
}))
</script>

<template>
  <main class="mx-auto max-w-6xl px-4 py-8 font-sans text-slate-900">
    <p class="text-sm text-slate-500">
      <NuxtLink to="/" class="hover:underline">ducksette</NuxtLink>
      <span v-if="dataset"> / {{ dataset.title }}</span>
      <span v-if="query"> / queries</span>
    </p>

    <template v-if="!dataset || !query">
      <h1 class="mt-2 text-2xl font-semibold">Query not found</h1>
      <p class="mt-2 text-sm text-slate-600">No configured query at {{ datasetId }}/{{ queryId }}.</p>
    </template>

    <template v-else>
      <h1 class="mt-1 text-2xl font-semibold">{{ query.title }}</h1>
      <p v-if="query.description" class="mt-1 text-sm text-slate-600">{{ query.description }}</p>
      <p class="mt-1 text-xs text-slate-500">
        <code class="rounded bg-slate-100 px-1">{{ query.id }}</code>
        <span> · </span>
        <NuxtLink :to="jsonHref" class="text-blue-700 hover:underline">JSON</NuxtLink>
      </p>

      <template v-if="jsonMode">
        <p class="mt-3 text-sm">
          JSON equivalent · <NuxtLink :to="htmlHref" class="text-blue-700 hover:underline">HTML view</NuxtLink>
        </p>
        <p v-if="error" class="mt-3 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">{{ error }}</p>
        <p v-else-if="status !== 'ready'" class="mt-3 text-sm text-slate-500">Running query…</p>
        <pre v-else-if="result" id="json-out" class="mt-2 overflow-auto rounded bg-slate-100 p-3 text-xs">{{
          JSON.stringify(
            {
              url: route.fullPath,
              dataset: datasetId,
              query: queryId,
              title: query.title,
              sql: result.sql,
              params: result.values,
              columns: result.columns,
              charts: chartsJson(query.charts),
              rowCount: result.rows.length,
              elapsedMs: Math.round(result.elapsedMs),
              rows: result.rows,
            },
            null,
            2,
          )
        }}</pre>
      </template>

      <template v-else>
        <form
          v-if="rendered && rendered.params.length"
          class="mt-3 flex flex-wrap items-end gap-3 rounded border border-slate-200 p-3"
          @submit.prevent="submitParams"
        >
          <label v-for="p in rendered.params" :key="p.name" class="flex flex-col gap-1 text-xs">
            <span class="font-medium text-slate-700">{{ p.label }}</span>
            <input
              v-model="draft[p.name]"
              :name="p.name"
              :placeholder="p.placeholder ?? p.defaultValue ?? ''"
              class="w-44 rounded border border-slate-300 px-2 py-1 text-sm"
            />
            <span v-if="p.description" class="text-slate-500">{{ p.description }}</span>
          </label>
          <button type="submit" class="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700">
            Run
          </button>
        </form>

        <details class="mt-3 text-xs text-slate-600">
          <summary class="cursor-pointer">SQL</summary>
          <pre class="mt-1 overflow-auto rounded bg-slate-100 p-2">{{ rendered?.sql }}</pre>
        </details>

        <p v-if="error" class="mt-3 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">{{ error }}</p>
        <p v-else-if="status !== 'ready'" class="mt-3 text-sm text-slate-500">Running query…</p>

        <template v-if="result && status === 'ready'">
          <p id="summary" class="mt-3 text-sm text-slate-600">
            {{ result.rows.length.toLocaleString() }} rows · {{ result.elapsedMs.toFixed(0) }} ms
            <span v-if="result.rows.length > QUERY_HTML_MAX_ROWS" class="text-slate-500">
              · showing first {{ QUERY_HTML_MAX_ROWS }} (JSON has all rows)
            </span>
          </p>
          <div v-if="query.charts?.length" id="charts" class="mt-4 grid gap-4 lg:grid-cols-2">
            <div
              v-for="(c, i) in query.charts"
              :key="c.id ?? i"
              :class="{ 'lg:col-span-2': query.charts.length === 1 }"
            >
              <ChartView :chart="c" :rows="result.rows" :index="i" />
            </div>
          </div>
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
              </tbody>
            </table>
          </div>
        </template>
      </template>
    </template>
  </main>
</template>
