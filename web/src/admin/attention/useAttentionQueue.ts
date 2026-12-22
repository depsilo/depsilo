import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

// The Overview's B2 model, read here so 全部事项 lists the same problems in
// the same words, marks and order as the Overview's 需要关注 panel. These
// imports are the Overview's own queries and texts (shared query keys, so
// arriving from the Overview needs no new request); see the phase-c report.
import { useAttentionView } from '@/admin/components/overview/attentionText'
import { useBlocklistStatus, useCapabilityFacts, useNow, useReadiness, useRuntime } from '@/admin/components/overview/queries'
import { useServiceStatus } from '@/admin/components/overview/useServiceStatus'
import { getAdminRouteHref } from '@/admin/routes'
import { usePolicyStatus } from '@/admin/usePolicyStatus'
import { adminApi } from '@/lib/api'
import type { DashboardResponse, SecuritySuggestionPage } from '@/lib/adminApi.types'
import { buildOverviewAttention } from '@/lib/overviewCockpit'
import { buildDiskLine, buildProtectionRows, diskAttention, protectionIssues } from '@/lib/overviewResources'
import { unreachableByRole } from '@/lib/upstreamGroups'
import { upstreamStatus } from '@/lib/upstreamStatus'

export interface AttentionQuarantineEvent {
  id: number
  ecosystem: string
  package: string
  version: string
  action: string
  reason: string
  created_at: string
}

const ATTENTION_SUGGESTIONS_PAGE = { page: 1 } as const
const ATTENTION_SUGGESTIONS_PARAMS = { page: 1, per_page: 20 } as const
const ATTENTION_QUARANTINE_PARAMS = { limit: 100 } as const

/** Ages in item texts re-read the clock, as on the Overview. */
function useClock(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs])
  return now
}

/**
 * The attention queue: every Overview B2 item (buildOverviewAttention, in
 * its order: danger, warning, info) with the Overview's texts and actions,
 * plus the notes only this page shows (unobserved and unreachable standby
 * Upstreams), and the recent supply-chain decisions.
 */
export function useAttentionQueue() {
  const { i18n } = useTranslation()
  const navigate = useNavigate()
  const locale = i18n.resolvedLanguage?.startsWith('zh') ? 'zh-CN' as const : 'en' as const
  const nowMs = useClock(15_000)

  const dashboardQuery = useQuery({
    queryKey: ['admin', 'dashboard'],
    queryFn: ({ signal }) => adminApi.getDashboard({ signal }),
    refetchInterval: 30_000,
    retry: false,
  })
  const upstreamsQuery = useQuery({
    queryKey: ['admin', 'upstreams'],
    queryFn: async ({ signal }) => (await adminApi.listUpstreams({ signal })).data,
    refetchInterval: 30_000,
    retry: false,
  })
  const suggestionsQuery = useQuery({
    queryKey: ['admin', 'security', 'suggestions', ATTENTION_SUGGESTIONS_PAGE],
    queryFn: ({ signal }) => adminApi.listSuggestions(ATTENTION_SUGGESTIONS_PARAMS, { signal }),
    refetchInterval: 30_000,
    retry: false,
  })
  const quarantineQuery = useQuery({
    queryKey: ['admin', 'quarantine', 'events', ATTENTION_QUARANTINE_PARAMS],
    queryFn: async ({ signal }) => {
      const response = await adminApi.listQuarantineEvents(ATTENTION_QUARANTINE_PARAMS, { signal })
      return response.data as { items: AttentionQuarantineEvent[]; total: number }
    },
    refetchInterval: 30_000,
    retry: false,
  })
  const readiness = useReadiness()
  const now = useNow()
  const policy = usePolicyStatus()
  const runtime = useRuntime()
  const capabilities = useCapabilityFacts()
  const blocklist = useBlocklistStatus()
  const service = useServiceStatus({ overviewQuery: dashboardQuery, readiness, now, policy, overviewPending: dashboardQuery.isPending })

  const dashboard = dashboardQuery.data?.data as DashboardResponse | undefined
  const suggestions = suggestionsQuery.data?.data as SecuritySuggestionPage | undefined
  const upstreamItems = upstreamsQuery.data?.items ?? []

  const items = service.pending ? [] : buildOverviewAttention({
    status: service.status,
    upstreams: upstreamsQuery.data?.items,
    suggestionsTotal: suggestions?.total,
    publicClients: service.snapshot?.public_clients,
    https: service.snapshot?.https,
    disk: diskAttention(buildDiskLine(runtime.data?.disk, locale)),
    protection: protectionIssues(buildProtectionRows(capabilities.data, blocklist.data, { locale, nowMs })),
  })
  const view = useAttentionView({
    policy: policy.status,
    lruThresholdPercent: dashboard?.cache_lru_threshold_percent,
    locale,
    nowMs,
    onOpenStatus: () => { void navigate(getAdminRouteHref('dashboard')) },
  })

  const queueQueries = [dashboardQuery, suggestionsQuery, upstreamsQuery]
  const loading = queueQueries.some(query => query.isPending) || service.pending
  const initialFailure = queueQueries.some(query => query.isError && !query.data)
  const refreshFailure = queueQueries.some(query => query.isRefetchError)
  const fetching = queueQueries.some(query => query.isFetching)

  function refresh() {
    void Promise.all(queueQueries.map(query => query.refetch()))
  }

  return {
    items,
    view,
    locale,
    loading,
    initialFailure,
    refreshFailure,
    fetching,
    refresh,
    /** Only an Upstream in use counts; an unreachable standby is a note beside the queue. */
    standbyUpstreams: unreachableByRole(upstreamItems).standby,
    unobservedUpstreams: upstreamItems.filter(item => upstreamStatus(item) === 'unknown'),
    quarantineQuery,
  }
}

export type AttentionQueue = ReturnType<typeof useAttentionQueue>
