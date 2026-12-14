import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'

import AdminPage from '@/admin/components/AdminPage'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import { AdminPanel } from '@/admin/components/AdminPanel'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { CheckResults } from '@/admin/upstreams/CheckResults'
import { createUpstreamRuntimeModel } from '@/admin/upstreams/runtimeModel'
import UpstreamFilters, { type StatusOption, type UpstreamHealth, type UpstreamStatusFilter } from '@/admin/upstreams/UpstreamFilters'
import UpstreamFormDialog from '@/admin/upstreams/UpstreamFormDialog'
import { summarizeSearch, upstreamEndpointLabel, upstreamErrorMessage } from '@/admin/upstreams/upstreamForm'
import UpstreamGroups from '@/admin/upstreams/UpstreamGroups'
import UpstreamRowActions from '@/admin/upstreams/UpstreamRowActions'
import { toUpstreamItem } from '@/admin/upstreams/upstreamItem'
import { useUpstreamChecks } from '@/admin/upstreams/useUpstreamChecks'
import { useUpstreamEditor } from '@/admin/upstreams/useUpstreamEditor'
import Icon from '@/components/Icon'
import { useAppToast } from '@/components/Toast'
import type { UpstreamItem } from '@/components/UpstreamCard'
import { useUpstreamHistory } from '@/components/useUpstreamHistory'
import { Button } from '@/components/ui/button'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'
import { formatTime } from '@/lib/utils'
import { setupUpstreamDefaults } from '@/lib/generated/setupUpstreamDefaults'
import { upstreamStatus } from '@/lib/upstreamStatus'
import { missingBuiltins, needsAttention } from '@/lib/upstreamGroups'
import type { AdminUpstream, AdminUpstreamListResponse } from '@/lib/adminApi.types'

// The built-in Upstream names of each ecosystem, for Restore built-in upstreams.
const builtInNames = new Map<string, string[]>(
  setupUpstreamDefaults.map(({ key, upstreams }) => [key, upstreams.map(upstream => upstream.name)]),
)

export default function Upstreams() {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const { canWrite } = usePrincipal()
  const [runtimeModel] = useState(createUpstreamRuntimeModel)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const {
    checking, checkingIds, checkProgress, checkFailures, bulkCheckSummary, setBulkCheckSummary,
    checkRecords, resultsOpen, setResultsOpen, bulkCheckMessage, removeCheckFailure, checkAll, checkOne,
  } = useUpstreamChecks(runtimeModel)

  // CRUD state
  const editor = useUpstreamEditor(runtimeModel, canWrite, { setBulkCheckSummary, removeCheckFailure })
  const { dialogOpen, form, setForm, fieldErrors, setFieldErrors, reposText, setReposText, confirmations, setConfirmations, openCreate, openEdit, closeDialog, handleSubmit, isSaving, saved, saveError } = editor
  const [deleteTarget, setDeleteTarget] = useState<AdminUpstream | null>(null)
  // Retrieval state. Filtering stays client-side because the list payload is
  // already the source of truth for every group and status count.
  const [searchParams, setSearchParams] = useSearchParams()
  const search = searchParams.get('search') ?? searchParams.get('ecosystem') ?? ''
  const statusParam = searchParams.get('status') ?? 'all'
  const statusFilter: UpstreamStatusFilter = ['healthy', 'degraded', 'failed', 'unknown', 'attention'].includes(statusParam) ? statusParam as UpstreamStatusFilter : 'all'
  const searchParamsRef = useRef(searchParams)
  useEffect(() => { searchParamsRef.current = searchParams }, [searchParams])
  function updateFilters(update: (next: URLSearchParams) => void, replace = false) {
    // Keep rapid filter/search edits in one pending URL snapshot. Router
    // navigations may commit later than the next input event.
    const next = new URLSearchParams(searchParamsRef.current)
    update(next)
    searchParamsRef.current = next
    setSearchParams(next, { replace })
  }
  function setSearch(value: string) {
    updateFilters(next => { next.delete('ecosystem'); if (value) next.set('search', value); else next.delete('search') }, true)
  }
  function setStatusFilter(value: UpstreamStatusFilter) {
    updateFilters(next => { if (value === 'all') next.delete('status'); else next.set('status', value) })
  }

  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target
      if (
        document.querySelector('[role="dialog"]')
        || (target instanceof Element
          && target.closest('input, textarea, select, button, [contenteditable="true"]'))
      ) return
      event.preventDefault()
      searchInputRef.current?.focus()
    }
    document.addEventListener('keydown', focusSearch)
    return () => document.removeEventListener('keydown', focusSearch)
  }, [])

  const { data, error, isPending, isError, isRefetchError, isFetching, dataUpdatedAt, refetch } = useQuery({
    queryKey: ['admin', 'upstreams'],
    queryFn: async ({ signal }) => (await adminApi.listUpstreams({ signal })).data,
    retry: false,
    refetchInterval: checking || checkingIds.size > 0 || dialogOpen || deleteTarget ? false : 60_000,
    refetchOnWindowFocus: !checking && checkingIds.size === 0 && !dialogOpen && !deleteTarget,
  })
  const { data: cascadeInfo, isPending: cascadePending, isError: cascadeError, refetch: refetchCascade } = useQuery({
    queryKey: ['admin', 'cascade'],
    queryFn: async ({ signal }) => (await adminApi.getCascadeInfo({ signal })).data,
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
  const allUpstreams = useMemo(() => data?.items ?? [], [data])

  const upstreamItems: UpstreamItem[] = useMemo(() => allUpstreams.map(toUpstreamItem), [allUpstreams])

  // Fake-IP DNS affects every upstream at once; explain it once for the page.
  const fakeIPFailureCount = useMemo(() => upstreamItems.filter(item => (
    upstreamStatus(item) === 'failed' && item.failure?.code === 'egress_fake_ip'
  )).length, [upstreamItems])
  const sharedFakeIP = fakeIPFailureCount >= 2

  const statusCounts = useMemo(() => {
    const counts: Record<UpstreamHealth, number> = { healthy: 0, degraded: 0, failed: 0, unknown: 0 }
    for (const item of upstreamItems) counts[upstreamStatus(item)] += 1
    return counts
  }, [upstreamItems])
  // The attention filter counts what it lists: a failed or slow standby is not in it.
  const attentionCount = useMemo(() => upstreamItems.filter(item => needsAttention(item)).length, [upstreamItems])

  const normalizedSearch = search.trim().toLowerCase()
  const checkedAtFormatter = useMemo(() => new Intl.DateTimeFormat(
    i18n.language.startsWith('zh') ? 'zh-CN' : 'en-US',
    { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  ), [i18n.language])
  // One history read for the page; with no observation anywhere the rows
  // drop their strips and the toolbar says so once.
  const history = useUpstreamHistory(upstreamItems)
  const showBeats = !history.ready || history.upstreams.some(item => (item.beats?.length ?? 0) > 0)
  const visibleUpstreams = history.upstreams.filter((item) => {
    const matchesStatus = statusFilter === 'all' || (statusFilter === 'attention' ? needsAttention(item) : upstreamStatus(item) === statusFilter)
    if (!matchesStatus) return false
    if (!normalizedSearch) return true
    return [
      item.name,
      item.adapter,
      item.url ?? '',
      item.proxy ?? '',
      item.via ?? '',
    ].some(value => value.toLowerCase().includes(normalizedSearch))
  })

  const cancelListRead = () => queryClient.cancelQueries({ queryKey: ['admin', 'upstreams'], exact: true })

  const deleteMutation = useMutation({
    onMutate: cancelListRead,
    mutationFn: (id: number) => adminApi.deleteUpstream(id),
    onSuccess: ({ data }) => {
      setBulkCheckSummary(null)
      queryClient.setQueryData<AdminUpstreamListResponse>(
        ['admin', 'upstreams'],
        current => runtimeModel.applyMutation(current, { kind: 'deleted', upstreamId: data.deleted_id }),
      )
      removeCheckFailure(data.deleted_id)
      const deletedName = deleteTarget?.name ?? t('upstreams.unnamed')
      closeDeleteDialog()
      toast.show({ tone: 'success', message: t('upstreams.deletedNamed', { name: deletedName }) })
    },
  })

  const restoreMutation = useMutation({
    onMutate: cancelListRead,
    mutationFn: (adapterType: string) => adminApi.restoreBuiltinUpstreams(adapterType),
    onSuccess: (_, adapterType) => {
      setBulkCheckSummary(null)
      void refetch()
      toast.show({ tone: 'success', message: t('upstreams.restoredBuiltin', { ecosystem: ecosystemLabel(adapterType) }) })
    },
    onError: (restoreError) => {
      toast.show({ tone: 'danger', message: t('upstreams.restoreBuiltinFailed', { reason: upstreamErrorMessage(restoreError, t) }) })
    },
  })

  function closeDeleteDialog() {
    setDeleteTarget(null)
    deleteMutation.reset()
  }

  function openDelete(item: UpstreamItem) {
    const runtime = allUpstreams.find((candidate) => candidate.id === item.id)
    if (!runtime) return
    deleteMutation.reset()
    setDeleteTarget(runtime)
  }

  async function refreshStatus() {
    await Promise.allSettled([
      refetch(),
      refetchCascade(),
      queryClient.invalidateQueries({ queryKey: ['admin', 'upstreams', 'latencies', '24h'] }),
    ])
  }

  const apiError = getApiError(error)
  const errorMessage = apiError.status === 403 ? t('common.permissionDenied') : apiError.message
  const summarizedSearch = summarizeSearch(search.trim())
  const hasActiveFilters = Boolean(normalizedSearch) || statusFilter !== 'all'
  const statusOptions: StatusOption[] = [
    { value: 'all', label: t('all'), count: upstreamItems.length },
    ...(statusFilter === 'attention' ? [{ value: 'attention' as const, label: t('attention.queueTitle'), count: attentionCount }] : []),
    { value: 'healthy', label: t('upstreams.statusHealthy'), count: statusCounts.healthy, dot: 'healthy' },
    { value: 'degraded', label: t('upstreams.statusDegraded'), count: statusCounts.degraded, dot: 'degraded' },
    { value: 'failed', label: t('upstreams.statusFailed'), count: statusCounts.failed, dot: 'failed' },
    ...(statusCounts.unknown > 0 || statusFilter === 'unknown' ? [{ value: 'unknown' as const, label: t('monitor.unknown'), count: statusCounts.unknown, dot: 'unknown' as const }] : []),
  ]
  const busyChecking = checking || checkingIds.size > 0
  const via = {
    pending: cascadePending,
    error: cascadeError,
    enabled: Boolean(cascadeInfo?.enabled),
    peers: (cascadeInfo?.peers ?? []).map(peer => peer.name),
  }
  const formatCheckedAt = (iso: string) => checkedAtFormatter.format(new Date(iso))
  const clearFilters = () => updateFilters(next => { next.delete('search'); next.delete('ecosystem'); next.delete('status') })

  return (
    <AdminPage
      description={t('upstreams.subtitle')}
      actions={(
        <>
          {/* The time reads as RefreshControl's on every other page (24-hour, seconds). */}
          {dataUpdatedAt > 0 && <span className="hidden text-[12px] leading-[18px] tabular-nums text-muted-foreground lg:inline" data-refresh-updated>{t('filters.updatedAt', { time: formatTime(new Date(dataUpdatedAt).toISOString(), 'time') })}</span>}
          <Button type="button" variant="outline" size="sm" aria-busy={isFetching || undefined} onClick={() => { void refreshStatus() }} disabled={isFetching || busyChecking}>
            <Icon name="refresh" size="sm" className={isFetching ? 'animate-spin motion-reduce:animate-none' : undefined} />
            {t('upstreams.refreshStatus')}
          </Button>
          {checkRecords.length > 0 && (
            <Button type="button" variant="outline" size="sm" onClick={() => setResultsOpen(true)}>
              {t('upstreams.checkResults')} · <span className="tabular-nums">{checkRecords.length}</span>
            </Button>
          )}
          {canWrite && <>
            <Button type="button" variant="outline" size="sm" aria-busy={checking || undefined} onClick={checkAll} disabled={busyChecking || allUpstreams.length === 0}>
              <Icon name="radar" size="sm" />
              {checking ? t('upstreams.checkingProgress', checkProgress) : t('upstreams.checkAll')}
            </Button>
            <Button type="button" size="sm" onClick={openCreate}>
              <Icon name="add" size="sm" />
              {t('upstreams.addUpstream')}
            </Button>
          </>}
        </>
      )}
    >
      <div className="space-y-3">
        <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {checking
            ? t('upstreams.checkingProgress', checkProgress)
            : hasActiveFilters
                ? t('upstreams.filterResults', { count: visibleUpstreams.length })
                : ''}
        </p>

        {isPending ? (
          <AdminPanel title={t('nav.upstreams')} flush>
            <PanelLoading rows={8} />
          </AdminPanel>
        ) : isError && !data ? (
          <AdminPanel title={t('nav.upstreams')}>
            <PanelError message={errorMessage} onRetry={() => { void refetch() }} />
          </AdminPanel>
        ) : (
          <>
            {data && isRefetchError && <StaleDataNotice onRefresh={() => { void refetch() }} />}

            {upstreamItems.length > 0 && (
              <UpstreamFilters
                options={statusOptions}
                status={statusFilter}
                onStatus={setStatusFilter}
                search={search}
                onSearch={setSearch}
                searchRef={searchInputRef}
                noObservations={!showBeats}
              />
            )}

            {bulkCheckSummary && (
              <div data-upstream-check-summary role="status">
                <Notice tone={bulkCheckSummary.degraded > 0 || bulkCheckSummary.failed > 0 || bulkCheckSummary.requestFailed > 0 ? 'warning' : 'ok'}>
                  {bulkCheckMessage}
                </Notice>
              </div>
            )}

            {sharedFakeIP && (
              <Notice tone="warning" data-upstream-shared-failure="egress_fake_ip" title={t('upstreams.sharedFailureTitle', { count: fakeIPFailureCount })}>
                <p>{t('upstreams.failure.egress_fake_ip.shared')}</p>
                <p className="[overflow-wrap:anywhere]">{t('upstreams.failure.egress_fake_ip.action')}</p>
              </Notice>
            )}

            {upstreamItems.length === 0 ? (
              <AdminPanel title={t('nav.upstreams')}>
                <PanelEmpty icon="hub" title={t('upstreams.emptyTitle')} hint={canWrite ? t('upstreams.emptyHint') : t('upstreams.emptyReadonlyHint')} />
              </AdminPanel>
            ) : visibleUpstreams.length === 0 ? (
              <AdminPanel title={t('nav.upstreams')}>
                <PanelEmpty
                  icon="search"
                  title={normalizedSearch ? t('upstreams.noMatch', { query: summarizedSearch }) : t('upstreams.noStatusMatch')}
                  hint={t('upstreams.noMatchHint') || undefined}
                  action={<Button type="button" variant="outline" size="sm" onClick={clearFilters}>{t('upstreams.clearFilters')}</Button>}
                />
              </AdminPanel>
            ) : (
              <UpstreamGroups
                upstreams={visibleUpstreams}
                history={history}
                showBeats={showBeats}
                via={via}
                sharedFakeIP={sharedFakeIP}
                checkFailures={checkFailures}
                formatTime={formatCheckedAt}
                renderGroupAction={canWrite ? (adapter) => {
                  const missing = missingBuiltins(builtInNames.get(adapter) ?? [], upstreamItems.filter(item => item.adapter === adapter))
                  if (missing.length === 0) return null
                  return (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      data-upstream-restore={adapter}
                      aria-label={t('upstreams.restoreBuiltinNamed', { ecosystem: ecosystemLabel(adapter), count: missing.length })}
                      disabled={restoreMutation.isPending}
                      onClick={() => restoreMutation.mutate(adapter)}
                    >
                      <Icon name="undo" size="sm" />
                      {t('upstreams.restoreBuiltin')}
                    </Button>
                  )
                } : undefined}
                renderActions={canWrite ? (upstream) => (
                  <UpstreamRowActions
                    upstream={upstream}
                    checkingAll={checking}
                    rowChecking={upstream.id !== undefined && checkingIds.has(upstream.id)}
                    onCheck={(id) => { void checkOne(id) }}
                    onEdit={openEdit}
                    onDelete={openDelete}
                  />
                ) : undefined}
              />
            )}
          </>
        )}
      </div>

      <CheckResults open={resultsOpen} onOpenChange={setResultsOpen} records={checkRecords} />

      <UpstreamFormDialog
        open={dialogOpen}
        editing={editor.editId !== null}
        saved={saved}
        state={{ form, setForm, fieldErrors, setFieldErrors, reposText, setReposText, confirmations, setConfirmations }}
        cascade={{ info: cascadeInfo, pending: cascadePending, error: cascadeError, refetch: () => { void refetchCascade() } }}
        saving={isSaving}
        canWrite={canWrite}
        saveError={saveError}
        onSubmit={handleSubmit}
        onClose={closeDialog}
      />

      <ConfirmActionDialog
        open={deleteTarget !== null}
        title={deleteTarget ? t('upstreams.confirmDeleteNamed', { name: deleteTarget.name }) : t('upstreams.confirmDelete')}
        description={deleteTarget && (
          <>
            {t('upstreams.confirmDeleteMsg', { name: deleteTarget.name, ecosystem: deleteTarget.adapter_type })}
            {deleteTarget.builtin && <span data-upstream-delete-builtin className="mt-2 block">{t('upstreams.deleteBuiltinWarning')}</span>}
          </>
        )}
        details={deleteTarget ? [
          { label: t('upstreams.url'), value: upstreamEndpointLabel(deleteTarget.url), mono: true },
          { label: t('upstreams.priority'), value: deleteTarget.priority },
        ] : []}
        cancelLabel={t('cancel')}
        confirmLabel={t('delete')}
        pendingLabel={t('deleting')}
        pending={deleteMutation.isPending}
        errorMessage={deleteMutation.error ? upstreamErrorMessage(deleteMutation.error, t) : null}
        onClose={closeDeleteDialog}
        onConfirm={() => { if (deleteTarget) deleteMutation.mutate(deleteTarget.id) }}
      />
    </AdminPage>
  )
}
