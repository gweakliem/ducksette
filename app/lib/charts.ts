import type { ChartConfig } from './config/types'

/** Default chart height when the spec does not set one. */
export const CHART_DEFAULT_HEIGHT = 280

/**
 * Turn a config chart into a renderable Vega-Lite spec for the given rows.
 * The spec's own `data` is always replaced; `width` defaults to 'container',
 * `height` to CHART_DEFAULT_HEIGHT. The chart's `title` is rendered as the
 * figure caption, not injected into the spec, so it is not shown twice.
 */
export function renderChartSpec(chart: ChartConfig, rows: Record<string, unknown>[]): Record<string, unknown> {
  const spec: Record<string, unknown> = { ...chart.spec, data: { values: rows } }
  if (spec.width === undefined) spec.width = 'container'
  if (spec.height === undefined) spec.height = CHART_DEFAULT_HEIGHT
  return spec
}

export function chartLabel(chart: ChartConfig, index: number): string {
  const t = chart.title ?? (typeof chart.spec.title === 'string' ? chart.spec.title : undefined)
  return t ?? `Chart ${index + 1}`
}

/** JSON representation of a query's charts (data lives in the query's `rows`). */
export function chartsJson(charts: ChartConfig[] | undefined): ChartConfig[] {
  return (charts ?? []).map((c) => ({
    id: c.id,
    title: c.title,
    description: c.description,
    spec: c.spec,
  }))
}
