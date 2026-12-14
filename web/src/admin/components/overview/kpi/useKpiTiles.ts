import { useMemo } from 'react'

import type { DashboardRange, DashboardResponse, DashboardTrendPoint, RuntimeResponse } from '@/lib/adminApi.types'
import type { ServiceProblem } from '@/lib/dashboardOverview'
import { activitySpan, knownTrendStep, rebucketActivity, type ActivityBucket } from '@/lib/overviewCockpit'
import { buildKpiBand, type KpiTile } from '@/lib/overviewKpis'

import type { NumberLocale } from '../format'

/** Spark buckets per tile (spec §6: 13 bars). */
export const SPARK_BUCKETS = 13

/**
 * The saved and upstream sparks' buckets: only when the trend on hand is the
 * payload's own range (a spark of another range would contradict the value).
 */
export function kpiSparkBuckets(
  points: readonly DashboardTrendPoint[],
  trendRange: DashboardRange | undefined,
  dataRange: DashboardRange,
): ActivityBucket[] | undefined {
  if (trendRange !== dataRange || points.length === 0) return undefined
  const copy = [...points]
  const step = knownTrendStep(dataRange)
  return rebucketActivity(copy, activitySpan(copy, SPARK_BUCKETS, step), undefined, step)
}

interface KpiTilesInput {
  overview?: DashboardResponse
  runtime?: RuntimeResponse
  problems: readonly ServiceProblem[]
  trendPoints: readonly DashboardTrendPoint[]
  trendRange: DashboardRange | undefined
  dataRange: DashboardRange
  locale: NumberLocale
}

/** The eight tiles in R-KPI order, built once per payload by the foundation model. */
export function useKpiTiles({ overview, runtime, problems, trendPoints, trendRange, dataRange, locale }: KpiTilesInput): KpiTile[] {
  const sparkBuckets = useMemo(() => kpiSparkBuckets(trendPoints, trendRange, dataRange), [trendPoints, trendRange, dataRange])
  return useMemo(
    () => buildKpiBand({ overview, runtime, problems, sparkBuckets, locale }),
    [overview, runtime, problems, sparkBuckets, locale],
  )
}
