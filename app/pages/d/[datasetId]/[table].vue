<script setup lang="ts">
import { getDataset, getTable, prepareDataset, tableSource } from '~/lib/config/loader'
import {
  buildQueries,
  DEFAULT_PAGE_SIZE,
  FILTER_OPS,
  formatCell,
  PAGE_SIZES,
  parseTableState,
  quoteIdent,
  stateToQuery,
  type ColumnMeta,
  type Filter,
  type FilterOp,
  type TableState,
} from '~/lib/table'

const route = useRoute()
const router = useRouter()
const { engine } = useDuckDB()

const datasetId = String(route.params.datasetId)
const tableName = String(route.params.table)
const dataset = getDataset(datasetId)
const table = dataset ? getTable(datasetId, tableName) : undefined

const from = dataset && table ? tableSource(dataset, table) : ''
const state = computed<TableState>(() => parseTableState(route.query))
const jsonMode = computed(() => route.query._format === 'json')

const columns = ref<ColumnMeta[]>([])
const draft = ref<Filter[]>([])
const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const error = ref<string | null>(null)
const result = ref<{
  columns: ColumnMeta[]
  rows: Record<string, unknown>[]
  total: number
  countMs: number
  rowsMs: number
} | null>(null)

watch(
  () => state.value.filters,
  (filters) => {
    draft.value = filters.map((f) => ({ ...f }))
  },
  { immediate: true, deep: true },
)

let runId = 0
async function run() {
  const id = ++runId
  if (!dataset || !table) return
  status.value = 'loading'
  error.value = null
  try {
    const e = await engine()
    await prepareDataset(e, dataset)
    if (!columns.value.length) {
      const d = await e.query(`DESCRIBE SELECT * FROM ${from}`)
      columns.value = d.rows.map((r) => ({ name: String(r.column_name), type: String(r.column_type) }))
    }
    const { countSql, rowsSql } = buildQueries(from, columns.value, state.value)
    const t0 = performance.now()
    const count = await e.query(countSql)
    const countMs = performance.now() - t0
    const total = Number(count.rows[0]?.n ?? 0)
    const t1 = performance.now()
    const page = await e.query(rowsSql)
    const rowsMs = performance.now() - t1
    if (id !== runId) return
    result.value = { columns: page.columns, rows: page.rows, total, countMs, rowsMs }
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

function updateRoute(next: TableState) {
  void router.replace({ query: stateToQuery(next) })
}

const totalPages = computed(() =>
  result.value ? Math.max(1, Math.ceil(result.value.total / state.value.pageSize)) : 1,
)

function goPage(page: number) {
  const p = Math.min(Math.max(1, page), totalPages.value)
  updateRoute({ ...state.value, page: p })
}

function setPageSize(size: number) {
  updateRoute({ ...state.value, pageSize: size, page: 1 })
}

function toggleSort(column: string) {
  const order: 'asc' | 'desc' =
    state.value.sort === column && state.value.order === 'asc' ? 'desc' : 'asc'
  updateRoute({ ...state.value, sort: column, order, page: 1 })
}

function sortIndicator(column: string): string {
  if (state.value.sort !== column) return ''
  return state.value.order === 'desc' ? ' ↓' : ' ↑'
}

function commitDraft() {
  updateRoute({ ...state.value, page: 1, filters: draft.value.filter((f) => f.value !== '') })
}

function addFilter() {
  draft.value.push({ column: columns.value[0]?.name ?? '', op: 'eq', value: '' })
}

function removeFilter(index: number) {
  draft.value.splice(index, 1)
  commitDraft()
}

function setFilterOp(index: number, op: FilterOp) {
  const f = draft.value[index]
  if (!f) return
  f.op = op
  if (f.value !== '') commitDraft()
}

const jsonHref = computed(() => ({
  path: route.path,
  query: { ...stateToQuery(state.value), _format: 'json' },
}))
const htmlHref = computed(() => ({
  path: route.path,
  query: stateToQuery(state.value),
}))

const rangeStart = computed(() =>
  result.value && result.value.total > 0 ? (state.value.page - 1) * state.value.pageSize + 1 : 0,
)
const rangeEnd = computed(() =>
  result.value ? Math.min(state.value.page * state.value.pageSize, result.value.total) : 0,
)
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
      <h1 class="mt-1 text-2xl font-semibold">{{ table.title ?? table.name }}</h1>
      <p class="mt-1 text-sm text-slate-600">
        <code class="rounded bg-slate-100 px-1">{{ table.name }}</code>
        <span v-if="dataset.lake"> · catalog <span class="break-all">{{ dataset.lake.catalog }}</span></span>
        <span v-else-if="table.source"> · source <span class="break-all">{{ table.source }}</span></span>
      </p>

      <p v-if="error" class="mt-3 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">{{ error }}</p>

      <template v-if="jsonMode">
        <p class="mt-3 text-sm">
          JSON equivalent · <NuxtLink :to="htmlHref" class="text-blue-700 hover:underline">HTML view</NuxtLink>
        </p>
        <pre v-if="result" id="json-out" class="mt-2 overflow-auto rounded bg-slate-100 p-3 text-xs">{{
          JSON.stringify(
            {
              url: route.fullPath,
              total: result.total,
              page: state.page,
              pageSize: state.pageSize,
              sort: state.sort ?? columns[0]?.name,
              order: state.order,
              filters: state.filters,
              columns: result.columns,
              rows: result.rows,
            },
            null,
            2,
          )
        }}</pre>
        <p v-else class="mt-2 text-sm text-slate-600">Loading…</p>
      </template>

      <template v-else>
        <section class="mt-4">
          <form class="flex flex-wrap items-center gap-2 text-sm" @submit.prevent="commitDraft">
            <div v-for="(f, i) in draft" :key="i" class="flex items-center gap-1 rounded border border-slate-300 p-1">
              <select
                v-model="f.column"
                class="rounded border border-slate-200 bg-white px-1 py-0.5"
                aria-label="Filter column"
                @change="f.value !== '' && commitDraft()"
              >
                <option v-for="c in columns" :key="c.name" :value="c.name">{{ c.name }}</option>
              </select>
              <select
                :value="f.op"
                class="rounded border border-slate-200 bg-white px-1 py-0.5"
                aria-label="Filter operator"
                @change="setFilterOp(i, ($event.target as HTMLSelectElement).value as FilterOp)"
              >
                <option v-for="o in FILTER_OPS" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
              <input
                v-model="f.value"
                class="w-32 rounded border border-slate-200 px-1 py-0.5"
                placeholder="value"
                aria-label="Filter value"
                @change="commitDraft"
              />
              <button type="button" class="px-1 text-slate-500 hover:text-red-700" title="Remove filter" @click="removeFilter(i)">×</button>
            </div>
            <button type="button" class="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50" @click="addFilter">
              + filter
            </button>
            <button v-if="state.filters.length" type="button" class="rounded px-2 py-1 text-slate-600 hover:bg-slate-100" @click="draft = []; commitDraft()">
              clear
            </button>
          </form>
        </section>

        <section class="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
          <p id="summary">
            <template v-if="result">
              rows {{ rangeStart }}–{{ rangeEnd }} of <strong>{{ result.total.toLocaleString() }}</strong>
              · count {{ result.countMs.toFixed(0) }} ms · page {{ result.rowsMs.toFixed(0) }} ms
              <span v-if="status === 'loading'" class="ml-2 text-slate-500">updating…</span>
            </template>
            <template v-else>loading…</template>
          </p>
          <div class="flex items-center gap-2">
            <label class="flex items-center gap-1 text-slate-600">
              per page
              <select
                :value="state.pageSize"
                class="rounded border border-slate-300 bg-white px-1 py-0.5"
                @change="setPageSize(Number(($event.target as HTMLSelectElement).value))"
              >
                <option v-for="s in PAGE_SIZES" :key="s" :value="s">{{ s }}</option>
              </select>
            </label>
            <NuxtLink :to="jsonHref" class="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50">JSON</NuxtLink>
            <button class="rounded border border-slate-300 px-2 py-1 disabled:opacity-40" :disabled="state.page <= 1" @click="goPage(1)">«</button>
            <button class="rounded border border-slate-300 px-2 py-1 disabled:opacity-40" :disabled="state.page <= 1" @click="goPage(state.page - 1)">prev</button>
            <span class="tabular-nums text-slate-600">{{ state.page }} / {{ totalPages }}</span>
            <button class="rounded border border-slate-300 px-2 py-1 disabled:opacity-40" :disabled="state.page >= totalPages" @click="goPage(state.page + 1)">next</button>
            <button class="rounded border border-slate-300 px-2 py-1 disabled:opacity-40" :disabled="state.page >= totalPages" @click="goPage(totalPages)">»</button>
          </div>
        </section>

        <div v-if="result" class="mt-3 overflow-x-auto">
          <table class="w-full border-collapse text-xs">
            <thead class="bg-slate-100 text-left">
              <tr>
                <th
                  v-for="c in result.columns"
                  :key="c.name"
                  class="cursor-pointer whitespace-nowrap border border-slate-300 px-2 py-1 hover:bg-slate-200"
                  :title="c.type"
                  @click="toggleSort(c.name)"
                >
                  {{ c.name }}{{ sortIndicator(c.name) }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, ri) in result.rows" :key="ri" class="odd:bg-white even:bg-slate-50">
                <td
                  v-for="c in result.columns"
                  :key="c.name"
                  class="whitespace-nowrap border border-slate-200 px-2 py-1 tabular-nums"
                  :class="row[c.name] === null ? 'text-slate-400' : ''"
                >
                  {{ formatCell(row[c.name], c.type) }}
                </td>
              </tr>
              <tr v-if="!result.rows.length">
                <td :colspan="result.columns.length" class="border border-slate-200 px-2 py-3 text-center text-slate-500">
                  no rows match
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <p class="mt-2 text-xs text-slate-500">
          URL is the state: sort, filters, page and page size all live in the query string.
          Column types are in the header tooltip; sort by clicking a column name.
        </p>
      </template>
    </template>
  </main>
</template>
