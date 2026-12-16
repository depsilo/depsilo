import type { StatsResponse, StatsSeriesPoint } from '@/lib/adminApi.types'

/** The last hour as twelve 5-minute buckets, oldest first. */
export function lastHourPoints(stats: StatsResponse | undefined): StatsSeriesPoint[] {
  return stats?.series?.points.slice(-12) ?? []
}

export function lastHourTotals(points: readonly StatsSeriesPoint[]) {
  const requests = points.reduce((sum, point) => sum + point.requests, 0)
  const hits = points.reduce((sum, point) => sum + point.hits, 0)
  return { requests, hits, misses: requests - hits }
}
