import { useQuery } from '@tanstack/react-query'

import { statsApi } from './api'
import type { StatsResponse } from './adminApi.types'

/**
 * The app's one poll of the anonymous GET /api/v1/stats. The top bar (version,
 * the Status tab's mark), Quick Start and the Status page share this query
 * key, so a page shows one consistent snapshot and makes one request per
 * interval.
 */
export function useServiceStats() {
  return useQuery<StatsResponse>({
    queryKey: ['stats-status'],
    queryFn: async ({ signal }) => (await statsApi.getStats({ signal })).data,
    staleTime: 30_000,
    refetchInterval: 30_000,
    retry: false,
    // A component that mounts after a failed poll (a lazily loaded page) must
    // show that failure, not quietly start a second request that hides it
    // from the bar. Retry buttons and the interval re-fetch.
    retryOnMount: false,
  })
}

/**
 * Whether Depsilo is serving. Upstream mirror health is a separate axis with
 * its own page, so `degraded` (some mirror is unhealthy) still reads as
 * healthy here.
 */
export function serviceHealth(stats: StatsResponse | undefined): 'healthy' | 'failed' | 'unknown' {
  const status = stats?.service.status
  if (status === 'failed') return 'failed'
  return status === 'healthy' || status === 'degraded' ? 'healthy' : 'unknown'
}
