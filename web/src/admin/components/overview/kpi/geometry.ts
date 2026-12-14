import { CHART_GEOMETRY } from '@/lib/overviewChart'

export interface SparkBar {
  x: number
  y: number
  width: number
  height: number
  /** The newest bucket, drawn at full strength; the others recede (spec §6 "latest emphasised"). */
  latest: boolean
}

const round = (value: number) => Math.round(value * 100) / 100

/**
 * The 44x20 KPI spark (specimen js/kpi.js): one discrete bar per bucket on an
 * even pitch, bars at least 2px wide and 1px tall, empty buckets left blank.
 * The caller draws it only when sparkSeries() says it is visible.
 */
export function sparkBars(values: readonly number[], width = CHART_GEOMETRY.sparkWidth, height = CHART_GEOMETRY.sparkHeight): SparkBar[] {
  const count = values.length
  const max = Math.max(0, ...values)
  if (count === 0 || max <= 0) return []
  const pitch = width / count
  const barWidth = Math.max(2, pitch - 1.2)
  const bars: SparkBar[] = []
  values.forEach((value, index) => {
    if (!(value > 0)) return
    const barHeight = Math.max(1, Math.round((value / max) * height * 10) / 10)
    bars.push({
      x: round(index * pitch + (pitch - barWidth) / 2),
      y: round(height - barHeight),
      width: round(barWidth),
      height: barHeight,
      latest: index === count - 1,
    })
  })
  return bars
}

/** The 44x6 hit-share bar: the hit part's width on the track, at least 1px when any hit exists. */
export function shareWidth(ratio: number, width = CHART_GEOMETRY.sparkWidth): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0
  return round(Math.max(1, Math.min(1, ratio) * width))
}
