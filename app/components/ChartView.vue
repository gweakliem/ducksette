<script setup lang="ts">
import type { ChartConfig } from '~/lib/config/types'
import { chartLabel, renderChartSpec } from '~/lib/charts'

const props = defineProps<{
  chart: ChartConfig
  rows: Record<string, unknown>[]
  index?: number
}>()

const el = ref<HTMLDivElement | null>(null)
const error = ref<string | null>(null)
let view: { finalize?: () => void } | null = null
let embedFn: typeof import('vega-embed').default | null = null

async function draw() {
  if (!el.value) return
  error.value = null
  try {
    if (!embedFn) {
      const mod = await import('vega-embed')
      embedFn = mod.default
    }
    view?.finalize?.()
    view = null
    const spec = renderChartSpec(props.chart, props.rows)
    const res = await embedFn(el.value, spec as Parameters<typeof embedFn>[1], {
      actions: false,
      renderer: 'svg',
      theme: 'latimes',
    })
    view = res
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

onMounted(() => {
  void draw()
})

watch(
  () => [props.rows, props.chart] as const,
  () => {
    void draw()
  },
)

onBeforeUnmount(() => {
  view?.finalize?.()
  view = null
})
</script>

<template>
  <figure class="rounded border border-slate-200 p-3" :data-chart="chart.id ?? index ?? 0">
    <figcaption class="mb-2">
      <span class="text-sm font-medium text-slate-800">{{ chartLabel(chart, index ?? 0) }}</span>
      <span v-if="chart.description" class="ml-2 text-xs text-slate-500">{{ chart.description }}</span>
    </figcaption>
    <p v-if="error" class="rounded border border-red-300 bg-red-50 p-2 text-xs text-red-800">
      Chart error: {{ error }}
    </p>
    <div ref="el" class="w-full overflow-hidden" />
  </figure>
</template>
