<script setup lang="ts">
import { prepareDataset, siteConfig, tableSource } from '~/lib/config/loader'

interface TimingRow { label: string; ms: number }

const { engine } = useDuckDB()
const cfg = siteConfig()
const dataset = cfg.datasets[0]!
const table = dataset.tables[0]!

const state = ref<'booting' | 'ready' | 'error'>('booting')
const error = ref<string | null>(null)
const timings = ref<TimingRow[]>([])
const sample = ref<Record<string, unknown>[]>([])
const rowCount = ref<number | null>(null)
const sourceLabel = ref('')

async function run() {
  state.value = 'booting'
  error.value = null
  try {
    sourceLabel.value = dataset.lake ? `lake ${dataset.lake.catalog}` : (table.source ?? '')

    const e = await engine()
    const bootMs = Object.values(e.timings).reduce((a, b) => a + b, 0)
    timings.value.push({ label: 'engine ready (fetch wasm, instantiate, connect)', ms: bootMs })

    const tPrep = performance.now()
    await prepareDataset(e, dataset)
    if (dataset.lake) {
      timings.value.push({
        label: `lake attached (ducklake extension load ${e.timings.ducklakeLoadMs?.toFixed(0) ?? '?'} ms)`,
        ms: performance.now() - tPrep,
      })
    } else {
      timings.value.push({ label: 'table registered', ms: performance.now() - tPrep })
    }

    const from = tableSource(dataset, table)

    const tCount = performance.now()
    const count = await e.query(`SELECT count(*) AS n FROM ${from}`)
    rowCount.value = Number(count.rows[0]?.n ?? 0)
    timings.value.push({ label: 'count(*) over full table', ms: performance.now() - tCount })

    const tPage = performance.now()
    const page = await e.query(`SELECT * FROM ${from} LIMIT 20`)
    timings.value.push({ label: 'first 20 rows', ms: performance.now() - tPage })
    sample.value = page.rows

    const tFilter = performance.now()
    const filtered = await e.query(
      `SELECT count(*) AS n FROM ${from} WHERE payment_type = 1 AND passenger_count = 1`,
    )
    timings.value.push({
      label: `filtered count (payment_type=1, passenger_count=1) -> ${filtered.rows[0]?.n}`,
      ms: performance.now() - tFilter,
    })

    state.value = 'ready'
  } catch (err) {
    error.value = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
    state.value = 'error'
  }
}

onMounted(() => {
  void run()
})
</script>

<template>
  <main class="mx-auto max-w-4xl px-4 py-10 font-sans text-slate-900">
    <h1 class="text-2xl font-semibold">ducksette — milestone 2 frozen DuckLake</h1>
    <p class="mt-2 text-sm text-slate-600">
      {{ dataset.title }} · <code class="rounded bg-slate-100 px-1">{{ table.name }}</code> ·
      <span class="break-all">{{ sourceLabel }}</span>
    </p>

    <p class="mt-3 text-sm">
      State: <span :class="state === 'error' ? 'text-red-700' : 'text-emerald-700'" class="font-medium">{{ state }}</span>
    </p>
    <p v-if="error" class="mt-2 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">{{ error }}</p>

    <section v-if="timings.length" class="mt-8">
      <h2 class="text-lg font-medium">Timings</h2>
      <table class="mt-2 w-full border-collapse text-sm">
        <thead class="bg-slate-100 text-left">
          <tr><th class="border border-slate-300 px-2 py-1">Step</th><th class="border border-slate-300 px-2 py-1">ms</th></tr>
        </thead>
        <tbody>
          <tr v-for="t in timings" :key="t.label">
            <td class="border border-slate-300 px-2 py-1">{{ t.label }}</td>
            <td class="border border-slate-300 px-2 py-1 tabular-nums">{{ t.ms.toFixed(1) }}</td>
          </tr>
        </tbody>
      </table>
      <p class="mt-2 text-sm">Rows: <strong>{{ rowCount ?? '…' }}</strong></p>
    </section>

    <section v-if="sample.length" class="mt-8">
      <h2 class="text-lg font-medium">Sample (first 2 of 20 rows)</h2>
      <pre class="mt-2 overflow-auto rounded bg-slate-100 p-3 text-xs">{{ JSON.stringify(sample.slice(0, 2), null, 2) }}</pre>
    </section>
  </main>
</template>
