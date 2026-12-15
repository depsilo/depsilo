import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { PanelError } from '@/admin/components/PanelState'
import { getAdminRouteHref } from '@/admin/routes'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { KPI_ORDER, type KpiTileId } from '@/lib/overviewKpis'
import type { DashboardRange, DashboardResponse, DashboardTrendPoint, RuntimeResponse } from '@/lib/adminApi.types'
import type { ServiceProblem } from '@/lib/dashboardOverview'

import { KpiTile } from './kpi/KpiTile'
import { useKpiTiles } from './kpi/useKpiTiles'
import type { PanelContext, PanelFailure } from './types'
import './kpi/kpi.css'

export interface KpiBandProps {
  ctx: PanelContext
  /** GET /admin/dashboard for the range on screen, retained through a failed refresh (`ctx.dataRange`). */
  overview?: DashboardResponse
  /** The latest overview refresh failed and these are the last good values; B1 states it once. */
  stale: boolean
  /** No payload after the initial read failed: the band's error form (data-dashboard-statistics-error). */
  failure: PanelFailure | null
  /** GET /admin/runtime: the cache snapshot behind tile 8. */
  runtime?: RuntimeResponse
  runtimePending: boolean
  /** ServiceStatusModel.problems: tile 8 is toned exactly when the B2 cache item exists (R-KPI-6). */
  problems: readonly ServiceProblem[]
  /** Trend points for the saved and upstream sparks; draw them only when `trendRange === ctx.dataRange`. */
  trendPoints: readonly DashboardTrendPoint[]
  trendRange: DashboardRange | undefined
}

/** A tile at loaded geometry while its figures load (R-STATE-5): label, value and context bars. */
function SkeletonTile({ id }: { id: KpiTileId }) {
  return (
    <div className="kpi-tile" data-tile={id} data-dashboard-metric aria-busy="true">
      <div className="kpi-r1"><Skeleton className="kpi-skel kpi-skel-label" /></div>
      <div className="kpi-r2"><Skeleton className="kpi-skel kpi-skel-value" /></div>
      <div className="kpi-r3"><Skeleton className="kpi-skel kpi-skel-context" /></div>
    </div>
  )
}

/**
 * B4 KPI band (spec §6 "KPI band and tile", R-KPI, R-VIS-13): the one block
 * without a header bar. Eight 96px tiles on the page's 24 tracks (span 3 at
 * L, 6 at M, 12 at S) with inset divider rules. Every figure, tone and text
 * comes from buildKpiBand; a page-wide reason (stale, empty period, data
 * start) is B1's to say, never a tile's.
 */
export default function KpiBand({ ctx, overview, failure, runtime, runtimePending, problems, trendPoints, trendRange }: KpiBandProps) {
  const { t } = useTranslation()
  const tiles = useKpiTiles({ overview, runtime, problems, trendPoints, trendRange, dataRange: ctx.dataRange, locale: ctx.locale })
  if (failure && !overview) {
    return (
      <Card className="kpi-band kpi-error" data-dashboard-statistics-error data-dashboard-kpis>
        <PanelError className="p-0" message={failure.permission ? t('common.permissionDenied') : t('overview.statisticsUnavailable')} onRetry={failure.onRetry} />
        <p className="kpi-error-impact">
          {t('overview.statisticsFailureImpact')} <Link className="ov-link" to={getAdminRouteHref('connect')}>{t('overview.connectClient')}</Link>
        </p>
      </Card>
    )
  }
  const loading = ctx.layout === 'loading' || !overview
  const cacheLoading = runtimePending && !runtime
  return (
    <Card
      render={<section aria-label={t('overview.tilesLabel')} />}
      className="kpi-band"
      data-dashboard-kpis
      data-dashboard-benefits
      aria-busy={loading || undefined}
    >
      {loading
        ? KPI_ORDER.map(id => <SkeletonTile key={id} id={id} />)
        : tiles.map(tile => (tile.id === 'cache-usage' && cacheLoading
          ? <SkeletonTile key={tile.id} id={tile.id} />
          : <KpiTile key={tile.id} tile={tile} overview={overview} />))}
    </Card>
  )
}
