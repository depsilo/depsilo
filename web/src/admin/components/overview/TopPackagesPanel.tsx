import { useTranslation } from 'react-i18next'

import { EmptyRest } from '@/components/ui/empty'
import { getApiError } from '@/lib/apiError'
import { buildPackageRows, ROW_CAPS } from '@/lib/overviewBreakdowns'

import GrainNote from './lists/GrainNote'
import { listBody, rangeChipKey, skeletonRows } from './lists/listBody'
import { ListLegend, ListSkeleton } from './lists/ListParts'
import PackagesTable from './lists/PackagesTable'
import { Panel, PanelChip, PanelError } from './Panel'
import type { useBreakdown } from './queries'
import type { PanelContext } from './types'
import './lists/lists.css'

export interface TopPackagesPanelProps {
  ctx: PanelContext
  /** GET /admin/dashboard/breakdown for the range (`top_packages`, `top_packages_grain`); keeps the previous range while switching. */
  breakdown: ReturnType<typeof useBreakdown>
}

/**
 * B7 Top packages (15 at L, 12 at M, 24 at S; not in fresh): 8 rows in
 * server order with split rank bars and the 缓存 / 回源 legend; one row
 * (sparse) draws no bar; no rows says 无流量 (R-MOD-19 to R-MOD-21).
 */
export default function TopPackagesPanel({ ctx, breakdown }: TopPackagesPanelProps) {
  const { t } = useTranslation()
  const data = breakdown.data
  const rows = buildPackageRows(data?.top_packages, ctx.locale)
  const state = listBody({ hasData: data !== undefined, pending: breakdown.isPending }, rows.length)
  const bars = state === 'rows' && rows.some(row => row.bar !== null)
  const dayGrained = data?.top_packages_grain === 'utc_day'

  let body
  if (state === 'loading') body = <ListSkeleton rows={skeletonRows(ctx.shape, ROW_CAPS.packages)} />
  else if (state === 'error') {
    const failure = { permission: getApiError(breakdown.error).status === 403, onRetry: () => { void breakdown.refetch() } }
    body = <PanelError failure={failure} message={t('overview.breakdownUnavailable')} />
  } else if (state === 'empty') body = <EmptyRest data-list-empty="">{t('overview.breakdownEmpty')}</EmptyRest>
  else body = <PackagesTable rows={rows} />

  return (
    <Panel
      title={t('overview.topPackagesTitle')}
      chip={data ? <PanelChip>{t(rangeChipKey(data.range.key))}</PanelChip> : undefined}
      extra={dayGrained || bars ? (
        <>
          {dayGrained && <GrainNote />}
          {bars && <ListLegend />}
        </>
      ) : undefined}
      flush
      data-dashboard-packages=""
    >
      {body}
    </Panel>
  )
}
