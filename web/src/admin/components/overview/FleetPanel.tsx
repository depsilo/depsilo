import { useTranslation } from 'react-i18next'

import { operatorEcosystems } from '@/admin/operatorEcosystems'
import { getAdminRouteHref } from '@/admin/routes'
import { EmptyRest } from '@/components/ui/empty'
import type { ServiceStatusModel } from '@/lib/dashboardOverview'
import { groupUpstreamFleet } from '@/lib/overviewCockpit'
import { buildFleetRows, fleetCounts, fleetLegend } from '@/lib/overviewUpstreams'
import { resolveText } from '@/lib/textRef'

import type { FleetGeometry } from './balance'
import FleetLegend from './fleet/FleetLegend'
import FleetRow from './fleet/FleetRow'
import { fleetColumnsOf, fleetIssueTones } from './fleet/fleetView'
import { Panel, PanelChip, PanelLink, PanelSkeletonRows } from './Panel'
import type { useUpstreamList } from './queries'
import type { PanelContext } from './types'
import './fleet/fleet.css'

const ECOSYSTEM_ORDER = operatorEcosystems.map(ecosystem => ecosystem.id)

export interface FleetPanelProps {
  ctx: PanelContext
  /** The service status: `upstreams` (health snapshot), `upstreamIssues`; the same source as B0 and B2. */
  status: ServiceStatusModel
  /** A status payload has loaded; without one the counts are unknown. */
  available: boolean
  /** The latest status read failed; marks show the last reading (上次状态). */
  stale: boolean
  /** The first status read is still pending: rows as skeletons. */
  pending: boolean
  /** The Upstream list: selection order, success rate and whether an Upstream has observations. */
  upstreamList: ReturnType<typeof useUpstreamList>
  /**
   * balance.fleetGeometry(): the column count (fleetColumns of the panel
   * width), the rows of the tallest column, and whether the legend sits in the
   * body (under a 710px panel, 960 in English). Fetches reads the same value.
   */
  geometry: FleetGeometry
  /** Fresh: no Fetches partner, the panel spans the row (R-IA-9). */
  alone: boolean
}

/**
 * B6 Upstream health (15 at L, 12 at M, 24 at narrow M and S, 24 alone):
 * one row per ecosystem in balanced columns (R-MOD-22 to R-MOD-26). Row tints
 * and down marks mirror the B2 Upstream items; the page's geometry decides
 * the columns and the key's place, never a measured height.
 */
export default function FleetPanel({ ctx, status, available, stale, pending, upstreamList, geometry }: FleetPanelProps) {
  const { t } = useTranslation()
  const groups = groupUpstreamFleet(status.upstreams, ECOSYSTEM_ORDER, upstreamList.data)
  const rows = buildFleetRows(groups, ctx.locale)
  const tones = fleetIssueTones(status)
  const counts = fleetCounts(status.upstreams)
  const columns = fleetColumnsOf(rows, geometry.columns)
  const showRows = available && rows.length > 0
  const legend = showRows ? fleetLegend(rows) : null
  const chipText = available && counts.label ? resolveText(counts.label, t) : null

  let body
  if (!available && pending) {
    const perColumn = Math.max(geometry.rows, 3)
    body = (
      <div className="ov-fleet-skeleton" data-columns={geometry.columns} data-query-state="loading">
        {Array.from({ length: geometry.columns }, (_, index) => <PanelSkeletonRows key={index} rows={perColumn} />)}
      </div>
    )
  } else if (!available) {
    body = <EmptyRest>{t('overview.upstreamStatusUnavailable')}</EmptyRest>
  } else if (rows.length === 0) {
    body = <EmptyRest data-fleet-empty="">{t('overview.fleetEmpty')}</EmptyRest>
  } else {
    body = (
      <div className="ov-fleet" data-columns={columns.length} data-upstream-fleet="">
        {columns.map(column => (
          <ul key={column[0]?.ecosystem} className="ov-fleet-col">
            {column.map(row => <FleetRow key={row.ecosystem} row={row} tones={tones} />)}
          </ul>
        ))}
      </div>
    )
  }

  return (
    <Panel
      title={t('overview.upstreamHealthTitle')}
      chip={chipText && <PanelChip>{stale ? `${t('overview.previousState')} · ${chipText}` : chipText}</PanelChip>}
      extra={legend && !geometry.keyInBody ? <FleetLegend states={legend} placement="head" /> : undefined}
      action={<PanelLink to={getAdminRouteHref('upstreams')}>{t('overview.linkUpstreams')}</PanelLink>}
      data-dashboard-upstreams=""
      data-fleet-rows={showRows ? columns[0]?.length ?? 0 : undefined}
      data-stale={stale || undefined}
    >
      {body}
      {legend && geometry.keyInBody && <FleetLegend states={legend} placement="body" />}
      {!available && pending && geometry.keyInBody && <div className="ov-fleet-legend-reserve" aria-hidden="true" />}
    </Panel>
  )
}
