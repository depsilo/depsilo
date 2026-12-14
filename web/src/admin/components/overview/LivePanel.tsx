import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { getAdminRouteHref } from '@/admin/routes'
import StatusMark from '@/components/StatusMark'
import type { NowResponse } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'
import { buildLiveRow, buildRecentRows } from '@/lib/overviewLive'

import { Panel, PanelChip, PanelError, PanelSkeletonRows, PanelLink } from './Panel'
import type { useRecentRequests } from './queries'
import LiveTop from './traffic/LiveTop'
import RecentSlots from './traffic/RecentSlots'
import RequestDetailsDialog from './traffic/RequestDetailsDialog'
import type { PanelContext } from './types'
import './traffic/live.css'

export interface LivePanelProps {
  ctx: PanelContext
  /** GET /stats/now: rates, the 30-minute spark, last activity (not range-scoped). */
  now?: NowResponse
  nowPending: boolean
  /** The live read failed: without a payload the unavailable row, with one the stale mark (flowRateStale). */
  nowFailed: boolean
  /** The last RECENT_SLOTS requests (GET /admin/logs?page_size=8), refreshed every 5 s. */
  recent: ReturnType<typeof useRecentRequests>
  /**
   * Request slots to lay out (balance.liveSlots): 8, fewer beside a compact
   * Activity so the row ends level. Empty slots stay as ruled blank rows.
   */
  slots: number
  /** While `/now` loads, the top's height: the remembered settled one (shapeMemory), else 74 (readouts and strip). */
  reserveTop: number
}

/**
 * B5 Live (9 at L, 24 at M and S; spec §6 "Live instrument", §8 B5): the 近
 * 60 秒 readouts or the idle line, the neutral 30-minute strip, and the
 * recent requests in fixed slots. Not range-scoped: the chip says 实时 (上次采样
 * when the last read failed and the previous sample stays). It owns its
 * request-detail dialog.
 */
export default function LivePanel({ ctx, now, nowPending, nowFailed, recent, slots, reserveTop }: LivePanelProps) {
  const { t } = useTranslation()
  const [detailsLogId, setDetailsLogId] = useState<number | null>(null)
  const row = buildLiveRow({ now, pending: nowPending, failed: nowFailed, locale: ctx.locale, nowMs: ctx.nowMs })
  const rows = buildRecentRows(recent.data?.data.items, { locale: ctx.locale, nowMs: ctx.nowMs })
  const recentFailed = recent.isError && recent.data === undefined
  const stale = (row.kind === 'rates' || row.kind === 'idle') && row.stale
  const pulsing = row.kind === 'rates' && !stale
  const empty = !recent.isPending && !recentFailed && rows.length === 0
  const chip = (
    <PanelChip>
      <span className="live-chip-dot">
        <StatusMark kind={pulsing ? 'live' : 'unknown'} />
        {t(stale ? 'overview.flowRateStale' : 'overview.recentLive')}
      </span>
    </PanelChip>
  )
  return (
    <Panel
      title={t('overview.recentRequestsTitle')}
      chip={chip}
      action={<PanelLink to={getAdminRouteHref('accessLogs')}>{t('overview.allLogs')}</PanelLink>}
      className="live-panel"
      data-dashboard-recent-requests=""
      data-dashboard-recent-empty={empty ? 'true' : undefined}
      data-live-slots={slots}
      aria-busy={recent.isPending || nowPending || undefined}
    >
      <div className="live-body">
        <div data-dashboard-live data-testid="resource-network" role="group" aria-label={t('overview.liveLabel')} data-live-stale={stale || undefined}>
          <LiveTop row={row} reserve={reserveTop} />
        </div>
        {recent.isPending ? (
          <PanelSkeletonRows rows={slots} className="live-reqs" />
        ) : recentFailed ? (
          <div className="live-error">
            <PanelError
              failure={{ permission: getApiError(recent.error).status === 403, onRetry: () => { void recent.refetch() } }}
              message={t('overview.recentRequestsUnavailable')}
            />
          </div>
        ) : (
          <RecentSlots rows={rows} slots={slots} onOpen={setDetailsLogId} />
        )}
      </div>
      <RequestDetailsDialog logId={detailsLogId} onClose={() => setDetailsLogId(null)} />
    </Panel>
  )
}
