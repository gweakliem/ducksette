<script setup lang="ts">
import { siteConfig, tableSource } from '~/lib/config/loader'

interface TimingRow { label: string; ms: number }
interface ByteRow { url: string; transferSize: number; encodedBodySize: number; durationMs: number }

const { engine } = useDuckDB()
const cfg = siteConfig()
const dataset = cfg.datasets[0]!
const table = dataset.tables[0]!

const state = ref<'booting' | 'ready' | 'error'>('booting')
const error = ref<string | null>(null)
const timings = ref<TimingRow[]>([])
const sample = ref<Record<string, unknown>[]>([])
const rowCount = ref<number | null>(null)
const fileBytes = ref<number | null>(null)
const bytes = ref<ByteRow[]>([])

async function run() {
  state.value = 'booting'
  error.value = null
  try {
    // HEAD the data file so the page knows its total size for comparison.
    fetch(table.source, { method: 'HEAD' })
      .then((r) => {
        const n = Number(r.headers.get('content-length'))
        if (Number.isFinite(n) && n > 0) fileBytes.value = n
      })
      .catch(() => {})

    const e = await engine()
    const bootMs = Object.values(e.timings).reduce((a, b) => a + b, 0)
    timings.value.push({ label: 'engine ready (fetch wasm, instantiate, connect)', ms: bootMs })

    await e.registerTable(table)

    const tCount = performance.now()
    const count = await e.query(`SELECT count(*) AS n FROM ${tableSource(table)}`)
    rowCount.value = Number(count.rows[0]?.n ?? 0)
    timings.value.push({ label: 'count(*) over full table', ms: performance.now() - tCount })

    const tPage = performance.now()
    const page = await e.query(`SELECT * FROM ${tableSource(table)} LIMIT 20`)
    timings.value.push({ label: 'first 20 rows', ms: performance.now() - tPage })
    sample.value = page.rows

    const tFilter = performance.now()
    const filtered = await e.query(
      `SELECT count(*) AS n FROM ${tableSource(table)} WHERE payment_type = 1 AND passenger_count = 1`,
    )
    timings.value.push({
      label: `filtered count (payment_type=1, passenger_count=1) -> ${filtered.rows[0]?.n}`,
      ms: performance.now() - tFilter,
    })

    bytes.value = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .filter((r) => r.name.includes('.parquet'))
      .map((r) => ({
        url: r.name,
        transferSize: r.transferSize,
        encodedBodySize: r.encodedBodySize,
        durationMs: r.duration,
      }))

    state.value = 'ready'
  } catch (err) {
    error.value = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
    state.value = 'error'
  }
}

onMounted(() => {
  void run()
})

const fmtBytes = (n: number | null | undefined) => {
  if (n == null) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}
</script>

<template>
  <main class="mx-auto max-w-4xl px-4 py-10 font-sans text-slate-900">
    <h1 class="text-2xl font-semibold">ducksette — milestone 1 spike</h1>
    <p class="mt-2 text-sm text-slate-600">
      {{ dataset.title }} · <code class="rounded bg-slate-100 px-1">{{ table.name }}</code> ·
      source <span class="break-all">{{ table.source }}</span>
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

    <section v-if="bytes.length" class="mt-8">
      <h2 class="text-lg font-medium">Network (parquet fetches)</h2>
      <table class="mt-2 w-full border-collapse text-sm">
        <thead class="bg-slate-100 text-left">
          <tr>
            <th class="border border-slate-300 px-2 py-1">URL</th>
            <th class="border border-slate-300 px-2 py-1">transfer</th>
            <th class="border border-slate-300 px-2 py-1">encoded</th>
            <th class="border border-slate-300 px-2 py-1">ms</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="b in bytes" :key="b.url">
            <td class="break-all border border-slate-300 px-2 py-1">{{ b.url }}</td>
            <td class="border border-slate-300 px-2 py-1 tabular-nums">{{ fmtBytes(b.transferSize) }}</td>
            <td class="border border-slate-300 px-2 py-1 tabular-nums">{{ fmtBytes(b.encodedBodySize) }}</td>
            <td class="border border-slate-300 px-2 py-1 tabular-nums">{{ b.durationMs.toFixed(1) }}</td>
          </tr>
        </tbody>
      </table>
      <p class="mt-2 text-sm text-slate-600">
        File size: {{ fmtBytes(fileBytes) }}.
        transfer/encoded of 0 means the host does not send Timing-Allow-Origin, so the browser
        hides sizes — use devtools Network for the exact bytes in that case.
      </p>
    </section>

    <section v-if="sample.length" class="mt-8">
      <h2 class="text-lg font-medium">Sample (first 2 of 20 rows)</h2>
      <pre class="mt-2 overflow-auto rounded bg-slate-100 p-3 text-xs">{{ JSON.stringify(sample.slice(0, 2), null, 2) }}</pre>
    </section>
  </main>
</template>
