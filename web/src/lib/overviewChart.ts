/**
 * Scales and mark rules for the Overview's hand-built charts (design brief
 * R-CHART-1 to R-CHART-11, R-MOD-8 to R-MOD-15). Pure: a view measures its
 * box and passes pixel sizes in; bucketing stays in overviewCockpit.ts.
 */
import type { DashboardTrendPoint, NowSparklinePoint } from './adminApi.types'
import { AXIS_COMPACT_FROM, formatCompactCount, formatCount, formatPercent } from './numberFormat'
import { findActivityBursts, niceAxisMax, trendStep, type ActivityBucket } from './overviewCockpit'
import { columnFailureMarked } from './overviewThresholds'

/** Geometry the charts keep, in CSS px. */
export const CHART_GEOMETRY = {
  /** R-MOD-8: the Activity plot is at least this tall and grows to its row. */
  plotMinHeight: 148,
  /** R-MOD-8: the y-axis label gutter. */
  axisGutter: 40,
  /** R-MOD-8: a column never pitches tighter than this. */
  minColumnPitch: 4,
  /** R-MOD-8: at most this many columns (`MAX_BARS`). */
  maxColumns: 72,
  /** R-CHART-1: any non-zero column, a fetched segment, a hit segment. */
  minColumnHeight: 3,
  minFetchedHeight: 2,
  minHitHeight: 1,
  /** R-CHART-1: the surface gap between segments: 1px under a 10px stack, 2px from there. */
  smallGap: 1,
  largeGap: 2,
  largeGapFrom: 10,
  /** R-MOD-10: the failure lane under the baseline, always reserved. */
  failureLane: 10,
  /** R-CHART-2: share, rank and meter bars on a track, and their smallest visible part. */
  thinBar: 6,
  minVisiblePart: 2,
  /** R-CHART-6: the KPI spark slot; below its minimum width the spark hides, never squeezed. */
  sparkWidth: 44,
  sparkHeight: 20,
  sparkMinWidth: 32,
  /** R-CHART-11: the unfinished column's mix toward the panel colour. */
  unfinishedMix: 0.45,
} as const

/** R-CHART-6: a KPI spark draws only with at least this many non-zero buckets. */
export const SPARK_MIN_ACTIVE = 3

/** R-MOD-15: the live spark's one-minute slots (近 30 分钟). */
export const LIVE_SPARK_SLOTS = 30

/** R-MOD-12: rows under the Activity chart, to hold the traffic row's height budget. */
export const ACTIVITY_LIST_ROWS = 3

/** R-MOD-12: when the newest burst covers this share of the window, the list names the busiest columns. */
export const PEAKS_FROM_COVERAGE = 0.9

export interface AxisTick {
  value: number
  label: string
}

export interface CountAxis {
  top: number
  /** Ascending: 0, top/2, top; only 0 when nothing was counted. */
  ticks: AxisTick[]
}

/**
 * R-CHART-4: integer ticks for a count axis. top = max(4, niceAxisMax(max)),
 * raised until top/2 is an integer; ticks 0, top/2, top (1-4 → 4/2/0, 5-6 →
 * 6/3/0, 11-20 → 20/10/0). With nothing counted only the `0` label shows
 * (R-MOD-13). Labels are full below an axis top of 10,000, compact above.
 */
export function countAxis(max: number, locale = 'en'): CountAxis {
  if (!(max > 0)) return { top: 4, ticks: [{ value: 0, label: '0' }] }
  let top = Math.max(4, niceAxisMax(max))
  for (let guard = 0; !Number.isInteger(top / 2) && guard < 8; guard += 1) top = niceAxisMax(top + 1)
  const label = (value: number) => (value === 0 ? '0'
    : top >= AXIS_COMPACT_FROM ? formatCompactCount(value, locale, 'axis') : formatCount(value, locale))
  return { top, ticks: [0, top / 2, top].map(value => ({ value, label: label(value) })) }
}

/** R-MOD-8: at most 72 columns, fewer once a column would pitch under 4px. */
export function maxColumnsFor(plotWidth: number): number {
  if (!(plotWidth > 0)) return CHART_GEOMETRY.maxColumns
  return Math.max(1, Math.min(CHART_GEOMETRY.maxColumns, Math.floor(plotWidth / CHART_GEOMETRY.minColumnPitch)))
}

/** The requests a column stands for: the server counts requests as hits plus fetches. */
export function columnTotal(bucket: Pick<ActivityBucket, 'requests' | 'hits' | 'misses'>): number {
  return Math.max(bucket.requests, bucket.hits + bucket.misses)
}

export interface ColumnStack {
  /** The whole stack in px including the gap; 0 for an empty column. */
  height: number
  hit: number
  fetched: number
  /** The surface gap between the segments (a data attribute), 0 with one segment. */
  gap: 0 | 1 | 2
}

/**
 * R-CHART-1, R-MOD-7: one stacked column in px, hit at the baseline and
 * fetched on top, its height proportional to the axis top. Minimums: any
 * non-zero column 3px, a fetched segment 2px, a hit segment 1px (so a column
 * with both is at least 4px). There is no third, unlabelled segment.
 */
export function columnStack(bucket: Pick<ActivityBucket, 'requests' | 'hits' | 'misses'>, top: number, plotHeight: number): ColumnStack {
  const { hits, misses } = bucket
  const total = columnTotal(bucket)
  if (total <= 0 || !(top > 0) || !(plotHeight > 0) || hits + misses <= 0) return { height: 0, hit: 0, fetched: 0, gap: 0 }
  const both = hits > 0 && misses > 0
  const geometry = CHART_GEOMETRY
  const floor = both ? geometry.minHitHeight + geometry.smallGap + geometry.minFetchedHeight : geometry.minColumnHeight
  const height = Math.max(floor, (total / top) * plotHeight)
  const gap: ColumnStack['gap'] = !both ? 0 : height < geometry.largeGapFrom ? 1 : 2
  const available = height - gap
  let hit = hits > 0 ? (hits / (hits + misses)) * available : 0
  if (both) hit = Math.min(Math.max(hit, geometry.minHitHeight), available - geometry.minFetchedHeight)
  return { height, hit, fetched: available - hit, gap }
}

/** R-MOD-10, R-ENC-28: the lane diamond under a column whose failures reach 1% of its requests. */
export function columnFailure(bucket: Pick<ActivityBucket, 'requests' | 'hits' | 'misses' | 'errors'>): boolean {
  return columnFailureMarked(bucket.errors, columnTotal(bucket))
}

/**
 * R-CHART-11: the trend's last point is the current, unfinished bucket, so
 * the column that holds the present is drawn lighter and its readout adds
 * 进行中 / In progress (`overview.activityInProgress`).
 */
export function isUnfinishedColumn(bucket: Pick<ActivityBucket, 'start' | 'end'>, nowSeconds: number): boolean {
  return bucket.start <= nowSeconds && nowSeconds < bucket.end
}

export interface ColumnReadout {
  /** The column's requests, for `overview.servedRequests` ({ count, value }). */
  count: number
  total: string
  hits: string
  /** The hit share of the column, 0 digits (R-ENC-6). */
  hitShare: string
  fetched: string
  /** Failures and their share, 1 digit, only when there are any (R-MOD-11). */
  failed: { value: string; share: string } | null
  failureMarked: boolean
  unfinished: boolean
}

/**
 * R-MOD-11: the tooltip and keyboard readout of one column: total, hits with
 * their share, fetched, and failures with their share when above zero
 * (failures are a subset of fetched requests, so a line, not a segment).
 */
export function columnReadout(bucket: ActivityBucket, nowSeconds: number, locale = 'en'): ColumnReadout {
  const total = columnTotal(bucket)
  return {
    count: total,
    total: formatCount(total, locale),
    hits: formatCount(bucket.hits, locale),
    hitShare: formatPercent(total > 0 ? bucket.hits / total : null, 0),
    fetched: formatCount(bucket.misses, locale),
    failed: bucket.errors > 0
      ? { value: formatCount(bucket.errors, locale), share: formatPercent(total > 0 ? bucket.errors / total : null, 1) }
      : null,
    failureMarked: columnFailure(bucket),
    unfinished: isUnfinishedColumn(bucket, nowSeconds),
  }
}

export interface SparkSeries {
  values: number[]
  /** False when fewer than three buckets are non-zero: the slot stays empty rather than drawing one lone bar. */
  visible: boolean
}

/** R-CHART-6: a KPI spark of discrete counts, drawn only when at least three buckets are non-zero. */
export function sparkSeries(values: readonly number[]): SparkSeries {
  const clean = values.map(value => (Number.isFinite(value) && value > 0 ? value : 0))
  return { values: clean, visible: clean.filter(value => value > 0).length >= SPARK_MIN_ACTIVE }
}

/**
 * R-MOD-15: the live spark: requests in each of the last 30 one-minute
 * buckets, oldest first, always 30 slots so an idle half hour keeps its width.
 * The window ends at the current minute (`nowUnix`) or, without it, at the
 * newest point; missing minutes read 0.
 */
export function liveSparkSlots(sparkline: readonly NowSparklinePoint[] | undefined, nowUnix?: number): number[] {
  const points = sparkline ?? []
  const newest = Number.isFinite(nowUnix) ? Math.floor((nowUnix as number) / 60) * 60
    : points.reduce((latest, point) => Math.max(latest, point.t), -Infinity)
  if (!Number.isFinite(newest)) return Array.from({ length: LIVE_SPARK_SLOTS }, () => 0)
  const byMinute = new Map<number, number>()
  for (const point of points) byMinute.set(Math.floor(point.t / 60) * 60, Math.max(0, point.requests))
  return Array.from({ length: LIVE_SPARK_SLOTS }, (_, index) => byMinute.get(newest - (LIVE_SPARK_SLOTS - 1 - index) * 60) ?? 0)
}

export interface ActivityListRow {
  bucket: ActivityBucket
  requests: number
  /** Hits ÷ (hits + fetched), for the hit-share bar and its 0-digit percentage; null without requests. */
  hitShare: number | null
  /** Bytes delivered to clients in the span. */
  bytes: number
  /** A diamond before the span when its failure rate reaches 1%. */
  failureMarked: boolean
}

export interface ActivityList {
  /** `peaks`: 流量最高的时段 (`overview.activityPeaks`); `bursts`: recent bursts (`overview.burstsTitle`). */
  kind: 'peaks' | 'bursts'
  rows: ActivityListRow[]
}

function listRow(bucket: ActivityBucket): ActivityListRow {
  const requests = columnTotal(bucket)
  const answered = bucket.hits + bucket.misses
  return {
    bucket,
    requests,
    hitShare: answered > 0 ? bucket.hits / answered : null,
    bytes: bucket.bytesHit + bucket.bytesMiss,
    failureMarked: columnFailure(bucket),
  }
}

/**
 * R-MOD-12: the list under the chart, at most three rows. When the newest
 * burst covers at least 90% of the window (traffic never paused) it names the
 * three busiest columns, busiest first; otherwise up to three recent bursts,
 * newest first. A single row that is the whole period adds nothing, so it is
 * never shown (sparse: no list).
 */
export function activityList(points: DashboardTrendPoint[], columns: readonly ActivityBucket[], knownStep?: number): ActivityList | null {
  const total = points.reduce((sum, point) => sum + Math.max(point.requests, point.hits + point.misses), 0)
  if (total <= 0) return null
  const bursts = findActivityBursts(points, Number.MAX_SAFE_INTEGER, knownStep)
  const step = trendStep(points, knownStep)
  const starts = points.map(point => point.bucket)
  const window = Math.max(...starts) + step - Math.min(...starts)
  const newest = bursts[0]
  const peaks = Boolean(newest) && window > 0 && (newest.end - newest.start) >= PEAKS_FROM_COVERAGE * window
  const picked = peaks
    ? columns.filter(column => columnTotal(column) > 0)
      .toSorted((a, b) => columnTotal(b) - columnTotal(a) || b.start - a.start)
      .slice(0, ACTIVITY_LIST_ROWS)
    : bursts.slice(0, ACTIVITY_LIST_ROWS)
  if (picked.length === 0 || (picked.length === 1 && columnTotal(picked[0]) >= total)) return null
  return { kind: peaks ? 'peaks' : 'bursts', rows: picked.map(listRow) }
}
