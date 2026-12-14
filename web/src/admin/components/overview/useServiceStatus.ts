import { useState } from 'react'

import type { usePolicyStatus } from '@/admin/usePolicyStatus'
import type { DashboardResponse } from '@/lib/adminApi.types'
import { deriveServiceStatus } from '@/lib/dashboardOverview'

import type { useNow, useOverview, useReadiness } from './queries'

interface Args {
  overviewQuery: ReturnType<typeof useOverview>
  readiness: ReturnType<typeof useReadiness>
  now: ReturnType<typeof useNow>
  policy: ReturnType<typeof usePolicyStatus>
  overviewPending: boolean
}

/**
 * The service status behind B0 and B2. Health does not depend on the
 * selected range: an older cached range response never replaces a more
 * recent Upstream observation, and only a payload read after a failed read
 * can establish an all-clear again.
 */
export function useServiceStatus({ overviewQuery, readiness, now, policy, overviewPending }: Args) {
  const [healthSnapshot, setHealthSnapshot] = useState<{ data: DashboardResponse; updatedAt: number }>()
  if (overviewQuery.data?.data && !overviewQuery.isPlaceholderData
    && (!healthSnapshot || overviewQuery.dataUpdatedAt > healthSnapshot.updatedAt)) {
    // Structural sharing can keep an identical payload's identity; a
    // successful read still renews its retrieval time and resolves staleness.
    setHealthSnapshot({ data: overviewQuery.data.data, updatedAt: overviewQuery.dataUpdatedAt })
  }
  const [healthErrorAt, setHealthErrorAt] = useState(0)
  if (overviewQuery.errorUpdatedAt > healthErrorAt) setHealthErrorAt(overviewQuery.errorUpdatedAt)
  const upstreamsStale = Boolean(healthSnapshot
    && (overviewQuery.isError || healthErrorAt > healthSnapshot.updatedAt))
  const nowData = now.data
  const nowPending = now.isPending && !nowData

  // Idle is a property of the last policy payload. A failed transport refresh
  // makes it stale, but cannot turn a never-loaded snapshot into a failure.
  const policyPayloadIdle = policy.status?.status === 'unavailable'
    && policy.status.degraded === false && policy.status.refresh_failures === 0
    && !policy.status.snapshot_loaded_at
    && !policy.status.using_stale_snapshot

  const status = deriveServiceStatus({
    readiness: readiness.data,
    readinessAvailable: Boolean(readiness.data),
    readinessStale: readiness.isRefetchError,
    nowAvailable: Boolean(nowData) && !now.isError,
    nowStatus: nowData?.status,
    upstreams: healthSnapshot?.data.upstreams ?? [],
    upstreamsAvailable: Boolean(healthSnapshot),
    upstreamsStale,
    policyAvailable: Boolean(policy.status),
    policyStale: policy.unavailable && Boolean(policy.status),
    policyNeedsAttention: Boolean(policy.status) && (policy.isStale || (!policyPayloadIdle
      && policy.status?.status !== 'healthy')),
    cacheUsagePercent: healthSnapshot?.data.cache_usage_percent,
    cacheLRUThresholdPercent: healthSnapshot?.data.cache_lru_threshold_percent,
  })
  const pending = (readiness.isPending || nowPending || overviewPending || (!policy.status && !policy.unavailable))
    && status.health !== 'partial' && status.health !== 'unavailable'

  return {
    status,
    /** While the status loads, B0 reads 正在检查服务状态 and B2 reserves nothing. */
    pending,
    /** The status payload (Upstream health, public clients, cache thresholds, isolated mode). */
    snapshot: healthSnapshot?.data,
    snapshotUpdatedAt: healthSnapshot?.updatedAt ?? 0,
    upstreamsAvailable: Boolean(healthSnapshot),
    upstreamsStale,
    refreshing: readiness.isFetching || overviewQuery.isFetching || now.isFetching || policy.refreshing,
  }
}

export type ServiceStatusData = ReturnType<typeof useServiceStatus>
