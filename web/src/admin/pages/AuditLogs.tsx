import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router'

import { TableContainer, Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import Icon from '@/components/Icon'
import SearchField from '@/components/SearchField'
import { useAppToast } from '@/components/Toast'

import { ecosystemLabel, isKnownEcosystemId } from '@/admin/operatorEcosystems'
import AdminPage from '@/admin/components/AdminPage'
import SiemExportersSection from '@/admin/components/SiemExportersSection'
import AuditIntegrityNotice from '@/admin/components/AuditIntegrityNotice'
import AdminPagination from '@/admin/components/AdminPagination'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import EcosystemChips from '@/admin/components/EcosystemChips'
import RefreshControl from '@/admin/components/RefreshControl'
import TimeRangeControl from '@/admin/components/TimeRangeControl'
import { ListPanel } from '@/admin/components/ListPanel'
import SegmentedFilter from '@/admin/components/SegmentedFilter'
import { KeyValueList, type KeyValueItem } from '@/admin/components/KeyValueList'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import { useListLocale } from '@/admin/components/useListLocale'
import { AuditAction, AuditResult, AuditTarget } from '@/admin/logviews/AuditCells'
import { useAuditActionLabel } from '@/admin/logviews/useAuditActionLabel'
import { parseEcosystemList, parseTimeRange, resolveTimeWindow, serializeEcosystemList, writeTimeRange, type TimePreset, type TimeRangeValue } from '@/admin/listFilters'
import { adminApi } from '@/lib/api'
import { formatTime } from '@/lib/utils'
import { formatBytes, formatCount, formatLatency } from '@/lib/numberFormat'
import { getApiError } from '@/lib/apiError'
import { downloadBlob } from '@/lib/download'
import type { AuditLog, AuditLogQuery } from '@/lib/adminApi.types'

import { HttpStatus } from './logsWorkspace'

/** Rows per page, the same on every Admin list. */
const PAGE_SIZE = 20

/** The audit log opens on the last day. */
const DEFAULT_RANGE: TimePreset = '24h'

function parsePage(value: string | null): number {
  if (value === null || !/^[1-9]\d*$/.test(value)) return 1
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : 1
}

function canonicalizeSearchParams(current: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(current)
  const packageName = current.get('package')?.trim() ?? ''
  if (packageName) next.set('package', packageName)
  else next.delete('package')

  const ecosystems = serializeEcosystemList(parseEcosystemList(current.get('ecosystem'), id => id === 'admin' || isKnownEcosystemId(id)))
  if (ecosystems) next.set('ecosystem', ecosystems)
  else next.delete('ecosystem')

  const result = current.get('result')
  if (result === 'success' || result === 'error' || result === 'blocked') next.set('result', result)
  else next.delete('result')

  writeTimeRange(next, parseTimeRange(current, DEFAULT_RANGE), DEFAULT_RANGE)

  const page = parsePage(current.get('page'))
  if (page > 1) next.set('page', String(page))
  else next.delete('page')
  return next
}

export default function AuditLogs() {
  const { t, i18n } = useTranslation()
  const toast = useAppToast()
  const [searchParams, setSearchParams] = useSearchParams()
  const serializedSearchParams = searchParams.toString()
  const canonicalSearchParams = canonicalizeSearchParams(searchParams)
  const serializedCanonicalSearchParams = canonicalSearchParams.toString()
  const searchParamsRef = useRef(canonicalSearchParams)
  const appliedSearch = canonicalSearchParams.get('package') ?? ''
  const ecosystems = parseEcosystemList(canonicalSearchParams.get('ecosystem'), id => id === 'admin' || isKnownEcosystemId(id))
  const resultFilter = canonicalSearchParams.get('result') ?? 'all'
  const timeRange = parseTimeRange(canonicalSearchParams, DEFAULT_RANGE)
  // Presets count back from this moment; refreshing moves it to now.
  const [anchor, setAnchor] = useState(() => Date.now())
  const page = parsePage(canonicalSearchParams.get('page'))
  const [search, setSearch] = useState(appliedSearch)
  const [selectedEvent, setSelectedEvent] = useState<AuditLog | null>(null)
  const deliveryView = searchParams.get('view') === 'delivery'
  function setView(delivery: boolean) {
    setSearchParams(current => { const next = new URLSearchParams(current); if (delivery) next.set('view', 'delivery'); else next.delete('view'); return next })
  }


  useEffect(() => {
    const next = new URLSearchParams(serializedCanonicalSearchParams)
    searchParamsRef.current = next
    if (serializedSearchParams !== serializedCanonicalSearchParams) {
      setSearchParams(next, { replace: true })
    }
  }, [serializedCanonicalSearchParams, serializedSearchParams, setSearchParams])

  useEffect(() => {
    setSearch(appliedSearch)
  }, [appliedSearch])

  function buildParams(): AuditLogQuery {
    const timeWindow = resolveTimeWindow(timeRange, anchor)
    const params: AuditLogQuery = { page, page_size: PAGE_SIZE, ...timeWindow }
    if (appliedSearch) params.package = appliedSearch
    const ecosystemFilter = serializeEcosystemList(ecosystems)
    if (ecosystemFilter) params.ecosystem = ecosystemFilter
    if (resultFilter === 'success') params.result = 'success'
    if (resultFilter === 'error') params.result = 'error'
    if (resultFilter === 'blocked') params.result = 'blocked'
    return params
  }

  const { data, error, isPending, isError, isSuccess, isFetching, dataUpdatedAt, isRefetchError, refetch } = useQuery({
    queryKey: ['admin', 'audit-logs', buildParams()],
    queryFn: async ({ signal }) => {
      const appliedParams = buildParams()
      const response = await adminApi.listAuditLogs(appliedParams, { signal })
      return { ...response, appliedParams }
    },
    retry: false,
  })

  const items = data?.data.items ?? []
  const total = data?.data.total ?? 0
  const apiError = getApiError(error)
  const errorMessage = apiError.status === 403 ? t('common.permissionDenied') : apiError.message

  const exportMutation = useMutation({
    mutationFn: () => adminApi.exportAuditLogs(data?.appliedParams ?? buildParams()),
    onSuccess: (response) => {
      const filename = `depsilo-audit-${new Date().toISOString().slice(0, 10)}.csv`
      downloadBlob(new Blob([response.data]), filename)
      toast.show({ tone: 'success', message: t('audit.exportSuccess', { filename }) })
    },
    onError: (mutationError) => {
      toast.show({ tone: 'danger', message: t('audit.exportFailed', { reason: getApiError(mutationError).message }) })
    },
  })

  function updateParams(mutator: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(searchParamsRef.current)
    mutator(next)
    next.delete('page')
    searchParamsRef.current = next
    setSearchParams(next)
  }

  function handleSearch() {
    updateParams((next) => {
      const normalized = search.trim()
      if (normalized) next.set('package', normalized)
      else next.delete('package')
    })
  }

  function clearFilters() {
    setSearch('')
    updateParams((next) => {
      next.delete('package')
      next.delete('ecosystem')
      next.delete('result')
      next.delete('range')
    })
  }

  function setPage(nextPage: number) {
    const next = new URLSearchParams(searchParamsRef.current)
    if (nextPage <= 1) next.delete('page')
    else next.set('page', String(nextPage))
    searchParamsRef.current = next
    setSearchParams(next)
  }

  function refreshRecords() {
    // A relative window moves to now (a new query); a fixed one refetches.
    if (timeRange.preset !== 'custom' && timeRange.preset !== 'all') setAnchor(Date.now())
    else void refetch()
  }

  function setEcosystems(ids: string[]) {
    updateParams((next) => {
      const value = serializeEcosystemList(ids)
      if (value) next.set('ecosystem', value)
      else next.delete('ecosystem')
    })
  }

  function setTimeRange(value: TimeRangeValue) {
    setAnchor(Date.now())
    updateParams((next) => writeTimeRange(next, value, DEFAULT_RANGE))
  }

  const hasFilters = Boolean(
    appliedSearch || ecosystems.length > 0 || resultFilter !== 'all' || timeRange.preset !== DEFAULT_RANGE,
  )

  const actionLabel = useAuditActionLabel()
  const locale = useListLocale()
  const resultOptions = [
    { value: 'all', label: t('all') },
    { value: 'success', label: t('audit.success') },
    { value: 'error', label: t('audit.error') },
    { value: 'blocked', label: t('quarantine.action.blocked') },
  ] as const
  function setResult(value: string) {
    updateParams((next) => {
      if (value === 'all') next.delete('result')
      else next.set('result', value)
    })
  }

  let body: ReactNode
  if (isPending) {
    body = <PanelLoading rows={10} head />
  } else if (isError && !data) {
    body = <PanelError message={errorMessage} onRetry={refreshRecords} />
  } else if (items.length === 0) {
    body = (
      <PanelEmpty
        className="min-h-40"
        icon="receipt_long"
        title={hasFilters ? t('logs.noMatches') : t('audit.noLogs')}
        hint={hasFilters ? t('logs.noMatchesHint') : t('audit.noLogsHint')}
      />
    )
  } else {
    body = <>
      <ul aria-label={t('audit.table')} data-audit-mobile-list className="admin-rows lw-rows sm:hidden">
        {items.map(row => (
          <li key={row.id} className="lw-prow">
            <div className="lw-prow-main">
              <div className="lw-row-head"><AuditTarget row={row} /><AuditResult value={row.cache_result} /></div>
              <p className="lw-row-facts">
                <time dateTime={row.created_at} title={row.created_at}>{formatTime(row.created_at)}</time>
                <span className="min-w-0 truncate">{actionLabel(row.action)}</span>
              </p>
            </div>
            <Button variant="ghost" size="icon-xs" aria-label={t('audit.viewDetails')} onClick={() => setSelectedEvent(row)}><Icon name="chevron_right" size="sm" /></Button>
          </li>
        ))}
      </ul>
      <div className="hidden sm:block">
      <TableContainer label={t('audit.table')} minWidth={1040} className="admin-scroll-region">
        <Table className="lw-table">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('audit.time')}</TableHead>
              <TableHead scope="col">{t('audit.result')}</TableHead>
              <TableHead scope="col">{t('upstreamUpdates.package')}</TableHead>
              <TableHead scope="col">{t('audit.version')}</TableHead>
              <TableHead scope="col">{t('audit.action')}</TableHead>
              <TableHead scope="col">{t('audit.actor')}</TableHead>
              <TableHead scope="col">{t('audit.clientIp')}</TableHead>
              <TableHead scope="col" className="lw-act"><span className="sr-only">{t('audit.eventDetails')}</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((row: AuditLog) => (
              <TableRow key={row.id} data-audit-id={row.id}>
                <TableCell rowHeader className="lw-time">
                  <time dateTime={row.created_at} title={row.created_at}>{formatTime(row.created_at)}</time>
                </TableCell>
                <TableCell><AuditResult value={row.cache_result} /></TableCell>
                <TableCell className="max-w-[320px]"><AuditTarget row={row} /></TableCell>
                <TableCell className="max-w-[180px]">{row.version ? <span className="lw-mono lw-truncate" title={row.version}>{row.version}</span> : <span className="lw-ph">—</span>}</TableCell>
                <TableCell className="max-w-[320px]"><AuditAction action={row.action} /></TableCell>
                <TableCell className="max-w-[240px]">{row.user_agent ? <span className="lw-truncate" title={row.user_agent}>{row.user_agent}</span> : <span className="lw-ph">—</span>}</TableCell>
                <TableCell>{row.client_ip ? <span className="lw-mono">{row.client_ip}</span> : <span className="lw-ph">—</span>}</TableCell>
                <TableCell className="lw-act">
                  <Button variant="ghost" size="icon-xs" aria-label={t('audit.viewDetails')} onClick={() => setSelectedEvent(row)}><Icon name="chevron_right" size="sm" /></Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      </div>
    </>
  }

  const selected = selectedEvent
  const detailItems: KeyValueItem[] = selected ? [
    { id: 'time', label: t('audit.time'), value: <span className="tabular-nums">{new Date(selected.created_at).toLocaleString(i18n.language)}</span> },
    { id: 'result', label: t('audit.result'), value: <AuditResult value={selected.cache_result} /> },
    { id: 'package', label: t('audit.packageName'), value: selected.package_name || '—' },
    { id: 'version', label: t('audit.version'), value: selected.version || '—', mono: Boolean(selected.version) },
    { id: 'ecosystem', label: t('audit.ecosystem'), value: selected.ecosystem === 'admin' ? t('audit.management') : ecosystemLabel(selected.ecosystem) },
    { id: 'action', label: t('audit.action'), value: <AuditAction action={selected.action} /> },
    { id: 'actor', label: t('audit.actor'), value: selected.user_agent || '—' },
    { id: 'client', label: t('audit.clientIp'), value: selected.client_ip || '—', mono: Boolean(selected.client_ip) },
    { id: 'upstream', label: t('logs.upstream'), value: selected.upstream_url || '—', mono: Boolean(selected.upstream_url) },
    { id: 'status', label: t('logs.status'), value: selected.status_code ? <HttpStatus code={selected.status_code} blockedTitle={t('quarantine.action.blocked')} failedTitle={t('logs.statusFailed')} /> : '—' },
    { id: 'latency', label: t('audit.latency'), value: <span className="tabular-nums">{formatLatency(selected.latency_ms, locale)}</span> },
    { id: 'bytes', label: t('audit.bytes'), value: <span className="tabular-nums">{formatBytes(selected.bytes_sent, locale)}</span> },
  ] : []

  return (
    <AdminPage
      description={t('audit.subtitle')}
      actions={<>
        {!deliveryView && <RefreshControl updatedAt={dataUpdatedAt} fetching={isFetching} onRefresh={refreshRecords} />}
        <Button variant="outline" size="sm" onClick={() => setView(!deliveryView)}>{t(deliveryView ? 'audit.records' : 'audit.delivery')}</Button>
        {!deliveryView && (
          <Tooltip>
            <TooltipTrigger render={
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-busy={exportMutation.isPending || undefined}
                disabled={exportMutation.isPending || !data || isFetching}
                onClick={() => exportMutation.mutate()}
              />
            }>
              <Icon name="download" size="sm" />
              {exportMutation.isPending ? t('audit.exporting') : t('audit.exportCsv')}
            </TooltipTrigger>
            <TooltipContent className="max-w-[280px]">{t('audit.exportScope')}</TooltipContent>
          </Tooltip>
        )}
      </>}
    >
      {deliveryView ? <SiemExportersSection /> : <div className="space-y-3">
        <AuditIntegrityNotice />
        <ListPanel
          label={t('nav.auditLogs')}
          className="lw-panel"
          data-audit-logs
          toolbar={(
            <form data-admin-filters onSubmit={(event) => { event.preventDefault(); handleSearch() }}>
              <SearchField
                className="admin-list-search"
                aria-label={t('audit.searchLabel')}
                placeholder={t('audit.searchPlaceholder')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <SegmentedFilter label={t('audit.result')} value={resultFilter} options={resultOptions} onChange={setResult} itemHook="data-result-filter" />
              <TimeRangeControl value={timeRange} onChange={setTimeRange} />
              <Button type="submit" variant="outline" size="sm">{t('search')}</Button>
              {hasFilters && (
                <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>{t('audit.clearFilters')}</Button>
              )}
            </form>
          )}
          count={data ? t('audit.count', { formatted: formatCount(total, locale) }) : undefined}
          subbar={(
            <EcosystemChips
              counts={data?.data.ecosystems}
              selected={ecosystems}
              onChange={setEcosystems}
              labelFor={id => (id === 'admin' ? t('audit.management') : undefined)}
            />
          )}
          notice={data && isRefetchError ? <StaleDataNotice onRefresh={() => { void refetch() }} /> : undefined}
          footer={<AdminPagination page={page} pageSize={PAGE_SIZE} total={total} ready={isSuccess && !isFetching} onPageChange={setPage} />}
        >
          {body}
        </ListPanel>
      </div>}
      <Sheet open={selectedEvent !== null} onOpenChange={open => { if (!open) setSelectedEvent(null) }}>
        <SheetContent className="w-[min(480px,100vw)] gap-0">
          <SheetHeader>
            <SheetTitle>{t('audit.eventDetails')}</SheetTitle>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
            {selected && <KeyValueList layout="pairs" labelWidth="narrow" items={detailItems} aria-label={t('audit.eventDetails')} />}
          </div>
        </SheetContent>
      </Sheet>
    </AdminPage>
  )
}
