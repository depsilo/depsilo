import { useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { IndexDetailDialog, IndexSummaryPanel } from '@/admin/cache/IndexParts'
import IndexTable from '@/admin/cache/IndexTable'
import AdminPage from '@/admin/components/AdminPage'
import AdminPagination from '@/admin/components/AdminPagination'
import EcosystemChips from '@/admin/components/EcosystemChips'
import { ListPanel } from '@/admin/components/ListPanel'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import RefreshControl from '@/admin/components/RefreshControl'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { useListLocale } from '@/admin/components/useListLocale'
import { serializeEcosystemList } from '@/admin/listFilters'
import SearchField from '@/components/SearchField'
import { useAppToast } from '@/components/Toast'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import type { CacheIndexEntry, CacheIndexQuery, CacheIndexStatus } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'
import { formatCount } from '@/lib/numberFormat'

const PAGE_SIZE = 20

export default function CacheIndexes() {
  const { t } = useTranslation()
  const locale = useListLocale()
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const { canWrite } = usePrincipal()
  const [searchParams, setSearchParams] = useSearchParams()
  const packageFilter = searchParams.get('package') ?? ''
  const [search, setSearch] = useState(packageFilter)
  const appliedSearch = packageFilter
  const [seenPackage, setSeenPackage] = useState(packageFilter)
  if (seenPackage !== packageFilter) { setSeenPackage(packageFilter); setSearch(packageFilter) }
  const [ecosystems, setEcosystems] = useState<string[]>([])
  const [status, setStatus] = useState<'all' | CacheIndexStatus>('all')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<CacheIndexEntry | null>(null)

  const params: CacheIndexQuery = { page, page_size: PAGE_SIZE }
  if (appliedSearch) params.search = appliedSearch
  const adapterTypes = serializeEcosystemList(ecosystems)
  if (adapterTypes) params.adapter_type = adapterTypes
  if (status !== 'all') params.status = status

  const query = useQuery({
    queryKey: ['admin', 'cache', 'indexes', params],
    queryFn: ({ signal }) => adminApi.listCacheIndexes(params, { signal }),
    retry: false,
    refetchInterval: 30000,
  })

  const refreshMutation = useMutation({
    mutationFn: ({ id }: { id: number; name: string }) => adminApi.refreshCacheIndex(id),
    onSuccess: (_response, { name }) => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'cache', 'indexes'] })
      toast.show({ tone: 'success', message: t('cacheIndexes.refreshSuccess', { name }) })
    },
    onError: (error, { name }) => {
      toast.show({
        tone: 'danger',
        message: t('cacheIndexes.refreshFailed', { name, reason: getApiError(error).message }),
      })
    },
  })

  const response = query.data?.data
  const items: CacheIndexEntry[] = response?.items ?? []
  const summary = response?.summary ?? []
  const total = response?.total ?? 0
  const pageSize = response?.page_size || PAGE_SIZE
  const apiError = getApiError(query.error)
  const errorMessage = apiError.status === 403
    ? t('common.permissionDenied')
    : t('cacheIndexes.loadError')

  function applySearch() {
    setSearchParams(search.trim() ? { package: search.trim() } : {})
    setPage(1)
  }

  function clearFilters() {
    setSearch('')
    setSearchParams({})
    setEcosystems([])
    setStatus('all')
    setPage(1)
  }

  const hasFilters = Boolean(appliedSearch || ecosystems.length > 0 || status !== 'all')
  const selectedItem = items.find(item => item.id === selected?.id) ?? selected

  let body: ReactNode
  if (query.isPending) body = <PanelLoading rows={10} head />
  else if (query.isError && !query.data) body = <PanelError message={errorMessage} onRetry={() => { void query.refetch() }} />
  else if (items.length === 0) {
    body = (
      <PanelEmpty
        className="min-h-40"
        icon="inventory_2"
        title={t(hasFilters ? 'cacheIndexes.emptyTitle' : 'cacheIndexes.emptyUnfilteredTitle')}
        hint={t(hasFilters ? 'cacheIndexes.emptyHint' : 'cacheIndexes.emptyUnfilteredHint')}
      />
    )
  } else {
    body = (
      <IndexTable
        items={items}
        canWrite={canWrite}
        refreshingId={refreshMutation.variables?.id}
        refreshPending={refreshMutation.isPending}
        onOpen={setSelected}
        onRefresh={(item, name) => refreshMutation.mutate({ id: item.id, name })}
      />
    )
  }

  return (
    <AdminPage description={t('cacheIndexes.subtitle')} actions={<RefreshControl updatedAt={query.dataUpdatedAt} fetching={query.isFetching} onRefresh={() => { void query.refetch() }} />}>
      <div className="space-y-3">
        {/* Every cached index, whatever the filters. With none cached it stays
            hidden unless filters hide the list's own never-had-data state. */}
        {(summary.length > 0 || (hasFilters && response)) && <IndexSummaryPanel summary={summary} />}
        <ListPanel
          label={t('nav.cacheIndexes')}
          data-index-list
          toolbar={(
            <form data-admin-filters onSubmit={event => { event.preventDefault(); applySearch() }}>
              <SearchField className="admin-list-search" aria-label={t('cacheIndexes.searchLabel')} placeholder={t('cacheIndexes.searchPlaceholder')} value={search} onChange={event => setSearch(event.target.value)} />
              <NativeSelect controlSize="sm" className="admin-list-select" aria-label={t('cacheIndexes.statusFilter')} value={status} onChange={event => { setStatus(event.target.value as typeof status); setPage(1) }}>
                <option value="all">{t('cacheIndexes.allStatuses')}</option>
                <option value="fresh">{t('cacheIndexes.statusFresh')}</option>
                <option value="stale">{t('cacheIndexes.statusStale')}</option>
              </NativeSelect>
              <Button type="submit" variant="outline" size="sm">{t('search')}</Button>
              {hasFilters && <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>{t('cacheIndexes.clearFilters')}</Button>}
            </form>
          )}
          count={response ? t('cacheIndexes.count', { formatted: formatCount(total, locale) }) : undefined}
          subbar={<EcosystemChips counts={response?.ecosystems} selected={ecosystems} onChange={ids => { setEcosystems(ids); setPage(1) }} />}
          notice={query.isRefetchError && query.data ? <StaleDataNotice message={t('cacheIndexes.staleNotice')} onRefresh={() => query.refetch()} /> : undefined}
          footer={<AdminPagination ready={query.isSuccess && !query.isFetching} page={page} pageSize={pageSize} total={total} onPageChange={setPage} />}
        >
          {body}
        </ListPanel>
      </div>
      <IndexDetailDialog item={selectedItem} onClose={() => setSelected(null)} />
    </AdminPage>
  )
}
