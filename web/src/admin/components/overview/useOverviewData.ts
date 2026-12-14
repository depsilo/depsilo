import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { usePolicyStatus } from '@/admin/usePolicyStatus'
import type { DashboardRange, DashboardResponse, DashboardTrendPoint } from '@/lib/adminApi.types'
import { deriveUsageState } from '@/lib/dashboardOverview'
import { reconcileCacheInventory } from '@/lib/overviewResources'

import {
  COCKPIT_QUERY_KEY, useBlocklistStatus, useBreakdown, useCacheDistribution, useCapabilityFacts, useNow, useOverview,
  useReadiness, useRecentRequests, useRuntime, useSecuritySummary, useSuggestionsTotal, useTrends, useUpstreamList,
  type TrendQueryData,
} from './queries'
import { useServiceStatus } from './useServiceStatus'

const NO_POINTS: DashboardTrendPoint[] = []

/**
 * Every Overview query and the page-level facts derived from them: the
 * retained payloads (a failed refresh keeps the last period on screen and
 * marks it stale), the request evidence behind the lifecycle, and the
 * service status. Panels receive the raw results and build their own models.
 */
export function useOverviewData(range: DashboardRange) {
  const queryClient = useQueryClient()
  const policy = usePolicyStatus()
  const readiness = useReadiness()
  const recent = useRecentRequests()
  const now = useNow()
  const overviewQuery = useOverview(range)
  const runtime = useRuntime()
  const trends = useTrends(range)
  const breakdown = useBreakdown(range)
  const upstreamList = useUpstreamList()
  const suggestions = useSuggestionsTotal()
  const security = useSecuritySummary()
  const capabilities = useCapabilityFacts()
  const distribution = useCacheDistribution()
  const blocklist = useBlocklistStatus()

  // Retain the last successful overview/trends payload: React Query drops the
  // placeholder once a refetch errors, but the Overview keeps showing the
  // previous period and marks it stale ("adjust state from previous render").
  const [retainedOverview, setRetainedOverview] = useState<DashboardResponse | undefined>(undefined)
  if (overviewQuery.data?.data && overviewQuery.data.data !== retainedOverview) setRetainedOverview(overviewQuery.data.data)
  const overview = overviewQuery.data?.data ?? retainedOverview
  const overviewRange = overview?.range?.key ?? range
  const switching = overviewRange !== range
  const overviewStale = Boolean(overview && overviewQuery.isError)
  const overviewPending = overviewQuery.isPending && !overview

  const [retainedTrends, setRetainedTrends] = useState<TrendQueryData | undefined>(undefined)
  if (trends.data && trends.data !== retainedTrends) setRetainedTrends(trends.data)
  const trendData = trends.data ?? retainedTrends
  const trendPoints = trendData?.response.data.points ?? NO_POINTS
  // The latest trend read failed while older points stay on screen (a failed
  // range switch included): B1 says it once, with the retry (R-IA-10).
  const trendsStale = Boolean(trendData && trends.isError)

  const nowData = now.data
  const nowPending = now.isPending && !nowData
  const recentPending = recent.isPending

  // Request evidence decides the lifecycle (fresh guide or not). Fallback
  // activity stays separate from confirmed downloads: metadata and failed
  // requests must not override a complete never-used lifecycle record.
  const [hasObservedRequests, setHasObservedRequests] = useState(false)
  const [hasObservedSuccess, setHasObservedSuccess] = useState(false)
  const successEvidence = overview?.usage?.state === 'used'
  const historyEvidence = Boolean(nowData?.last_activity)
    || (nowData?.rate.measured === true && nowData.rate.has_data)
    || (overview?.window?.total_requests ?? 0) > 0
    || (overview?.prev?.total_requests ?? 0) > 0
    || (overview?.last_24h?.total_requests ?? 0) > 0
    || (overview?.prev_24h?.total_requests ?? 0) > 0
    || (recent.data?.data.items.length ?? 0) > 0
  if (historyEvidence && !hasObservedRequests) setHasObservedRequests(true)
  if (successEvidence && !hasObservedSuccess) setHasObservedSuccess(true)
  const usage = deriveUsageState({
    period: overview?.window,
    hasHistoricalRequests: hasObservedRequests || historyEvidence,
    hasSuccessfulRequest: hasObservedSuccess || successEvidence,
    usage: overview?.usage,
  })

  const service = useServiceStatus({ overviewQuery, readiness, now, policy, overviewPending })
  // Tile 8 and the Storage panel read this, never the raw sample, so they agree with the composition.
  const runtimeView = useMemo(
    () => reconcileCacheInventory(runtime.data, distribution.data?.by_type),
    [runtime.data, distribution.data],
  )

  const lastUpdated = Math.max(overviewQuery.dataUpdatedAt, now.dataUpdatedAt, runtime.dataUpdatedAt)
  const fetching = overviewQuery.isFetching || now.isFetching

  function refreshAll() {
    void readiness.refetch()
    void recent.refetch()
    policy.refresh()
    void overviewQuery.refetch()
    void now.refetch()
    void runtime.refetch()
    void trends.refetch()
    void capabilities.refetch()
    void queryClient.refetchQueries({ queryKey: COCKPIT_QUERY_KEY, type: 'active' })
  }

  function refreshStatus() {
    void readiness.refetch()
    void overviewQuery.refetch()
    void now.refetch()
    policy.refresh()
  }

  return {
    queries: { readiness, recent, now, overview: overviewQuery, runtime, trends, breakdown, upstreamList, suggestions, security, capabilities, distribution, blocklist },
    policy,
    overview,
    /** GET /admin/runtime with its cache inventory reconciled to the composition (reconcileCacheInventory). */
    runtime: runtimeView,
    overviewRange,
    overviewPending,
    overviewStale,
    trendsStale,
    switching,
    trendData,
    trendPoints,
    nowPending,
    recentPending,
    usage,
    service,
    lastUpdated,
    fetching,
    refreshAll,
    refreshStatus,
  }
}

export type OverviewData = ReturnType<typeof useOverviewData>
