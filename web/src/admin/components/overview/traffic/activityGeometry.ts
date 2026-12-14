/**
 * Pixel layout of the Activity chart (spec §6 "Activity chart", R-CHART-1,
 * R-MOD-7 to R-MOD-13). Pure: the view measures its box and passes the size;
 * scales, stacks and thresholds come from src/lib/overviewChart.ts.
 */
import type { DashboardRange } from '@/lib/adminApi.types'
import {
  CHART_GEOMETRY,
  columnFailure,
  columnStack,
  columnTotal,
  countAxis,
  isUnfinishedColumn,
  type ColumnStack,
  type CountAxis,
} from '@/lib/overviewChart'
import { isActivityTick, type ActivityBucket } from '@/lib/overviewCockpit'

/** Box = plot + failure lane (2px clearance + the 10px diamond lane) + x axis: 148 + 12 + 18 = 178. */
export const LANE_HEIGHT = CHART_GEOMETRY.failureLane + 2
export const X_AXIS_HEIGHT = 18
export const BOX_MIN_HEIGHT = CHART_GEOMETRY.plotMinHeight + LANE_HEIGHT + X_AXIS_HEIGHT
/** Columns at most 20px wide at 64% of the pitch, at least 2px. */
const COLUMN_MAX = 20
const COLUMN_SHARE = 0.64
/** Rank numbers need a column each: drawn only at a pitch of 12px or more. */
const RANK_MIN_PITCH = 12
/** No x label in the last 6% of the width (R-MOD-9). */
const X_LABEL_LIMIT = 0.94

export interface ColumnLayout {
  index: number
  bucket: ActivityBucket
  /** Left edge and width of the drawn column; `slotX`/`pitch` give the hover and focus target. */
  x: number
  width: number
  slotX: number
  stack: ColumnStack
  failure: boolean
  unfinished: boolean
}

export interface ActivityLayout {
  plotHeight: number
  x0: number
  pitch: number
  axis: CountAxis
  /** y of each tick line (crisp at .5). */
  gridY: number[]
  columns: ColumnLayout[]
  xTicks: { x: number; index: number }[]
  /** Rank numbers 1-3 over the busiest columns: column index and label y. */
  ranks: { index: number; x: number; y: number; rank: number }[]
  empty: boolean
}

export function activityLayout(args: {
  buckets: readonly ActivityBucket[]
  width: number
  height: number
  range: DashboardRange
  nowSeconds: number
  locale: string
  /** Column indexes busiest first, when the list under the chart names peaks. */
  peaks?: readonly number[]
}): ActivityLayout {
  const { buckets, width, range } = args
  const x0 = CHART_GEOMETRY.axisGutter
  const plotHeight = Math.max(CHART_GEOMETRY.plotMinHeight, args.height - LANE_HEIGHT - X_AXIS_HEIGHT)
  const count = buckets.length
  const pitch = count > 0 ? Math.max(0, width - x0) / count : 0
  const max = Math.max(0, ...buckets.map(columnTotal))
  const axis = countAxis(max, args.locale)
  const yOf = (value: number) => plotHeight - (value / axis.top) * plotHeight
  const gridY = axis.ticks.map(tick => Math.round(yOf(tick.value)) + 0.5)
  const columnWidth = Math.min(COLUMN_MAX, Math.max(2, pitch * COLUMN_SHARE))
  const columns = buckets.map((bucket, index): ColumnLayout => ({
    index,
    bucket,
    x: x0 + index * pitch + (pitch - columnWidth) / 2,
    width: columnWidth,
    slotX: x0 + index * pitch,
    stack: columnStack(bucket, axis.top, plotHeight),
    failure: columnFailure(bucket),
    unfinished: isUnfinishedColumn(bucket, args.nowSeconds),
  }))
  const everyFew = range === 'all' && count <= 31 ? Math.max(1, Math.ceil(count / 6)) : 0
  const xTicks = columns
    .filter(column => (everyFew > 0
      ? column.index % everyFew === 0
      : isActivityTick(column.bucket, range, buckets[column.index - 1])))
    .map(column => ({ x: column.slotX + pitch / 2, index: column.index }))
    .filter(tick => tick.x <= width * X_LABEL_LIMIT)
  const ranks = pitch >= RANK_MIN_PITCH
    ? (args.peaks ?? []).slice(0, 3).flatMap((index, rank) => {
      const column = columns[index]
      if (!column || column.stack.height <= 0) return []
      return [{ index, rank: rank + 1, x: column.slotX + pitch / 2, y: plotHeight - column.stack.height - 6 }]
    })
    : []
  return { plotHeight, x0, pitch, axis, gridY, columns, xTicks, ranks, empty: max <= 0 }
}

/** A column path with a rounded data end and a square baseline end (R-CHART-1). */
export function columnPath(x: number, y: number, width: number, height: number, radius = 3): string {
  const r = Math.max(0, Math.min(radius, width / 2, height))
  const f = (value: number) => Number(value.toFixed(2))
  return `M${f(x)},${f(y + height)}V${f(y + r)}Q${f(x)},${f(y)} ${f(x + r)},${f(y)}`
    + `H${f(x + width - r)}Q${f(x + width)},${f(y)} ${f(x + width)},${f(y + r)}V${f(y + height)}Z`
}

/** The column index under a pointer x, clamped to the plot. */
export function columnAt(layout: Pick<ActivityLayout, 'x0' | 'pitch' | 'columns'>, x: number): number | null {
  if (layout.columns.length === 0 || layout.pitch <= 0) return null
  const index = Math.floor((x - layout.x0) / layout.pitch)
  return Math.max(0, Math.min(layout.columns.length - 1, index))
}
