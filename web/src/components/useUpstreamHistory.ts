import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'

import type { UpstreamItem } from '@/components/UpstreamCard'
import { adminApi } from '@/lib/api'

const timeFormatters = new Map<string, Intl.DateTimeFormat>()

function fmtTime(iso: string): string {
  const locale = document.documentElement.lang || 'default'
  let formatter = timeFormatters.get(locale)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale === 'default' ? undefined : locale, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
    timeFormatters.set(locale, formatter)
  }
  return formatter.format(new Date(iso))
}

// ── Latency history ────────────────────────────────────────────────

/**
 * The 24-hour latency history of the Upstreams that do not carry their own
 * beats, resolved onto each item, from the authenticated latency endpoint
 * (the Upstreams workspace). The public Status page builds its beats from
 * GET /api/v1/latency-series instead and never calls this.
 */
export function useUpstreamHistory(upstreams: UpstreamItem[]) {
  const heartbeatUpstreamIDs = useMemo(() => Array.from(new Set(
    upstreams.flatMap(upstream => upstream.id !== undefined && upstream.beats === undefined ? [upstream.id] : []),
  )).sort((left, right) => left - right), [upstreams])

  const { data, isError, isRefetchError, isSuccess, refetch } = useQuery({
    queryKey: ['admin', 'upstreams', 'latencies', '24h'],
    queryFn: ({ signal }) => adminApi.getUpstreamLatencies('24h', { signal }),
    staleTime: 55_000,
    refetchInterval: 60000,
    retry: false,
    enabled: heartbeatUpstreamIDs.length > 0,
  })

  const seriesByUpstreamID = useMemo(() => new Map(
    (data?.data.series ?? []).map(series => [series.upstream_id, series.points] as const),
  ), [data])

  const resolved = useMemo(() => upstreams.map(upstream => {
    if (upstream.id === undefined || upstream.beats !== undefined) return upstream
    const points = seriesByUpstreamID.get(upstream.id) ?? []
    return {
      ...upstream,
      beats: points.map(point => point.healthy ? point.latency_ms : -1),
      beatLabels: points.map(point => fmtTime(point.time)),
    }
  }), [seriesByUpstreamID, upstreams])

  return {
    upstreams: resolved,
    /** The history request failed (first read or a refetch). */
    failed: heartbeatUpstreamIDs.length > 0 && (isError || isRefetchError),
    /** The history answered at least once, so an empty strip means "no observations". */
    ready: isSuccess,
    refetch,
  }
}
