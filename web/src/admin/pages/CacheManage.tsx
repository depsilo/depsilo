import { Alert, AlertDescription } from '@/components/ui/alert'
import EcosystemChips from '@/admin/components/EcosystemChips'
import RefreshControl from '@/admin/components/RefreshControl'
import { serializeEcosystemList } from '@/admin/listFilters'
import { TableContainer, Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from '@/components/ui/table'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { adminApi } from '@/lib/api'
import { formatBytes, formatTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter'
import { Card } from '@/components/ui/card'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import Icon from '@/components/Icon'
import SearchField from '@/components/SearchField'
import EcosystemIcon from '@/components/EcosystemIcon'

import QueryErrorState from '@/components/QueryErrorState'

import { useAppToast } from '@/components/Toast'
import AdminPage from '@/admin/components/AdminPage'
import AdminPagination from '@/admin/components/AdminPagination'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import SnapshotSection from '@/admin/components/SnapshotSection'
import DownloadTransfers from '@/admin/components/DownloadTransfers'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { usePrincipal } from '@/hooks/usePrincipal'
import { getApiError } from '@/lib/apiError'
import { readLocalStorage, writeLocalStorage } from '@/lib/storage'
import { isAdminEcosystem } from '@/lib/adminApi.types'
import type { CacheCleanupResponse, CachePurgeRequest, CacheQuery } from '@/lib/adminApi.types'

const WARMUP_ECOSYSTEMS = ['pypi', 'npm']
const WARMUP_STATUS_KEYS: Record<string, string> = {
  queued: 'cache.warmupStatus.queued', running: 'cache.warmupStatus.running',
  cancelling: 'cache.warmupStatus.cancelling', cancelled: 'cache.warmupStatus.cancelled',
  succeeded: 'cache.warmupStatus.succeeded', partial: 'cache.warmupStatus.partial',
  failed: 'cache.warmupStatus.failed', interrupted: 'cache.warmupStatus.interrupted',
}

type WarmupState =
  | { status: 'idle' }
  | { status: 'submitting' }
  | { status: 'accepted'; count: number }
  | { status: 'failed'; message: string }

export default function CacheManage() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const { canWrite } = usePrincipal()
  const warmupJobStorageKey = 'depsilo:last-warmup-job'
  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [kind, setKind] = useState<'all' | 'artifact' | 'metadata'>('all')
  const [ecosystems, setEcosystems] = useState<string[]>([])
  const [page, setPage] = useState(1)
  const [deleteTarget, setDeleteTarget] = useState<number | null>(null)
  const [purgeTarget, setPurgeTarget] = useState<CachePurgeRequest | null>(null)
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [cleanupResult, setCleanupResult] = useState<CacheCleanupResponse | null>(null)
  const [cleanupSession, setCleanupSession] = useState(0)
  const [warmupOpen, setWarmupOpen] = useState(false)
  const [cancelWarmupOpen, setCancelWarmupOpen] = useState(false)
  const [warmupEco, setWarmupEco] = useState('pypi')
  const [warmupText, setWarmupText] = useState('')
  const [warmupJobId, setWarmupJobId] = useState<string | null>(() => readLocalStorage(warmupJobStorageKey))
  const [warmupState, setWarmupState] = useState<WarmupState>({ status: 'idle' })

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
  const distData = distributionQuery.data
  const distribution = distData?.data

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

  const cleanupPreviewQuery = useQuery({
    queryKey: ['admin', 'cache', 'cleanup-preview', cleanupSession],
    queryFn: ({ signal }) => adminApi.previewCacheCleanup({ page: 1, page_size: 8 }, { signal }),
    enabled: cleanupOpen,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  const cleanupMutation = useMutation({
    mutationFn: async () => {
      const planId = cleanupPreviewQuery.data?.data.plan_id
      // The confirm button is disabled without a plan; never fall back to a broad reclaim.
      if (!planId) throw new Error('cleanup preview has no plan')
      return (await adminApi.cleanupCache(planId)).data
    },
    onSuccess: (result) => {
      setCleanupResult(result)
      const outcome = result.outcome || (result.failed || result.skipped ? 'partial' : 'succeeded')
      if (outcome === 'succeeded' && !result.interrupted) {
        setCleanupOpen(false)
        toast.show({ tone: 'success', message: result.message })
      } else {
        toast.show({ tone: outcome === 'failed' ? 'danger' : 'warning', message: result.message })
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: ['admin', 'cache'],
        predicate: query => query.queryKey[2] !== 'cleanup-preview',
      })
    },
  })

  const warmupJobQuery = useQuery({
    queryKey: ['admin', 'cache', 'warmup', warmupJobId],
    queryFn: ({ signal }) => adminApi.getWarmup(warmupJobId as string, { signal }),
    enabled: warmupOpen && warmupJobId !== null,
    refetchInterval: query => {
      if (query.state.error) return false
      const status = query.state.data?.data.status
      return status && ['succeeded', 'partial', 'failed', 'cancelled', 'interrupted'].includes(status) ? false : 1500
    },
    retry: false,
  })
  const cancelWarmupMutation = useMutation({
    mutationFn: () => adminApi.cancelWarmup(warmupJobId as string),
    onSuccess: () => { setCancelWarmupOpen(false); void warmupJobQuery.refetch() },
  })
  const retryWarmupMutation = useMutation({
    mutationFn: () => adminApi.retryWarmup(warmupJobId as string),
    onSuccess: (response) => {
      const nextID = response.data?.job_id
      if (nextID) {
        setWarmupJobId(nextID)
        writeLocalStorage(warmupJobStorageKey, nextID)
        setWarmupState({ status: 'accepted', count: response.data.packages || 0 })
      }
    },
  })

  const items = data?.data?.items || []
  const total = data?.data?.total || 0
  const selectedEntry = items.find(item => item.id === deleteTarget)
  const hasFilters = Boolean(appliedSearch || ecosystems.length > 0 || kind !== 'all')
  function clearFilters() { setSearch(''); setAppliedSearch(''); setEcosystems([]); setKind('all'); setPage(1) }
  function chooseEcosystems(ids: string[]) { setEcosystems(ids); setPage(1) }
  function refreshAll() { void refetch(); void distributionQuery.refetch() }
  const apiError = getApiError(error)
  const errorMessage = apiError.status === 403 ? t('common.permissionDenied') : apiError.message
  const distributionApiError = getApiError(distributionQuery.error)
  const distributionErrorMessage = distributionApiError.status === 403 ? t('common.permissionDenied') : distributionApiError.message

  return (
    <AdminPage
      description={t('cache.subtitle')}
      actions={(
        <>
          <RefreshControl updatedAt={dataUpdatedAt} fetching={isFetching || distributionQuery.isFetching} onRefresh={refreshAll} />
          {canWrite && <>
          <Button type="button" variant="outline" size="sm" onClick={() => { setWarmupOpen(true); setWarmupState({ status: 'idle' }) }}>
            <Icon name="download" size="sm" />
            {t('cache.warmup')}
          </Button>
          <Button type="button" variant="destructive" size="sm" onClick={() => { cleanupMutation.reset(); setCleanupResult(null); setCleanupSession(value => value + 1); setCleanupOpen(true) }}>
            <Icon name="delete_sweep" size="sm" />
            {t('cache.cleanExpired')}
          </Button>
          </>}
        </>
      )}
    >
      <div className="space-y-6">
      <section aria-label={t('cache.storageOverview')} className="space-y-3">
        {distributionQuery.isPending ? <p role="status">{t('loading')}</p>
          : distributionQuery.isError && !distData ? <QueryErrorState message={distributionErrorMessage} onRetry={() => distributionQuery.refetch()} />
          : distribution && <>
            {distributionQuery.isRefetchError && <StaleDataNotice onRefresh={() => distributionQuery.refetch()} />}
            <Card data-cache-storage className="gap-4 px-5 py-4">
              <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                <h2 className="text-[13px] font-semibold">{t('cache.storageOverview')}</h2>
                <p className="font-mono text-2xl font-semibold tabular-nums">{formatBytes(distribution.total_size)}{distribution.max_size > 0 && <span className="ml-2 text-sm font-normal text-muted-foreground">/ {formatBytes(distribution.max_size)}</span>}</p>
              </div>
              {/* A share of one total: the meter shows use against capacity in
                  the accent, and each ecosystem gets a thin bar of its share.
                  One hue throughout, so no ecosystem colour can read as a
                  health state (green, amber, red). */}
              {distribution.max_size > 0 && <Meter className="w-full" value={distribution.total_size} max={distribution.max_size} aria-label={t('cache.storageOverview')} aria-valuetext={`${formatBytes(distribution.total_size)} / ${formatBytes(distribution.max_size)}`}><MeterTrack className="h-2"><MeterIndicator className="rounded-full bg-[var(--brand)]" /></MeterTrack></Meter>}
              {distribution.by_type.length > 0 && <ul data-cache-share className="grid gap-x-8 gap-y-3 text-[13px] sm:grid-cols-2 xl:grid-cols-4">{distribution.by_type.map(bt => {
                const share = distribution.total_size > 0 ? bt.size / distribution.total_size : 0
                return <li key={bt.type} className="flex min-w-0 flex-col gap-1.5">
                  <div className="flex min-w-0 items-baseline gap-2"><span className="font-medium">{ecosystemLabel(bt.type)}</span><span className="font-mono tabular-nums">{formatBytes(bt.size)}</span><span className="ml-auto shrink-0 font-mono text-[12px] tabular-nums text-muted-foreground">{(share * 100).toFixed(share < 0.1 ? 1 : 0)}%</span></div>
                  <div aria-hidden className="h-1 overflow-hidden rounded-full bg-[var(--muted)]"><div className="h-full rounded-full bg-[var(--muted-foreground)]" style={{ width: `${Math.max(share * 100, share > 0 ? 1 : 0)}%` }} /></div>
                  <span className="truncate text-[12px] text-muted-foreground">{t('cache.objectCount', { count: bt.file_count })}</span>
                </li>
              })}</ul>}
            </Card>
          </>}
      </section>
      <DownloadTransfers />
      <form onSubmit={event => { event.preventDefault(); setAppliedSearch(search.trim()); setPage(1) }} data-admin-filters className="flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
        <div className="flex min-w-0 gap-2 sm:contents">
          <SearchField
            aria-label={t('cache.searchLabel')}
            placeholder={t('cache.searchPlaceholder')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button type="submit" variant="outline" className="shrink-0 sm:order-last">{t('search')}</Button>
        </div>
        <div className="flex min-w-0 flex-col gap-2 sm:contents">
        <NativeSelect className="min-h-10 sm:w-auto" aria-label={t('cache.kindFilter')} value={kind} onChange={event => { setKind(event.target.value as typeof kind); setPage(1) }}><option value="all">{t('cache.allKinds')}</option><option value="artifact">{t('cache.artifact')}</option><option value="metadata">{t('cache.metadata')}</option></NativeSelect>
        </div>
        {hasFilters && <Button type="button" variant="ghost" className="sm:order-last" onClick={clearFilters}>{t('cache.clearFilters')}</Button>}
      </form>
      <EcosystemChips counts={data?.data.ecosystems} selected={ecosystems} onChange={chooseEcosystems} />

      <div data-cache-list>
      {isPending ? (
        <div aria-busy="true" className="py-8 text-center text-[13px] text-[var(--muted-foreground)]">
          <span aria-hidden="true">{t('loading')}</span>
        </div>
      ) : isError && !data ? (
        <QueryErrorState message={errorMessage} onRetry={() => { void refetch() }} />
      ) : (
        <div className="space-y-3">
          {data && isRefetchError && <StaleDataNotice onRefresh={() => { void refetch() }} />}
          {items.length === 0 ? (
            <Empty style={{ minHeight: 200 }}><EmptyHeader><EmptyMedia variant="icon"><Icon name={"inbox"} size="sm" /></EmptyMedia><EmptyTitle>{t(hasFilters ? 'cache.noMatches' : 'cache.noCache')}</EmptyTitle><EmptyDescription>{t(hasFilters ? 'cache.noMatchesHint' : 'cache.emptyHint')}</EmptyDescription></EmptyHeader></Empty>
          ) : (
            <TableContainer label={t('cache.table')} minWidth={820}>
            <Table className="w-full text-[12px]">
            <TableHeader>
              <TableRow style={{ borderBottom: '1px solid var(--border)' }}>
                {[t('cache.object'), t('type'), t('cache.size'), t('cache.freshness'), t('cache.hitCount'), t('cache.lastAccessed'), t('actions')].map(h => (
                  <TableHead key={h} scope="col" className="text-left py-2 px-3 first:pl-0">{h}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((row) => (
                <TableRow
                  key={row.id}
                  className="transition-colors duration-75 hover:bg-[var(--muted)]"
                  style={{ borderBottom: '1px solid var(--border, var(--border))' }}
                >
                  <TableCell rowHeader className="py-2 px-3 pl-0 max-w-[260px]">
                    <details className="min-w-0"><summary className="cursor-pointer break-all font-medium">{row.package_name || row.key.split('/').pop() || row.key}</summary><code className="mt-2 block break-all text-xs text-muted-foreground">{row.key}</code></details>
                    {row.cache_kind && <span className="text-xs text-muted-foreground">{t(row.cache_kind === 'metadata' ? 'cache.metadata' : 'cache.artifact')}</span>}
                  </TableCell>
                  <TableCell className="py-2 px-3">
                    <div className="flex items-center gap-1.5">
                      {isAdminEcosystem(row.adapter_type) && <EcosystemIcon type={row.adapter_type} size={13} />}
                      <Badge variant="default">{row.adapter_type ? ecosystemLabel(row.adapter_type) : ''}</Badge>
                    </div>
                  </TableCell>
                  <TableCell className="py-2 px-3">
                    <span className="font-mono tabular-nums" style={{ color: 'var(--foreground)' }}>{formatBytes(row.size || 0)}</span>
                  </TableCell>
                  <TableCell className="py-2 px-3">
                    {/* A null expiry is an object that never expires: only cleanup or a purge removes it. */}
                    <span style={{ color: 'var(--muted-foreground)' }}>{row.expires_at ? t('cache.revalidatesAfter', { time: formatTime(row.expires_at) }) : t('cache.neverExpires')}</span>
                  </TableCell>
                  <TableCell className="py-2 px-3">
                    <span className="font-mono tabular-nums" style={{ color: 'var(--foreground)' }}>{row.hit_count || 0}</span>
                  </TableCell>
                  <TableCell className="py-2 px-3">
                    <span style={{ color: 'var(--muted-foreground)' }}>{formatTime(row.last_accessed)}</span>
                  </TableCell>
                  <TableCell className="py-2 px-3">
                    {canWrite && <div className="flex items-center gap-1">
                    {row.package_name && <Tooltip>
                      <TooltipTrigger render={
                        <Button
                          onClick={(e) => { e.stopPropagation(); purgeMutation.reset(); setPurgeTarget({ ecosystem: row.adapter_type, package: row.package_name }) }}
                          variant="ghost"
                          size="icon"
                          data-icon-button
                          aria-label={t('cache.purgeNamed', { package: row.package_name })}
                          className="text-muted-foreground hover:text-[var(--danger-text)] focus-visible:text-[var(--danger-text)]"
                        />
                      }>
                        <Icon name={"cached"} size="sm" />
                      </TooltipTrigger>
                      <TooltipContent>{t('cache.purgeNamed', { package: row.package_name })}</TooltipContent>
                    </Tooltip>}
                    <Tooltip>
                      <TooltipTrigger render={
                        <Button
                          onClick={(e) => { e.stopPropagation(); deleteMutation.reset(); setDeleteTarget(row.id) }}
                          variant="ghost"
                          size="icon"
                          data-icon-button
                          aria-label={t('cache.deleteNamed', { key: row.key })}
                          className="text-muted-foreground hover:text-[var(--danger-text)] focus-visible:text-[var(--danger-text)]"
                        />
                      }>
                        <Icon name={"delete"} size="sm" />
                      </TooltipTrigger>
                      <TooltipContent>{t('cache.deleteNamed', { key: row.key })}</TooltipContent>
                    </Tooltip>
                    </div>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
            </Table>
            </TableContainer>
          )}
        </div>
      )}
      </div>

      {/* Pagination */}
      <AdminPagination ready={isSuccess && !isFetching} page={page} pageSize={20} total={total} onPageChange={setPage} />

      {/* Delete Modal */}
        <Dialog open={deleteTarget !== null} onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleteMutation.isPending) (() => {
            if (deleteMutation.isPending) return
            deleteMutation.reset()
            setDeleteTarget(null)
          })()
        }} modal>
          <DialogContent style={{ maxWidth: 440 }} finalFocus={true} closeDisabled={deleteMutation.isPending}>
            <DialogTitle className="pr-10">{t('cache.confirmDelete')}</DialogTitle>
            <p className="text-[14px] mb-4" style={{ color: 'var(--muted-foreground)' }}>{t('cache.confirmDeleteMsg')}</p><code className="mb-4 block break-all text-sm">{selectedEntry?.key}</code>{selectedEntry && <p className="mb-4 text-sm text-muted-foreground">{ecosystemLabel(selectedEntry.adapter_type)} · {formatBytes(selectedEntry.size)}</p>}
            {deleteMutation.isError && <div className="mb-4"><Alert variant={"destructive"}><AlertDescription>{getApiError(deleteMutation.error).message}</AlertDescription></Alert></div>}
            <div className="flex justify-end gap-3">
              <Button variant="outline" disabled={deleteMutation.isPending} onClick={() => {
                deleteMutation.reset()
                setDeleteTarget(null)
              }}>{t('cancel')}</Button>
              <Button variant="destructive" aria-busy={deleteMutation.isPending || undefined} disabled={deleteMutation.isPending || !canWrite} onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget)}>
                {deleteMutation.isPending ? t('deleting') : t('delete')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

      {/* Cleanup Modal */}
        <Dialog open={cleanupOpen} onOpenChange={(nextOpen) => {
          if (!nextOpen && !cleanupMutation.isPending) (() => {
            if (cleanupMutation.isPending) return
            cleanupMutation.reset()
            setCleanupResult(null)
            setCleanupOpen(false)
          })()
        }} modal>
          <DialogContent style={{ maxWidth: 440 }} finalFocus={true} closeDisabled={cleanupMutation.isPending}>
            <DialogTitle className="pr-10">{t('cache.cleanExpiredTitle')}</DialogTitle>
            <p className="text-[14px] mb-6" style={{ color: 'var(--muted-foreground)' }}>{t('cache.cleanExpiredMsg')}</p>
            {cleanupPreviewQuery.isPending ? (
              <div aria-busy="true" className="mb-6 text-[13px] text-[var(--muted-foreground)]">{t('cache.previewLoading')}</div>
            ) : cleanupPreviewQuery.isError ? (
              <div className="mb-6 space-y-3"><Alert variant={"warning"}><AlertDescription>{t('cache.previewUnavailable')}</AlertDescription></Alert><Button variant="outline" onClick={() => cleanupPreviewQuery.refetch()}>{t('cache.retryPreview')}</Button></div>
            ) : cleanupPreviewQuery.data?.data ? (
              <div className="mb-6 space-y-3" data-testid="cache-cleanup-preview">
                <p className="text-[13px] text-[var(--muted-foreground)]">
                  {t('cache.previewSummary', {
                    count: cleanupPreviewQuery.data.data.candidate_count,
                    bytes: formatBytes(cleanupPreviewQuery.data.data.logical_bytes),
                  })}
                </p>
                <p className="text-[13px] text-[var(--muted-foreground)]">
                  {t('cache.previewPlanned', {
                    count: cleanupPreviewQuery.data.data.planned_count,
                    bytes: formatBytes(cleanupPreviewQuery.data.data.planned_bytes),
                  })}
                </p>
                {cleanupPreviewQuery.data.data.items.length > 0 ? (
                  <ul className="max-h-40 overflow-auto space-y-1 text-[12px] font-mono" aria-label={t('cache.previewItems')}>
                    {cleanupPreviewQuery.data.data.items.map((item) => (
                      <li key={item.id} className="flex justify-between gap-3">
                        <span className="truncate">{item.package_name || item.key}</span>
                        <span className="shrink-0 text-[var(--muted-foreground)]">{formatBytes(item.size)}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-[12px] text-[var(--muted-foreground)]">{t('cache.previewEmpty')}</p>}
                <p className="text-[12px] text-[var(--muted-foreground)]">{t('cache.previewSnapshot')}</p>
              </div>
            ) : null}
            {cleanupResult && (
              <div className="mb-4">
                <Alert variant={cleanupResult.outcome === 'failed' || cleanupResult.interrupted ? "destructive" : 'warning'}><AlertDescription>
                  {t('cache.cleanupResult', {
                    message: cleanupResult.message,
                    deleted: cleanupResult.deleted,
                    failed: cleanupResult.failed,
                    skipped: cleanupResult.skipped || 0,
                    planned: cleanupResult.planned_count || cleanupResult.planned || 0,
                  })}
                </AlertDescription></Alert>
              </div>
            )}
            {cleanupMutation.isError && <div className="mb-4 space-y-3"><Alert variant="destructive"><AlertDescription>{getApiError(cleanupMutation.error).message}</AlertDescription></Alert><Button variant="outline" onClick={() => { cleanupMutation.reset(); setCleanupSession(value => value + 1) }}>{t('cache.retryPreview')}</Button></div>}
            <div className="flex justify-end gap-3">
              <Button variant="outline" disabled={cleanupMutation.isPending} onClick={() => {
                cleanupMutation.reset()
                setCleanupResult(null)
                setCleanupOpen(false)
              }}>{t('cancel')}</Button>
              <Button variant="destructive" aria-busy={cleanupMutation.isPending || undefined} disabled={cleanupMutation.isPending || !!cleanupResult || !canWrite || !cleanupPreviewQuery.data?.data.plan_id} onClick={() => cleanupMutation.mutate()}>
                {cleanupMutation.isPending ? t('cache.cleaning') : t('cache.confirmClean')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

      {/* Warmup Modal */}
        <Dialog open={warmupOpen} onOpenChange={(nextOpen) => { if (!nextOpen && !(warmupState.status === 'submitting')) setWarmupOpen(false) }} modal>
          <DialogContent style={{ maxWidth: 440 }} finalFocus={true} closeDisabled={warmupState.status === 'submitting'}>
            <DialogTitle className="pr-10">{t('cache.warmupTitle')}</DialogTitle>
            <div className="space-y-4">
              <Field>
                <FieldLabel>{t('cache.warmupEcosystem')}</FieldLabel>
                <NativeSelect value={warmupEco} onChange={(e) => setWarmupEco(e.target.value)}>
                  {WARMUP_ECOSYSTEMS.map(eco => <option key={eco} value={eco}>{ecosystemLabel(eco)}</option>)}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel>{t(warmupEco === 'npm' ? 'cache.warmupPackagesNpm' : 'cache.warmupPackages')}</FieldLabel>
                <Textarea
                  className="resize-none font-mono"
                  style={{ height: 160 }}
                  placeholder={t(warmupEco === 'npm' ? 'cache.warmupPlaceholderNpm' : 'cache.warmupPlaceholder')}
                  value={warmupText}
                  onChange={(e) => setWarmupText(e.target.value)}
                />
              </Field>
              {warmupState.status === 'submitting' && <Alert variant={"warning"}><AlertDescription>{t('cache.warmupSubmitting')}</AlertDescription></Alert>}
              {warmupState.status === 'accepted' && <Alert variant={"info"}><AlertDescription>{t('cache.warmupAccepted', { count: warmupState.count })}</AlertDescription></Alert>}
              {warmupState.status === 'failed' && <Alert variant={"destructive"}><AlertDescription>{t('cache.warmupFailed', { reason: warmupState.message })}</AlertDescription></Alert>}
              {warmupJobId && warmupJobQuery.isError && <Alert variant={"destructive"}><AlertDescription>{getApiError(warmupJobQuery.error).status === 403 ? t('common.permissionDenied') : getApiError(warmupJobQuery.error).status === 404 ? t('cache.warmupJobExpired') : t('cache.warmupJobLoadFailed')}</AlertDescription></Alert>}
              {cancelWarmupMutation.isError && <Alert variant={"destructive"}><AlertDescription>{t('cache.warmupActionFailed')}</AlertDescription></Alert>}
              {retryWarmupMutation.isError && <Alert variant={"destructive"}><AlertDescription>{t('cache.warmupActionFailed')}</AlertDescription></Alert>}
              {warmupJobId && warmupJobQuery.data?.data && (
                <div className="space-y-3 rounded-md border border-[var(--border)] p-3" data-testid="warmup-job-status">
                  <div className="flex justify-between gap-3 text-[12px]">
                    <span>{t('cache.warmupJobStatus', { status: t(WARMUP_STATUS_KEYS[warmupJobQuery.data.data.status] || 'cache.warmupStatus.unknown') })}</span>
                    <span className="font-mono text-[var(--muted-foreground)]">{warmupJobId}</span>
                  </div>
                  <ul className="max-h-40 overflow-auto space-y-1 text-[12px]" aria-label={t('cache.warmupResults')}>
                    {warmupJobQuery.data.data.items.map(item => (
                      <li key={item.package} className="flex justify-between gap-3">
                        <span className="truncate font-mono">{item.package}</span>
                        <span className="shrink-0 text-[var(--muted-foreground)]">{item.detail === 'metadata cached' ? t('cache.warmupItemMetadata') : item.detail === 'request failed' ? t('cache.warmupItemFailed') : item.detail === 'warmup stopped before this package completed' ? t('cache.warmupItemStopped') : t(WARMUP_STATUS_KEYS[item.status] || 'cache.warmupStatus.unknown')}</span>
                      </li>
                    ))}
                  </ul>
                  {['queued', 'running', 'cancelling'].includes(warmupJobQuery.data.data.status) && canWrite && (
                    <Button type="button" variant="outline" size="sm" disabled={cancelWarmupMutation.isPending} onClick={() => { cancelWarmupMutation.reset(); setCancelWarmupOpen(true) }}>
                      {t('cache.warmupCancel')}
                    </Button>
                  )}
                  {['partial', 'failed', 'cancelled', 'interrupted'].includes(warmupJobQuery.data.data.status) && canWrite && warmupJobQuery.data.data.items.some(item => item.status === 'failed') && (
                    <Button type="button" variant="outline" size="sm" disabled={retryWarmupMutation.isPending} onClick={() => retryWarmupMutation.mutate()}>
                      {t('cache.warmupRetryFailed')}
                    </Button>
                  )}
                </div>
              )}
              <div className="flex justify-end gap-3">
                <Button variant="outline" disabled={warmupState.status === 'submitting'} onClick={() => setWarmupOpen(false)}>{t('cancel')}</Button>
                <Button
                  disabled={!canWrite || warmupState.status === 'submitting' || warmupText.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#')).length === 0}
                  onClick={async () => {
                    setWarmupState({ status: 'submitting' })
                    try {
                      const packages = warmupText.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
                      const res = await adminApi.warmupCache({ ecosystem: warmupEco, packages })
                      setWarmupJobId(res.data?.job_id || null)
                      if (res.data?.job_id) writeLocalStorage(warmupJobStorageKey, res.data.job_id)
                      setWarmupState({ status: 'accepted', count: res.data?.packages || packages.length })
                    } catch (error) {
                      setWarmupState({ status: 'failed', message: getApiError(error).message })
                    }
                  }}
                >
                  <Icon name="download" size="sm" />
                  {warmupState.status === 'submitting' ? t('cache.warmupLoading') : t('cache.warmupStart')}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

      <ConfirmActionDialog
        open={purgeTarget !== null}
        title={t('cache.purgeTitle')}
        description={t('cache.purgeConfirm')}
        details={purgeTarget ? [
          { label: t('type'), value: ecosystemLabel(purgeTarget.ecosystem) },
          { label: t('cache.purgePackage'), value: purgeTarget.package, mono: true },
        ] : []}
        cancelLabel={t('cancel')}
        confirmLabel={t('cache.purge')}
        pendingLabel={t('cache.purging')}
        pending={purgeMutation.isPending}
        errorMessage={purgeMutation.isError ? getApiError(purgeMutation.error).message : undefined}
        onClose={() => { purgeMutation.reset(); setPurgeTarget(null) }}
        onConfirm={() => { if (canWrite && purgeTarget) purgeMutation.mutate(purgeTarget) }}
      />
      <ConfirmActionDialog open={cancelWarmupOpen} title={t('cache.warmupCancel')} description={t('cache.warmupCancelConfirm')} cancelLabel={t('cancel')} confirmLabel={t('cache.warmupCancel')} pendingLabel={t('loading')} pending={cancelWarmupMutation.isPending} errorMessage={cancelWarmupMutation.isError ? getApiError(cancelWarmupMutation.error).message : undefined} onClose={() => setCancelWarmupOpen(false)} onConfirm={() => { if (canWrite) cancelWarmupMutation.mutate() }} />
      {distribution && distribution.top_packages.length > 0 && <details className="border-t pt-4"><summary className="cursor-pointer text-sm font-medium">{t('cache.largeObjects')}</summary><p className="my-3 text-sm text-muted-foreground">{t('cache.largeObjectsHint')}</p><ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{distribution.top_packages.map(item => <li key={`${item.type}:${item.name}`} className="flex min-w-0 items-center justify-between gap-3 text-sm"><span className="truncate">{item.name} <span className="text-xs text-muted-foreground">{item.type}</span></span><span className="shrink-0 font-mono">{formatBytes(item.size)}</span></li>)}</ul></details>}
      <SnapshotSection />
      </div>
    </AdminPage>
  )
}
