<script setup lang="ts">
import { ensureSummary, getDataset, getTable, prepareDataset, tableSource } from '~/lib/config/loader'
import { summaryColumnStats } from '~/lib/summary'

const route = useRoute()
const { engine } = useDuckDB()

const datasetId = String(route.params.datasetId)
const tableName = String(route.params.table)
const dataset = getDataset(datasetId)
const table = dataset ? getTable(datasetId, tableName) : undefined

const from = dataset && table ? tableSource(dataset, table) : ''
const jsonMode = computed(() => route.query._format === 'json')
const tableHref = computed(() => `/d/${datasetId}/${tableName}`)

const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const error = ref<string | null>(null)
const rows = ref<Record<string, unknown>[]>([])
const elapsedMs = ref(0)
const source = ref<'summary' | 'live'>('live')

const SUMMARY_KEYS = [
  'column_name',
  'column_type',
  'min',
  'max',
  'approx_unique',
  'avg',
  'std',
  'q25',
  'q50',
  'q75',
  'count',
  'null_percentage',
] as const

const rowCount = computed(() => Number(rows.value[0]?.count ?? 0))

function fmtSummary(key: string, value: unknown): string {
  if (value === null || value === undefined) return '∅'
  if (key === 'null_percentage') {
    const n = Number(value)
    return Number.isFinite(n) ? `${n.toFixed(2)}%` : String(value)
  }
  if (key === 'approx_unique' || key === 'count') {
    const n = Number(value)
    return Number.isFinite(n) ? n.toLocaleString() : String(value)
  }
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

let runId = 0
async function run() {
  const id = ++runId
  if (!dataset || !table) return
  status.value = 'loading'
  error.value = null
  try {
    const e = await engine()
    await prepareDataset(e, dataset)
    const hasSummary = await ensureSummary(e, dataset)
    let loaded: Record<string, unknown>[] | null = null
    let ms = 0
    let fromSummary = false
    if (hasSummary) {
      try {
        const t0 = performance.now()
        const stats = await summaryColumnStats(e, table.name)
        ms = performance.now() - t0
        if (stats.length) {
          loaded = stats
          fromSummary = true
        }
      } catch {
        loaded = null
      }
    }
    if (!loaded) {
      const t0 = performance.now()
      const res = await e.query(`SUMMARIZE SELECT * FROM ${from}`)
      ms = performance.now() - t0
      loaded = res.rows
      fromSummary = false
    }
    if (id !== runId) return
    rows.value = loaded
    elapsedMs.value = ms
    source.value = fromSummary ? 'summary' : 'live'
    status.value = 'ready'
  } catch (err) {
    if (id !== runId) return
    error.value = err instanceof Error ? err.message : String(err)
    status.value = 'error'
  }
}

onMounted(() => {
  void run()
})
</script>

<template>
  <main class="mx-auto max-w-6xl px-4 py-8 font-sans text-slate-900">
    <p class="text-sm text-slate-500">
      <NuxtLink to="/" class="hover:underline">ducksette</NuxtLink>
      <span v-if="dataset"> / {{ dataset.title }}</span>
    </p>

    <template v-if="!dataset || !table">
      <h1 class="mt-2 text-2xl font-semibold">Table not found</h1>
      <p class="mt-2 text-sm text-slate-600">No configured table at {{ datasetId }}/{{ tableName }}.</p>
    </template>

    <template v-else>
      <h1 class="mt-1 text-2xl font-semibold">Profile: {{ table.title ?? table.name }}</h1>
      <p class="mt-1 text-sm text-slate-600">
        <code class="rounded bg-slate-100 px-1">{{ table.name }}</code>
        · <NuxtLink :to="tableHref" class="text-blue-700 hover:underline">Table view</NuxtLink>
        · <NuxtLink :to="{ path: route.path, query: { _format: 'json' } }" class="text-blue-700 hover:underline">JSON</NuxtLink>
      </p>

      <p v-if="error" class="mt-3 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">{{ error }}</p>
      <p v-else-if="status !== 'ready'" class="mt-3 text-sm text-slate-500">
        Loading profile… (from the summary artifact when available, otherwise running SUMMARIZE live)
      </p>

      <template v-if="status === 'ready'">
        <p v-if="jsonMode" class="mt-3 text-sm">
          JSON equivalent · <NuxtLink :to="{ path: route.path }" class="text-blue-700 hover:underline">HTML view</NuxtLink>
        </p>
        <pre
          v-if="jsonMode"
          id="json-out"
          class="mt-2 overflow-auto rounded bg-slate-100 p-3 text-xs"
        >{{
          JSON.stringify(
            {
              url: route.fullPath,
              table: `${datasetId}/${tableName}`,
              rowCount: rowCount,
              columnCount: rows.length,
              elapsedMs: Math.round(elapsedMs),
              source: source,
              columns: rows,
            },
            null,
            2,
          )
        }}</pre>

        <template v-else>
          <p id="summary" class="mt-3 text-sm text-slate-600">
            {{ rows.length }} columns · {{ rowCount.toLocaleString() }} rows ·
            {{ source === 'summary' ? 'summary artifact' : 'SUMMARIZE' }} {{ elapsedMs.toFixed(0) }} ms
          </p>

          <div class="mt-3 overflow-x-auto">
            <table class="w-full border-collapse text-xs">
              <thead>
                <tr class="border-b border-slate-300 text-left">
                  <th
                    v-for="key in SUMMARY_KEYS"
                    :key="key"
                    class="whitespace-nowrap px-2 py-1.5 font-semibold"
                  >
                    {{ key }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in rows"
                  :key="String(row.column_name)"
                  class="border-b border-slate-200 align-top"
                  :data-column="String(row.column_name)"
                >
                  <td
                    v-for="key in SUMMARY_KEYS"
                    :key="key"
                    class="whitespace-nowrap px-2 py-1.5 tabular-nums"
                    :class="{
                      'font-mono': key === 'column_name' || key === 'column_type',
                      'text-slate-400': row[key] === null || row[key] === undefined,
                    }"
                    :title="row[key] === null || row[key] === undefined ? 'NULL' : String(row[key])"
                  >
                    {{ fmtSummary(key, row[key]) }}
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
