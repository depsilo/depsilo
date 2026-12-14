import { useTranslation } from 'react-i18next'

import { EmptyRest } from '@/components/ui/empty'
import { getApiError } from '@/lib/apiError'
import { buildEcosystemTable, ROW_CAPS } from '@/lib/overviewBreakdowns'

import EcosystemsTable from './lists/EcosystemsTable'
import { listBody, rangeChipKey, skeletonRows } from './lists/listBody'
import { ListLegend, ListSkeleton } from './lists/ListParts'
import { Panel, PanelChip, PanelError } from './Panel'
import type { useBreakdown } from './queries'
import type { PanelContext } from './types'
import './lists/lists.css'

export interface EcosystemsPanelProps {
  ctx: PanelContext
  /** GET /admin/dashboard/breakdown for the range (`by_ecosystem`); keeps the previous range while switching. */
  breakdown: ReturnType<typeof useBreakdown>
}

/**
 * B7 Ecosystems (9 at L, 12 at M, 24 at S; not in fresh): rows by hit +
 * fetched bytes, at most 8 including the 其余 N 个生态 aggregate, split rank
 * bars and the legend only with two or more ecosystems, and no rows says
 * 无请求 (R-MOD-30 to R-MOD-32).
 */
export default function EcosystemsPanel({ ctx, breakdown }: EcosystemsPanelProps) {
  const { t } = useTranslation()
  const data = breakdown.data
  const table = buildEcosystemTable(data?.by_ecosystem, ctx.locale)
  const state = listBody({ hasData: data !== undefined, pending: breakdown.isPending }, table.rows.length)

  let body
  if (state === 'loading') body = <ListSkeleton rows={skeletonRows(ctx.shape, ROW_CAPS.ecosystems)} />
  else if (state === 'error') {
    const failure = { permission: getApiError(breakdown.error).status === 403, onRetry: () => { void breakdown.refetch() } }
    body = <PanelError failure={failure} message={t('overview.breakdownUnavailable')} />
  } else if (state === 'empty') body = <EmptyRest data-list-empty="">{t('overview.activityEmpty')}</EmptyRest>
  else body = <EcosystemsTable rows={table.rows} bars={table.legend} />

  return (
    <Panel
      title={t('overview.ecosystemsTitle')}
      chip={data ? <PanelChip>{t(rangeChipKey(data.range.key))}</PanelChip> : undefined}
      extra={state === 'rows' && table.legend ? <ListLegend /> : undefined}
      flush
      data-dashboard-ecosystems=""
    >
      {body}
    </Panel>
  )
}
