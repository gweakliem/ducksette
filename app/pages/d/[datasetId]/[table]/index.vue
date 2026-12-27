<script setup lang="ts">
import { ensureSummary, getDataset, getTable, prepareDataset, tableSource } from '~/lib/config/loader'
import type { Engine } from '~/lib/engine/types'
import {
  SUMMARY_SAMPLE_ROWS,
  summaryFacets,
  summaryRowCount,
  summarySampleRows,
} from '~/lib/summary'
import {
  buildFacetSelectedSql,
  buildFacetSql,
  buildQueries,
  DEFAULT_PAGE_SIZE,
  FACET_LIMIT,
  facetColumns,
  FILTER_OPS,
  formatCell,
  PAGE_SIZES,
  parseTableState,
  quoteIdent,
  stateToQuery,
  type ColumnMeta,
  type FacetResult,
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
type Source = 'summary' | 'live'
const result = ref<{
  columns: ColumnMeta[]
  rows: Record<string, unknown>[]
  total: number
  countMs: number
  rowsMs: number
  countSource: Source
  rowsSource: Source
} | null>(null)
const facets = ref<FacetResult[]>([])
const facetsSource = ref<Source | null>(null)
const facetError = ref<string | null>(null)
const expandedFacets = ref<Record<string, boolean>>({})

let columnsPromise: Promise<ColumnMeta[]> | null = null
async function ensureColumns(e: Engine): Promise<ColumnMeta[]> {
  if (columns.value.length) return columns.value
  if (!columnsPromise) {
    columnsPromise = e
      .query(`DESCRIBE SELECT * FROM ${from}`)
      .then((d) => {
        columns.value = d.rows.map((r) => ({ name: String(r.column_name), type: String(r.column_type) }))
        return columns.value
      })
      .catch((err) => {
        columnsPromise = null
        throw err
      })
  }
  return columnsPromise
}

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
    const cols = await ensureColumns(e)
    const hasSummary = await ensureSummary(e, dataset)
    const st = state.value
    const noFilters = st.filters.length === 0
    const firstCol = cols[0]?.name ?? ''
    const defaultSort = !st.sort || st.sort === firstCol

    let total: number | null = null
    let countMs = 0
    let countSource: Source = 'live'
    if (hasSummary && noFilters) {
      try {
        const t0 = performance.now()
        const info = await summaryRowCount(e, table.name)
        if (info) {
          total = info.rowCount
          countMs = performance.now() - t0
          countSource = 'summary'
        }
      } catch {
        // summary unreadable -> live count below
      }
    }
    if (total === null) {
      const { countSql } = buildQueries(from, cols, st)
      const t0 = performance.now()
      const count = await e.query(countSql)
      countMs = performance.now() - t0
      total = Number(count.rows[0]?.n ?? 0)
    }

    let page: { columns: ColumnMeta[]; rows: Record<string, unknown>[] } | null = null
    let rowsMs = 0
    let rowsSource: Source = 'live'
    const landing =
      hasSummary &&
      noFilters &&
      st.page === 1 &&
      st.pageSize <= SUMMARY_SAMPLE_ROWS &&
      defaultSort &&
      st.order === 'asc'
    if (landing) {
      try {
        const t1 = performance.now()
        const sample = await summarySampleRows(e, table.name, firstCol, st.pageSize)
        rowsMs = performance.now() - t1
        page = sample
        rowsSource = 'summary'
      } catch {
        page = null
      }
    }
    if (!page) {
      const { rowsSql } = buildQueries(from, cols, st)
      const t1 = performance.now()
      const res = await e.query(rowsSql)
      rowsMs = performance.now() - t1
      page = res
      rowsSource = 'live'
    }
    if (id !== runId) return
    result.value = {
      columns: page.columns,
      rows: page.rows,
      total,
      countMs,
      rowsMs,
      countSource,
      rowsSource,
    }
    status.value = 'ready'
  } catch (err) {
    if (id !== runId) return
    error.value = err instanceof Error ? err.message : String(err)
    status.value = 'error'
  }
}

async function queryLiveFacet(e: Engine, cols: ColumnMeta[], column: string): Promise<FacetResult> {
  const t0 = performance.now()
  const res = await e.query(buildFacetSql(from, cols, state.value, column))
  const ms = performance.now() - t0
  let values = res.rows.map((r) => ({ value: r.value, n: Number(r.n) }))
  const truncated = values.length > FACET_LIMIT
  if (truncated) values = values.slice(0, FACET_LIMIT)
  const selected = state.value.filters
    .filter((f) => f.column === column && f.op === 'eq')
    .map((f) => f.value)
  const missing = selected.filter((v) => !values.some((x) => String(x.value) === v))
  if (missing.length) {
    const sres = await e.query(buildFacetSelectedSql(from, cols, state.value, column, missing))
    values = [...sres.rows.map((r) => ({ value: r.value, n: Number(r.n) })), ...values]
  }
  return { column, values, ms, truncated }
}

let facetRunId = 0
async function runFacets() {
  const id = ++facetRunId
  facetError.value = null
  if (!dataset || !table || !table.facets?.length) {
    facets.value = []
    facetsSource.value = null
    return
  }
  try {
    const e = await engine()
    await prepareDataset(e, dataset)
    const cols = await ensureColumns(e)
    const configured = facetColumns(table.facets, cols)
    if (!configured.length) {
      facets.value = []
      facetsSource.value = null
      return
    }
    const hasSummary = await ensureSummary(e, dataset)
    if (hasSummary && state.value.filters.length === 0) {
      try {
        const t0 = performance.now()
        const stored = await summaryFacets(e, table.name, configured, cols)
        const ms = performance.now() - t0
        const out: FacetResult[] = []
        let allFromSummary = true
        for (const column of configured) {
          const s = stored.get(column)
          if (s) {
            out.push({ column, values: s.values, ms, truncated: s.truncated })
          } else {
            allFromSummary = false
            out.push(await queryLiveFacet(e, cols, column))
          }
          if (id !== facetRunId) return
        }
        if (id !== facetRunId) return
        facets.value = out
        facetsSource.value = allFromSummary ? 'summary' : 'live'
        return
      } catch {
        // summary unreadable -> live facet queries below
      }
    }
    const out: FacetResult[] = []
    for (const column of configured) {
      out.push(await queryLiveFacet(e, cols, column))
      if (id !== facetRunId) return
      facets.value = [...out]
    }
    if (id === facetRunId) {
      facets.value = out
      facetsSource.value = 'live'
    }
  } catch (err) {
    if (id !== facetRunId) return
    facetError.value = err instanceof Error ? err.message : String(err)
  }
}

const facetKey = computed(() => JSON.stringify(state.value.filters))

watch(
  () => route.query,
  () => {
    void run()
  },
  { immediate: true },
)

watch(
  facetKey,
  () => {
    void runFacets()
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

function isFacetSelected(column: string, value: unknown): boolean {
  return state.value.filters.some((f) => f.column === column && f.op === 'eq' && f.value === String(value))
}

function toggleFacet(column: string, value: unknown) {
  const v = String(value)
  const withoutEq = state.value.filters.filter((f) => !(f.column === column && f.op === 'eq'))
  const selected = isFacetSelected(column, value)
  const filters = selected ? withoutEq : [...withoutEq, { column, op: 'eq' as const, value: v }]
  updateRoute({ ...state.value, page: 1, filters })
}

function facetType(column: string): string {
  return columns.value.find((c) => c.name === column)?.type ?? ''
}

function facetLabel(column: string, value: unknown): string {
  return formatCell(value, facetType(column))
}

function visibleFacetValues(f: FacetResult) {
  return expandedFacets.value[f.column] ? f.values : f.values.slice(0, 10)
}

function toggleFacetExpanded(column: string) {
  expandedFacets.value[column] = !expandedFacets.value[column]
}

const facetMs = computed(() =>
  facetsSource.value === 'summary'
    ? facets.value.reduce((max, f) => Math.max(max, f.ms), 0)
    : facets.value.reduce((sum, f) => sum + f.ms, 0),
)

const expectedFacetCount = computed(() =>
  table ? facetColumns(table.facets, columns.value).length : 0,
)
const facetsComplete = computed(() => facets.value.length >= expectedFacetCount.value)

const facetsJson = computed(() =>
  Object.fromEntries(facets.value.map((f) => [f.column, f.values.map((v) => ({ value: v.value, n: v.n }))])),
)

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
        · <NuxtLink :to="`${route.path.replace(/\/$/, '')}/profile`" class="text-blue-700 hover:underline">Profile</NuxtLink>
        · <NuxtLink :to="`/sql/${datasetId}`" class="text-blue-700 hover:underline">SQL editor</NuxtLink>
      </p>

      <p v-if="error" class="mt-3 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">{{ error }}</p>

      <template v-if="jsonMode">
        <p class="mt-3 text-sm">
          JSON equivalent · <NuxtLink :to="htmlHref" class="text-blue-700 hover:underline">HTML view</NuxtLink>
        </p>
        <pre v-if="result && facetsComplete" id="json-out" class="mt-2 overflow-auto rounded bg-slate-100 p-3 text-xs">{{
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
              facets: facetsJson,
              sources: {
                count: result.countSource,
                rows: result.rowsSource,
                facets: facetsSource,
              },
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
              <span> · count {{ result.countMs.toFixed(0) }} ms<template v-if="result.countSource === 'summary'"> (summary)</template></span>
              <span> · page {{ result.rowsMs.toFixed(0) }} ms<template v-if="result.rowsSource === 'summary'"> (summary)</template></span>
              <span v-if="facets.length"> · facets {{ facetMs.toFixed(0) }} ms<template v-if="facetsSource === 'summary'"> (summary)</template></span>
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

        <div class="mt-3 flex flex-col-reverse gap-4 lg:flex-row">
          <div v-if="result" class="min-w-0 flex-1 overflow-x-auto">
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

          <aside v-if="facets.length || facetError" class="lg:w-64 lg:shrink-0">
            <p v-if="facetError" class="mb-2 rounded border border-red-300 bg-red-50 p-2 text-xs text-red-800">{{ facetError }}</p>
            <div
              v-for="f in facets"
              :key="f.column"
              class="mb-3 rounded border border-slate-200 p-2 text-xs"
              :data-facet="f.column"
            >
              <h3 class="mb-1 font-semibold">
                {{ f.column }}
                <span class="font-normal text-slate-400">{{ f.ms.toFixed(0) }} ms</span>
              </h3>
              <ul class="space-y-0.5">
                <li v-for="v in visibleFacetValues(f)" :key="String(v.value)">
                  <button
                    type="button"
                    class="flex w-full items-center justify-between gap-2 rounded px-1 text-left hover:bg-slate-100"
                    :class="isFacetSelected(f.column, v.value) ? 'bg-slate-200 font-semibold' : ''"
                    :title="isFacetSelected(f.column, v.value) ? 'Remove filter' : 'Filter by this value'"
                    @click="toggleFacet(f.column, v.value)"
                  >
                    <span class="truncate">
                      <span v-if="isFacetSelected(f.column, v.value)">✓ </span>{{ facetLabel(f.column, v.value) }}
                    </span>
                    <span class="shrink-0 tabular-nums text-slate-500">{{ v.n.toLocaleString() }}</span>
                  </button>
                </li>
              </ul>
              <button
                v-if="f.values.length > 10"
                type="button"
                class="mt-1 px-1 text-blue-700 hover:underline"
                @click="toggleFacetExpanded(f.column)"
              >
                {{ expandedFacets[f.column] ? 'show top 10' : `show ${f.values.length - 10} more` }}
              </button>
              <p v-if="f.truncated" class="mt-1 px-1 text-slate-400">top {{ FACET_LIMIT }} values</p>
            </div>
          </aside>
        </div>

        <p class="mt-2 text-xs text-slate-500">
          URL is the state: sort, filters, page and page size all live in the query string.
          Column types are in the header tooltip; sort by clicking a column name.
        </p>
      </template>
    </template>
  </main>
</template>
