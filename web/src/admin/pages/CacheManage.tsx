import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import EntrySheet from '@/admin/cache/EntrySheet'
import EntryTable from '@/admin/cache/EntryTable'
import LargePackagesPanel from '@/admin/cache/LargePackagesPanel'
import MaintenanceDialogs from '@/admin/cache/MaintenanceDialogs'
import StoragePanel from '@/admin/cache/StoragePanel'
import { useCacheMaintenance } from '@/admin/cache/useCacheMaintenance'
import { AdminGrid } from '@/admin/components/AdminGrid'
import AdminPage from '@/admin/components/AdminPage'
import AdminPagination from '@/admin/components/AdminPagination'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import DownloadTransfers from '@/admin/components/DownloadTransfers'
import EcosystemChips from '@/admin/components/EcosystemChips'
import { ListPanel } from '@/admin/components/ListPanel'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import RefreshControl from '@/admin/components/RefreshControl'
import { dangerOnHover } from '@/admin/components/RowIconAction'
import SnapshotSection from '@/admin/components/SnapshotSection'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { useListLocale } from '@/admin/components/useListLocale'
import { serializeEcosystemList } from '@/admin/listFilters'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import Icon from '@/components/Icon'
import SearchField from '@/components/SearchField'
import { useAppToast } from '@/components/Toast'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import type { CacheEntry, CachePurgeRequest, CacheQuery } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'
import { formatBytes, formatCount } from '@/lib/numberFormat'
import '@/admin/cache/cache.css'

export default function CacheManage() {
  const { t } = useTranslation()
  const locale = useListLocale()
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const { canWrite } = usePrincipal()
  const maintenance = useCacheMaintenance()
  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [kind, setKind] = useState<'all' | 'artifact' | 'metadata'>('all')
  const [ecosystems, setEcosystems] = useState<string[]>([])
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState<CacheEntry | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CacheEntry | null>(null)
  const [purgeTarget, setPurgeTarget] = useState<CachePurgeRequest | null>(null)

  const params: CacheQuery = { page, page_size: 20 }
  if (appliedSearch) params.search = appliedSearch
  if (kind !== 'all') params.cache_kind = kind
  const adapterTypes = serializeEcosystemList(ecosystems)
  if (adapterTypes) params.adapter_type = adapterTypes

  const distributionQuery = useQuery({
    queryKey: ['admin', 'cache', 'distribution'],
    queryFn: ({ signal }) => adminApi.getCacheDistribution({ signal }),
    refetchInterval: 30000,
    retry: false,
  })
  const { data, error, isPending, isError, isRefetchError, isSuccess, isFetching, dataUpdatedAt, refetch } = useQuery({
    queryKey: ['admin', 'cache', params],
    queryFn: ({ signal }) => adminApi.listCache(params, { signal }),
    retry: false,
  })

  const deleteMutation = useMutation({
    mutationFn: (id: number) => adminApi.deleteCache(id),
    onSuccess: () => { setDeleteTarget(null) },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['admin', 'cache'] }) },
  })
  // A purge drops every cached object of one package, including versioned
  // files that never expire; the next request downloads them again.
  const purgeMutation = useMutation({
    mutationFn: async (target: CachePurgeRequest) => (await adminApi.purgeCachePackage(target)).data,
    onSuccess: (result, target) => {
      setPurgeTarget(null)
      toast.show({
        tone: result.safe_to_restore ? 'success' : 'warning',
        message: t(result.safe_to_restore ? 'cache.purgeDone' : 'cache.purgePartial', { package: target.package, count: result.entries }),
      })
    },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['admin', 'cache'] }) },
  })

  const items = data?.data?.items || []
  const total = data?.data?.total || 0
  const hasFilters = Boolean(appliedSearch || ecosystems.length > 0 || kind !== 'all')
  function clearFilters() { setSearch(''); setAppliedSearch(''); setEcosystems([]); setKind('all'); setPage(1) }
  function refreshAll() { void refetch(); void distributionQuery.refetch() }
  const apiError = getApiError(error)
  const errorMessage = apiError.status === 403 ? t('common.permissionDenied') : apiError.message
  const topPackages = distributionQuery.data?.data.top_packages ?? []

  let body: ReactNode
  if (isPending) body = <PanelLoading rows={10} head />
  else if (isError && !data) body = <PanelError message={errorMessage} onRetry={() => { void refetch() }} />
  else if (items.length === 0) {
    body = <PanelEmpty className="min-h-40" icon="inbox" title={t(hasFilters ? 'cache.noMatches' : 'cache.noCache')} hint={t(hasFilters ? 'cache.noMatchesHint' : 'cache.emptyHint')} />
  } else {
    body = (
      <EntryTable
        items={items}
        canWrite={canWrite}
        onOpen={setDetail}
        onPurge={row => { purgeMutation.reset(); setPurgeTarget({ ecosystem: row.adapter_type, package: row.package_name }) }}
        onDelete={row => { deleteMutation.reset(); setDeleteTarget(row) }}
      />
    )
  }

  return (
    <AdminPage
      description={t('cache.subtitle')}
      actions={(
        <>
          <RefreshControl updatedAt={dataUpdatedAt} fetching={isFetching || distributionQuery.isFetching} onRefresh={refreshAll} />
          {canWrite && <>
            <Button type="button" variant="outline" size="sm" onClick={maintenance.warmup.openDialog}>
              <Icon name="download" size="sm" />
              {t('cache.warmup')}
            </Button>
            <Button type="button" variant="outline" size="sm" className={dangerOnHover} onClick={maintenance.cleanup.openDialog}>
              <Icon name="delete_sweep" size="sm" />
              {t('cache.cleanExpired')}
            </Button>
          </>}
        </>
      )}
    >
      <AdminGrid layout="main-side">
        {/* Main = the entries list over the snapshots; side = storage, downloads
            and large packages, so both columns end near the same line. */}
        <div className="cw-stack">
          <ListPanel
            label={t('nav.cacheManage')}
            data-cache-list
            toolbar={(
              <form data-admin-filters onSubmit={event => { event.preventDefault(); setAppliedSearch(search.trim()); setPage(1) }}>
                <SearchField className="admin-list-search" aria-label={t('cache.searchLabel')} placeholder={t('cache.searchPlaceholder')} value={search} onChange={(e) => setSearch(e.target.value)} />
                <NativeSelect controlSize="sm" className="admin-list-select" aria-label={t('cache.kindFilter')} value={kind} onChange={event => { setKind(event.target.value as typeof kind); setPage(1) }}>
                  <option value="all">{t('cache.allKinds')}</option>
                  <option value="artifact">{t('cache.artifact')}</option>
                  <option value="metadata">{t('cache.metadata')}</option>
                </NativeSelect>
                <Button type="submit" variant="outline" size="sm">{t('search')}</Button>
                {hasFilters && <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>{t('cache.clearFilters')}</Button>}
              </form>
            )}
            count={data ? t('cache.count', { formatted: formatCount(total, locale) }) : undefined}
            subbar={<EcosystemChips counts={data?.data.ecosystems} selected={ecosystems} onChange={ids => { setEcosystems(ids); setPage(1) }} />}
            notice={data && isRefetchError ? <StaleDataNotice onRefresh={() => { void refetch() }} /> : undefined}
            footer={<AdminPagination ready={isSuccess && !isFetching} page={page} pageSize={20} total={total} onPageChange={setPage} />}
          >
            {body}
          </ListPanel>
          <SnapshotSection />
        </div>
        <div className="cw-stack">
          <StoragePanel query={distributionQuery} />
          <DownloadTransfers />
          {topPackages.length > 0 && <LargePackagesPanel packages={topPackages} />}
        </div>
      </AdminGrid>

      <EntrySheet entry={detail} onClose={() => setDetail(null)} />
      <ConfirmActionDialog
        open={deleteTarget !== null}
        title={t('cache.confirmDelete')}
        description={t('cache.confirmDeleteMsg')}
        details={deleteTarget ? [
          { label: t('logs.cacheKey'), value: deleteTarget.key, mono: true },
          { label: t('cacheIndexes.ecosystem'), value: ecosystemLabel(deleteTarget.adapter_type) },
          { label: t('cache.size'), value: formatBytes(deleteTarget.size, locale) },
        ] : []}
        cancelLabel={t('cancel')}
        confirmLabel={t('delete')}
        pendingLabel={t('deleting')}
        pending={deleteMutation.isPending}
        errorMessage={deleteMutation.isError ? getApiError(deleteMutation.error).message : undefined}
        onClose={() => { deleteMutation.reset(); setDeleteTarget(null) }}
        onConfirm={() => { if (canWrite && deleteTarget) deleteMutation.mutate(deleteTarget.id) }}
      />
      <ConfirmActionDialog
        open={purgeTarget !== null}
        title={t('cache.purgeTitle')}
        description={t('cache.purgeConfirm')}
        details={purgeTarget ? [
          { label: t('type'), value: ecosystemLabel(purgeTarget.ecosystem) },
          { label: t('cache.purgePackage'), value: purgeTarget.package },
        ] : []}
        cancelLabel={t('cancel')}
        confirmLabel={t('cache.purge')}
        pendingLabel={t('cache.purging')}
        pending={purgeMutation.isPending}
        errorMessage={purgeMutation.isError ? getApiError(purgeMutation.error).message : undefined}
        onClose={() => { purgeMutation.reset(); setPurgeTarget(null) }}
        onConfirm={() => { if (canWrite && purgeTarget) purgeMutation.mutate(purgeTarget) }}
      />
      <MaintenanceDialogs maintenance={maintenance} canWrite={canWrite} />
    </AdminPage>
  )
}
