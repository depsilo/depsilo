import { useMemo } from 'react'

import type { DashboardRange, DashboardTrendPoint } from '@/lib/adminApi.types'
import { activityList, CHART_GEOMETRY, columnFailure, maxColumnsFor, type ActivityList } from '@/lib/overviewChart'
import { activitySpan, isUtcDaySeries, knownTrendStep, rebucketActivity, type ActivityBucket } from '@/lib/overviewCockpit'

import { spanFormat, type SpanFormat } from './spanFormat'

export interface ActivityModel {
  /** Seconds per column. */
  span: number
  buckets: ActivityBucket[]
  /** The list under the chart; null when compact or when it would add nothing (R-MOD-12). */
  list: ActivityList | null
  /** Column indexes busiest first while the list names peaks (rank numbers on the plot). */
  peaks: number[] | undefined
  /** A column reaches the failure rate: the lane draws and the legend gains its key. */
  failing: boolean
  format: SpanFormat
}

/**
 * The Activity panel's columns for the measured content width: as many
 * clock-aligned columns as keep a 4px pitch (maxColumnsFor), the list under
 * the chart and the failure state. Every rule is a foundation function.
 */
export function useActivityModel(args: {
  points: readonly DashboardTrendPoint[]
  range: DashboardRange
  contentWidth: number
  compact: boolean
  locale: string
}): ActivityModel {
  const { points, range, contentWidth, compact, locale } = args
  const plotWidth = contentWidth - CHART_GEOMETRY.axisGutter
  const columns = maxColumnsFor(contentWidth > 0 ? plotWidth : 0)
  return useMemo(() => {
    const series = [...points]
    const knownStep = knownTrendStep(range)
    const span = activitySpan(series, columns, knownStep)
    const buckets = rebucketActivity(series, span, undefined, knownStep)
    const list = compact ? null : activityList(series, buckets, knownStep)
    const peaks = list?.kind === 'peaks'
      ? list.rows.map(row => buckets.findIndex(bucket => bucket.start === row.bucket.start)).filter(index => index >= 0)
      : undefined
    return {
      span,
      buckets,
      list,
      peaks,
      failing: buckets.some(columnFailure),
      format: spanFormat(locale, isUtcDaySeries(series, knownStep)),
    }
  }, [points, range, columns, compact, locale])
}
