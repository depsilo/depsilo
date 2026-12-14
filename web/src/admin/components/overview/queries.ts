import { keepPreviousData, useQuery } from '@tanstack/react-query'

import type { DashboardRange, NowResponse, RuntimeResponse } from '@/lib/adminApi.types'
import { adminApi, statsApi } from '@/lib/api'
import { RECENT_SLOTS } from '@/lib/overviewLive'
import { getReadiness } from '@/lib/readiness'

/** Prefix of the Overview's secondary queries, so one call can refresh them all. */
export const COCKPIT_QUERY_KEY = ['admin', 'cockpit'] as const

const secondary = { refetchIntervalInBackground: false, retry: false } as const
const live = { refetchInterval: 5_000, refetchIntervalInBackground: false, staleTime: 4_000, retry: false } as const

const TREND_REFRESH_INTERVAL: Record<DashboardRange, number> = {
  '1h': 5_000,
  '24h': 15_000,
  '7d': 30_000,
  '30d': 60_000,
  all: 120_000,
}

export function useReadiness() {
  return useQuery({
    queryKey: ['admin', 'readiness'],
    queryFn: async ({ signal }) => (await getReadiness({ signal })).data,
    refetchInterval: 30_000,
    staleTime: 25_000,
    retry: false,
  })
}

/** The last requests behind the Live panel's slots. */
export function useRecentRequests() {
  return useQuery({
    queryKey: ['admin', 'dashboard', 'recent-requests', RECENT_SLOTS],
    queryFn: ({ signal }) => adminApi.listLogs({ page: 1, page_size: RECENT_SLOTS }, { signal }),
    ...live,
  })
}

export function useNow() {
  return useQuery<NowResponse>({
    queryKey: ['admin', 'now'],
    queryFn: async ({ signal }) => (await statsApi.getNow({ signal })).data,
    ...live,
    refetchOnWindowFocus: 'always',
  })
}

/** The selected period's totals; the previous range stays on screen while the next one loads. */
export function useOverview(range: DashboardRange) {
  return useQuery({
    queryKey: ['admin', 'overview', range],
    queryFn: ({ signal }) => adminApi.getOverview(range, { signal }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    retry: false,
  })
}

export function useRuntime() {
  return useQuery<RuntimeResponse>({
    queryKey: ['admin', 'runtime'],
    queryFn: async ({ signal }) => (await adminApi.getRuntime({ signal })).data,
    ...live,
  })
}

export interface TrendQueryData {
  response: Awaited<ReturnType<typeof adminApi.getDashboardTrends>>
  range: DashboardRange
}

export function useTrends(range: DashboardRange) {
  return useQuery({
    queryKey: ['admin', 'trends', range],
    queryFn: async ({ signal }): Promise<TrendQueryData> => ({
      response: await adminApi.getDashboardTrends(range, { signal }),
      range,
    }),
    placeholderData: keepPreviousData,
    refetchInterval: TREND_REFRESH_INTERVAL[range],
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always',
    retry: false,
  })
}

/** Where the selected period's traffic went. Keeps the previous range on screen while the next one loads. */
export function useBreakdown(range: DashboardRange) {
  return useQuery({
    queryKey: [...COCKPIT_QUERY_KEY, 'breakdown', range],
    queryFn: async ({ signal }) => (await adminApi.getDashboardBreakdown(range, { signal })).data,
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
    ...secondary,
  })
}

/** The Upstream list, for selection order, success rates and the newest failure explanation. */
export function useUpstreamList() {
  return useQuery({
    queryKey: [...COCKPIT_QUERY_KEY, 'upstreams'],
    queryFn: async ({ signal }) => (await adminApi.listUpstreams({ signal })).data.items,
    refetchInterval: 30_000,
    ...secondary,
  })
}

export function useSuggestionsTotal() {
  return useQuery({
    queryKey: [...COCKPIT_QUERY_KEY, 'suggestions'],
    queryFn: async ({ signal }) => (await adminApi.listSuggestions({ page: 1, per_page: 1 }, { signal })).data.total,
    refetchInterval: 60_000,
    ...secondary,
  })
}

export function useSecuritySummary() {
  return useQuery({
    queryKey: [...COCKPIT_QUERY_KEY, 'security'],
    queryFn: async ({ signal }) => (await adminApi.getSecurityDashboard({ signal })).data,
    refetchInterval: 60_000,
    ...secondary,
  })
}

/** Shares the shell's capability query, so the Overview adds no request for it. */
export function useCapabilityFacts() {
  return useQuery({
    queryKey: ['admin', 'capabilities', 'summary'],
    queryFn: ({ signal }) => adminApi.getCapabilitySummary({ signal }),
    select: response => response.data.capabilities ?? [],
    staleTime: 60_000,
    // A full-screen Overview never regains focus, so coverage refreshes on a timer.
    refetchInterval: 60_000,
    ...secondary,
  })
}

export function useCacheDistribution() {
  return useQuery({
    queryKey: [...COCKPIT_QUERY_KEY, 'distribution'],
    queryFn: async ({ signal }) => (await adminApi.getCacheDistribution({ signal })).data,
    refetchInterval: 60_000,
    ...secondary,
  })
}

/** Blocklist download state per ecosystem: the Security protection rows and their B2 items share it. */
export function useBlocklistStatus() {
  return useQuery({
    queryKey: [...COCKPIT_QUERY_KEY, 'blocklist'],
    queryFn: async ({ signal }) => (await adminApi.getBlocklistStatus({ signal })).data,
    refetchInterval: 60_000,
    ...secondary,
  })
}
