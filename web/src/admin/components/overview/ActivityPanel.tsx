import { useTranslation } from 'react-i18next'

import { Skeleton } from '@/components/ui/skeleton'
import type { DashboardRange, DashboardTrendPoint } from '@/lib/adminApi.types'
import { rangeLabelKey } from '@/lib/dashboardOverview'

import { Panel, PanelChip, PanelError } from './Panel'
import ActivityChart from './traffic/ActivityChart'
import ActivityLegend from './traffic/ActivityLegend'
import ActivityPeaks from './traffic/ActivityPeaks'
import { spanLabel } from './traffic/spanFormat'
import { useActivityModel } from './traffic/useActivityModel'
import { useBoxSize } from './traffic/useBoxSize'
import type { PanelContext, PanelFailure } from './types'
import './traffic/activity.css'

export interface ActivityPanelProps {
  ctx: PanelContext
  /** GET /admin/dashboard/trends points, retained through a failed refresh. */
  points: readonly DashboardTrendPoint[]
  /** The range the points describe; it lags `ctx.range` while the next range loads. */
  pointsRange: DashboardRange
  /** No points yet: skeleton at the loaded size (R-STATE-5: 332 with the list caption and 3 rows). */
  loading: boolean
  /** The initial trend read failed (no points). */
  failure: PanelFailure | null
  /** A refresh failed while older points are shown. */
  stale: boolean
  /**
   * balance.isActivityCompact(points): under 20 requests or under 3 non-zero
   * buckets the plot stays at 148px and the peaks list is omitted. Live reads
   * the same value for its slot count, so the two panels end level.
   */
  compact: boolean
  /** 全部时间 with days past retention: the retention note (overview.allTimeArchived) lives in this panel. */
  archived: boolean
}

function ActivitySkeleton() {
  const { t } = useTranslation()
  return (
    <div className="act-skeleton" role="status" aria-label={t('overview.loadingStatistics')}>
      <Skeleton aria-hidden className="act-skeleton-box" />
      <Skeleton aria-hidden className="act-skeleton-cap" />
      <div className="act-skeleton-row" aria-hidden="true">
        {[0, 1, 2].map(index => <Skeleton key={index} className="act-skeleton-cell" />)}
      </div>
    </div>
  )
}

/**
 * B5 Activity (15 at L, 24 at M and S; spec §6 "Activity chart", §8 B5):
 * stacked columns with the failure lane, the per-column readout, the list
 * under the chart and the compact form for sparse and empty ranges. Stale
 * values stay as they are (B1 says it once); a range switch keeps the
 * previous columns until the next range arrives.
 */
export default function ActivityPanel({ ctx, points, pointsRange, loading, failure, stale, compact, archived }: ActivityPanelProps) {
  const { t } = useTranslation()
  const [bodyRef, body] = useBoxSize<HTMLDivElement>()
  const model = useActivityModel({ points, range: pointsRange, contentWidth: body.width, compact, locale: ctx.locale })
  const settled = !loading && !failure
  const span = spanLabel(model.span, t)
  const label = t('overview.activityChartLabel', { range: t(rangeLabelKey(pointsRange)), span })
  return (
    <Panel
      title={t('overview.activityTitle')}
      chip={settled && model.buckets.length > 0 ? <PanelChip>{t('overview.activityBarSpan', { span })}</PanelChip> : undefined}
      extra={settled ? <ActivityLegend failing={model.failing} /> : undefined}
      className="act-panel"
      data-dashboard-trends=""
      data-query-key="dashboard-trends"
      data-trend-range={pointsRange}
      data-trend-pending={ctx.range !== pointsRange ? 'true' : undefined}
      data-trend-stale={stale || undefined}
      aria-busy={loading || ctx.switching || ctx.range !== pointsRange || undefined}
    >
      <div ref={bodyRef} className="act-body" data-compact={compact || undefined}>
        {loading ? (
          <ActivitySkeleton />
        ) : failure ? (
          <PanelError failure={failure} />
        ) : (
          <>
            <ActivityChart
              buckets={model.buckets}
              range={pointsRange}
              format={model.format}
              label={label}
              nowSeconds={Math.floor(ctx.nowMs / 1000)}
              locale={ctx.locale}
              peaks={model.peaks}
              compact={compact}
            />
            {model.list && <ActivityPeaks list={model.list} format={model.format} locale={ctx.locale} />}
            {archived && <p className="act-note">{t('overview.allTimeArchived')}</p>}
          </>
        )}
      </div>
    </Panel>
  )
}
