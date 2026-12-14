import { useTranslation } from 'react-i18next'

import { getAdminRouteHref } from '@/admin/routes'
import Icon from '@/components/Icon'
import { Empty, EmptyMedia, EmptyRest, EmptyTitle } from '@/components/ui/empty'
import type { RuntimeCacheStorage } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'
import { buildCompositionRows } from '@/lib/overviewBreakdowns'
import { formatCount } from '@/lib/numberFormat'
import { buildDiskLine, storageInventory } from '@/lib/overviewResources'

import { ListSkeleton } from './lists/ListParts'
import { Panel, PanelChip, PanelError, PanelLink } from './Panel'
import { useUpstreamList, type useCacheDistribution, type useRuntime } from './queries'
import CompositionTable from './resources/CompositionTable'
import DiskLine from './resources/DiskLine'
import { compositionBody, compositionRestCount, showInventoryCounts } from './resources/storageView'
import StorageInventory from './resources/StorageInventory'
import type { PanelContext } from './types'
import './lists/lists.css'
import './resources/kv.css'
import './resources/storage.css'

export interface StoragePanelProps {
  ctx: PanelContext
  /** GET /admin/runtime: its read state and the disk line. */
  runtime: ReturnType<typeof useRuntime>
  /** The runtime cache inventory reconciled to the composition (reconcileCacheInventory), as tile 8 shows it. */
  cache: RuntimeCacheStorage | undefined
  /** GET /admin/cache/distribution: the composition by type. */
  distribution: ReturnType<typeof useCacheDistribution>
}

/**
 * B8 Storage, 缓存与磁盘 (9 at L, 12 at M, 24 at S): the composition table,
 * 其余 N 个生态尚无缓存内容 under a short one, the inventory pair and the disk
 * line at the bottom (R-MOD-33 to R-MOD-35). The composition is the truth: with
 * no rows the panel says 尚无缓存内容 without inventory counts, and the counts
 * beside rows are reconciled to it. The disk line carries the tone of its B2
 * item (buildDiskLine → diskAttention, one source).
 */
export default function StoragePanel({ ctx, runtime, cache, distribution }: StoragePanelProps) {
  const { t } = useTranslation()
  // The same query the fleet reads (no extra request): which ecosystems are configured.
  const upstreams = useUpstreamList()
  const rows = buildCompositionRows(distribution.data?.by_type, ctx.locale)
  const state = compositionBody({ hasData: distribution.data !== undefined, pending: distribution.isPending }, rows.length)
  const configured = upstreams.data?.map(upstream => upstream.adapter_type)
  const rest = state === 'rows' ? compositionRestCount(rows, configured) : 0
  const disk = buildDiskLine(runtime.data?.disk, ctx.locale)

  let top
  if (state === 'loading') top = <ListSkeleton rows={ctx.shape === 'sparse' ? 1 : 4} />
  else if (state === 'error') {
    const failure = { permission: getApiError(distribution.error).status === 403, onRetry: () => { void distribution.refetch() } }
    top = <div className="rs-stor-skeleton"><PanelError failure={failure} message={t('overview.distributionUnavailable')} /></div>
  } else if (state === 'empty') {
    top = (
      <Empty className="rs-stor-empty" data-storage-empty="">
        <EmptyMedia variant="icon"><Icon name="storage" /></EmptyMedia>
        <EmptyTitle>{t('overview.storageEmpty')}</EmptyTitle>
      </Empty>
    )
  } else {
    top = (
      <>
        <CompositionTable rows={rows} />
        {rest > 0 && <EmptyRest data-composition-rest="">{t('overview.compositionRest', { count: rest, value: formatCount(rest, ctx.locale) })}</EmptyRest>}
      </>
    )
  }

  return (
    <Panel
      title={t('overview.storageTitle')}
      chip={cache ? <PanelChip>{t(cache.storage_type === 's3' ? 'overview.storageObject' : 'overview.storageLocal')}</PanelChip> : undefined}
      action={<PanelLink to={getAdminRouteHref('cache')}>{t('dashboard.manageCache')}</PanelLink>}
      flush
      bodyClassName="rs-stor-body"
      data-dashboard-storage=""
    >
      {top}
      <div className="rs-stor-foot">
        {showInventoryCounts(state) && (
          <StorageInventory
            inventory={runtime.data ? storageInventory(cache, ctx.locale) : null}
            pending={runtime.isPending}
            failed={runtime.isError && !runtime.data}
          />
        )}
        {disk && <DiskLine disk={disk} />}
      </div>
    </Panel>
  )
}
