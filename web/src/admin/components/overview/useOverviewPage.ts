import { useEffect, useState } from 'react'

import type { DashboardRange } from '@/lib/adminApi.types'
import { buildOverviewAttention } from '@/lib/overviewCockpit'
import { buildLiveRow } from '@/lib/overviewLive'
import { buildDiskLine, buildProtectionRows, diskAttention, protectionIssues } from '@/lib/overviewResources'
import {
  buildNoticeLine, buildStatusCapsule, buildStatusChecks, deriveOverviewState, layoutAttention, planBlocks,
  type OverviewLayoutState,
} from '@/lib/overviewState'

import { attentionColumns, fetchesCap, fleetGeometry, isActivityCompact, liveSlots, liveTop } from './balance'
import { useNumberLocale } from './format'
import type { PanelContext } from './types'
import type { OverviewData } from './useOverviewData'
import type { OverviewWidth } from './useOverviewWidth'
import { readShape, type OverviewShape } from './shapeMemory'

/** Ages and anchors re-read the clock with the live refresh cadence. */
function useClock(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs])
  return now
}

/** Before the first measure, lay out as the owner's window (content 1568). */
const DEFAULT_WIDTH = 1568

/**
 * The page plan (spec §7, §8; brief R-STATE): the layout state, which blocks
 * exist, the B0 capsule and checks, the B1 line, the B2 layout and the
 * cross-panel balancing facts. Panels get raw data plus these facts and build
 * their own models.
 */
export function useOverviewPage(range: DashboardRange, data: OverviewData, width: OverviewWidth) {
  const locale = useNumberLocale()
  const nowMs = useClock(15_000)
  const { queries, service, overview } = data
  const { status } = service

  const diskLine = buildDiskLine(queries.runtime.data?.disk, locale)
  const protectionRows = buildProtectionRows(queries.capabilities.data, queries.blocklist.data, { locale, nowMs })
  const items = service.pending ? [] : buildOverviewAttention({
    status,
    upstreams: queries.upstreamList.data,
    suggestionsTotal: queries.suggestions.data,
    security: queries.security.data,
    publicClients: service.snapshot?.public_clients,
    https: service.snapshot?.https,
    disk: diskAttention(diskLine),
    protection: protectionIssues(protectionRows),
  })

  // R-STATE-6: a range switch keeps the shape of the last layout. The layout
  // of the previous render is kept with the "adjust state from the previous
  // render" pattern (a ref read during render is not allowed by the lint).
  const [previous, setPrevious] = useState<OverviewLayoutState | undefined>(undefined)
  const state = deriveOverviewState({
    usage: data.usage,
    period: overview?.window,
    switching: data.switching,
    stale: data.overviewStale,
    nowPending: data.nowPending,
    recentPending: data.recentPending,
    previous,
    health: status.health,
    statusPending: service.pending,
    items,
  })
  if (state.layout !== previous) setPrevious(state.layout)
  const blocks = planBlocks(state.layout)

  const containerWidth = width.width || DEFAULT_WIDTH
  const columns = attentionColumns(width.cls)
  const attention = layoutAttention(items, columns, {
    pending: service.pending,
    health: status.health,
    suggestionsKnown: queries.suggestions.data !== undefined,
  })
  const capsule = buildStatusCapsule({ health: status.health, pending: service.pending, items, offline: service.snapshot?.offline })
  const checks = buildStatusChecks({ status, readiness: queries.readiness.data, upstreamsAvailable: service.upstreamsAvailable })
  const notice = buildNoticeLine({
    overview, range, layout: state.layout, switching: data.switching, stale: data.overviewStale || data.trendsStale, locale, nowMs,
  })

  // Skeletons take the last settled shape this browser saw (shapeMemory), so
  // an idle instance does not jump from the busy geometry when data arrives;
  // with no memory they keep the busy geometry (spec §8).
  const [remembered] = useState(readShape)
  const trendsLoading = queries.trends.isPending && !data.trendData
  const compact = trendsLoading ? (remembered?.compact ?? false) : isActivityCompact(data.trendPoints)
  const liveRow = buildLiveRow({ now: queries.now.data, pending: data.nowPending, failed: queries.now.isError, locale, nowMs })
  const liveLoading = liveRow.kind === 'loading'
  const liveReserve = remembered?.liveTop ?? 74
  const slots = liveSlots({ compact, top: liveLoading ? liveReserve : liveTop(liveRow), tokens: width.tokens })
  const knownGroups = new Set(status.upstreams.map(upstream => upstream.adapter)).size
  const groupsLoading = service.pending && knownGroups === 0
  const groups = groupsLoading ? (remembered?.groups ?? 0) : knownGroups
  const fleet = fleetGeometry({ containerWidth, alone: blocks.upstreamHealthFullWidth, groups, english: locale === 'en' })
  const background = overview ? (overview.window?.background_upstream_requests ?? 0) > 0 : (remembered?.background ?? false)
  const cap = fetchesCap({ containerWidth, fleet, background, tokens: width.tokens })

  const loading = state.layout === 'loading'
  const settledLayout = state.layout === 'sparse' || state.layout === 'busy' || state.layout === 'empty-period'
  const settled: Omit<OverviewShape, 'context' | 'fetchesRows' | 'baseline'> | null = settledLayout
    && !data.switching && !data.overviewStale && !trendsLoading && !liveLoading && !groupsLoading && !service.pending
    ? { layout: state.layout as OverviewShape['layout'], compact, liveTop: liveTop(liveRow) as OverviewShape['liveTop'], groups, background }
    : null
  /** While loading, the context slot reserves the remembered line height (0 without memory). */
  const contextReserve = loading ? (remembered?.context ?? 0) : 0
  /**
   * While the status loads B2 reserves nothing (R-STATE-5, spec §8): no
   * titled panel before the status is known. Only the delta baseline line,
   * which stood alone under the panel last time, keeps its slot (0 otherwise).
   */
  const baselineReserve = service.pending ? (remembered?.baseline ?? 0) : 0

  const ctx: PanelContext = {
    range,
    dataRange: data.overviewRange,
    nowMs,
    locale,
    layout: state.layout,
    shape: loading ? (remembered?.layout ?? 'loading') : state.layout,
    trouble: state.trouble,
    switching: data.switching,
    widthClass: width.cls,
  }

  return {
    ctx, state, blocks, items, attention, columns, capsule, checks, notice, compact, slots, fleet, cap, locale,
    liveReserve, settled, contextReserve, baselineReserve, background,
    fetchesSkeleton: remembered ? Math.min(cap, remembered.fetchesRows) : cap,
  }
}
