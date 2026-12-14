import { useTranslation } from 'react-i18next'

import { Skeleton } from '@/components/ui/skeleton'
import { EmptyRest } from '@/components/ui/empty'
import type { DashboardRange, DashboardResponse } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'
import { rangeLabelKey } from '@/lib/dashboardOverview'
import { dataScope } from '@/lib/overviewKpis'
import { buildFetchesByUpstream } from '@/lib/overviewUpstreams'

import FetchesTable from './fleet/FetchesTable'
import { useResolveText } from './format'
import { Panel, PanelChip, PanelError } from './Panel'
import type { useBreakdown } from './queries'
import type { PanelContext } from './types'
import './fleet/fetches.css'

export interface FetchesPanelProps {
  ctx: PanelContext
  /** GET /admin/dashboard/breakdown for the range (`by_upstream`); keeps the previous range while switching. */
  breakdown: ReturnType<typeof useBreakdown>
  /** Period totals: `window.background_upstream_*` for the background line, `origin_coverage`. */
  overview?: DashboardResponse
  /** Configured Upstreams (status.upstreams.length), for 其余 N 个上游这段时间无回源. */
  upstreamTotal: number
  /**
   * balance.fetchesCap(): the row count that ends the band level with the
   * fleet (paired: clamp 4..8 from the fleet's rows; alone: 6 at narrow M, 4 at S).
   */
  cap: number
  /** While loading: the rows and background-fetch line of the last settled visit (shapeMemory), else `cap` rows. */
  background: boolean
  skeletonRows: number
}

/** The range chip names the range of the payload on screen (全部时间 for all time, as B0). */
function rangeChipKey(range: DashboardRange): string {
  return range === 'all' ? 'filters.timeAll' : rangeLabelKey(range)
}

/**
 * B6 Fetches by upstream (9 at L, 12 at M, 24 at narrow M and S; not in
 * fresh): rows by upstream bytes up to the page's cap with the aggregate
 * row, the background line, and one centred line for the configured
 * Upstreams that fetched nothing (R-MOD-27 to R-MOD-29, R-MOD-31).
 */
export default function FetchesPanel({ ctx, breakdown, overview, upstreamTotal, cap, background, skeletonRows }: FetchesPanelProps) {
  const { t } = useTranslation()
  const resolve = useResolveText()
  const data = breakdown.data
  const table = buildFetchesByUpstream({
    rows: data?.by_upstream,
    period: overview?.window,
    // Without the period payload (its read failed) the rows still show; only
    // a loaded payload can say metering is off.
    measured: overview ? dataScope(overview).measured : true,
    locale: ctx.locale,
    cap,
    configured: upstreamTotal,
  })

  let body
  if (!data && breakdown.isPending) {
    body = (
      <div className="ov-fetches-skeleton" data-query-state="loading" aria-hidden="true">
        <div className="ov-fetches-skeleton-head" />
        {Array.from({ length: skeletonRows }, (_, index) => <Skeleton key={index} className="ov-skeleton-row" />)}
        {background && <div className="ov-fetches-bg-reserve" />}
      </div>
    )
  } else if (!data) {
    const failure = { permission: getApiError(breakdown.error).status === 403, onRetry: () => { void breakdown.refetch() } }
    body = <PanelError failure={failure} message={t('overview.breakdownUnavailable')} />
  } else if (table.state === 'not-collected') {
    body = <EmptyRest>{t('overview.originNotCollected')}</EmptyRest>
  } else if (table.state === 'empty') {
    body = <EmptyRest data-fetches-empty="">{t('overview.originByUpstreamEmpty')}</EmptyRest>
  } else {
    body = (
      <>
        <FetchesTable rows={table.rows} />
        {table.background && <p className="ov-fetches-bg" data-fetches-background="">{resolve(table.background)}</p>}
        {table.rest && <EmptyRest data-fetches-rest="">{resolve(table.rest)}</EmptyRest>}
      </>
    )
  }

  return (
    <Panel
      title={t('overview.originByUpstreamTitle')}
      chip={data && <PanelChip>{t(rangeChipKey(data.range.key))}</PanelChip>}
      flush
      data-dashboard-origin-upstreams=""
      data-cap={cap}
      data-fetches-rows={table.rows.length}
    >
      {body}
    </Panel>
  )
}
