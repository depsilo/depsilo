import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router'

import { TableContainer, Table, TableHeader, TableRow, TableHead, TableBody } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import Icon from '@/components/Icon'
import SearchField from '@/components/SearchField'
import { useAppToast } from '@/components/Toast'

import { getAdminRouteHref } from '@/admin/routes'
import { isKnownEcosystemId } from '@/admin/operatorEcosystems'
import AdminPage from '@/admin/components/AdminPage'
import AdminPagination from '@/admin/components/AdminPagination'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import EcosystemChips from '@/admin/components/EcosystemChips'
import RefreshControl from '@/admin/components/RefreshControl'
import TimeRangeControl from '@/admin/components/TimeRangeControl'
import { ListPanel } from '@/admin/components/ListPanel'
import SegmentedFilter from '@/admin/components/SegmentedFilter'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import { useListLocale } from '@/admin/components/useListLocale'
import { AccessLogPhoneRow, AccessLogRow } from '@/admin/logviews/AccessLogRows'
import { DiagnosticDetail } from '@/admin/logviews/DiagnosticDetail'
import { parseEcosystemList, parseTimeRange, resolveTimeWindow, serializeEcosystemList, writeTimeRange, type TimePreset, type TimeRangeValue } from '@/admin/listFilters'
import { adminApi } from '@/lib/api'
import { formatCount } from '@/lib/numberFormat'
import { getApiError } from '@/lib/apiError'
import { downloadBlob } from '@/lib/download'
import { copyText } from '@/lib/clipboard'
import type { AccessLog, AccessLogDetail, AccessLogQuery } from '@/lib/adminApi.types'

/** Rows per page: short enough to scan without scrolling far. */
const PAGE_SIZE = 20

/** Access logs open on everything Depsilo still holds, as before. */
const DEFAULT_RANGE: TimePreset = 'all'

function parsePage(value: string | null): number {
  if (value === null || !/^[1-9]\d*$/.test(value)) return 1
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : 1
}

function parseDetailId(value: string | null): number | null {
  if (value === null || !/^[1-9]\d*$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function canonicalizeSearchParams(current: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(current)
  const packageName = current.get('package')?.trim() ?? ''
  if (packageName) next.set('package', packageName)
  else next.delete('package')

  const ecosystems = serializeEcosystemList(parseEcosystemList(current.get('ecosystem'), id => isKnownEcosystemId(id)))
  if (ecosystems) next.set('ecosystem', ecosystems)
  else next.delete('ecosystem')
  writeTimeRange(next, parseTimeRange(current, DEFAULT_RANGE), DEFAULT_RANGE)

  const result = current.get('result')
  if (result === 'hit' || result === 'miss' || result === 'unknown') next.set('result', result)
  else next.delete('result')

  const page = parsePage(current.get('page'))
  if (page > 1) next.set('page', String(page))
  else next.delete('page')
  const detail = parseDetailId(current.get('detail'))
  if (detail !== null) next.set('detail', String(detail))
  else next.delete('detail')
  return next
}

export default function AccessLogs() {
  const { t } = useTranslation()
  const locale = useListLocale()
  const toast = useAppToast()
  const [searchParams, setSearchParams] = useSearchParams()
  const serializedSearchParams = searchParams.toString()
  const canonicalSearchParams = canonicalizeSearchParams(searchParams)
  const serializedCanonicalSearchParams = canonicalSearchParams.toString()
  const searchParamsRef = useRef(canonicalSearchParams)
  const appliedSearch = canonicalSearchParams.get('package') ?? ''
  const ecosystems = parseEcosystemList(canonicalSearchParams.get('ecosystem'), id => isKnownEcosystemId(id))
  const timeRange = parseTimeRange(canonicalSearchParams, DEFAULT_RANGE)
  // Presets count back from this moment; refreshing moves it to now.
  const [anchor, setAnchor] = useState(() => Date.now())
  const timeWindow = resolveTimeWindow(timeRange, anchor)
  const hitFilter = canonicalSearchParams.get('result') ?? 'all'
  const page = parsePage(canonicalSearchParams.get('page'))
  const [search, setSearch] = useState(appliedSearch)
  const detailId = parseDetailId(canonicalSearchParams.get('detail'))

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

  const params: AccessLogQuery = { page, page_size: PAGE_SIZE }
  if (appliedSearch) Object.assign(params, { search: appliedSearch })
  const adapterTypes = serializeEcosystemList(ecosystems)
  if (adapterTypes) params.adapter_type = adapterTypes
  if (timeWindow.start) params.start = timeWindow.start
  if (timeWindow.end) params.end = timeWindow.end
  if (hitFilter === 'hit') params.hit = true
  if (hitFilter === 'miss') params.hit = false
  if (hitFilter === 'unknown') params.result = 'unknown'

  const { data, error, isPending, isError, isSuccess, isFetching, dataUpdatedAt, isRefetchError, refetch } = useQuery({
    queryKey: ['admin', 'logs', params],
    queryFn: ({ signal }) => adminApi.listLogs(params, { signal }),
    retry: false,
  })

  const items: AccessLog[] = data?.data.items ?? []
  const total = data?.data.total ?? 0
  const apiError = getApiError(error)
  const errorMessage = apiError.status === 403 ? t('common.permissionDenied') : apiError.message

  const detailQuery = useQuery({
    queryKey: ['admin', 'logs', 'detail', detailId],
    queryFn: ({ signal }) => adminApi.getLogDetail(detailId as number, { signal }),
    enabled: detailId !== null,
    retry: false,
  })

  const exportMutation = useMutation({
    mutationFn: () => adminApi.exportLogs(params),
    onSuccess: (response) => {
      const filename = `depsilo-access-logs-${new Date().toISOString().slice(0, 10)}.csv`
      downloadBlob(new Blob([response.data]), filename)
      toast.show({ tone: 'success', message: t('logs.exportSuccess', { filename }) })
    },
    onError: (mutationError) => {
      toast.show({ tone: 'danger', message: t('logs.exportFailed', { reason: getApiError(mutationError).message }) })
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
      writeTimeRange(next, { preset: DEFAULT_RANGE }, DEFAULT_RANGE)
    })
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

  function refresh() {
    // A relative window moves to now (a new query); a fixed one refetches.
    if (timeRange.preset !== 'custom' && timeRange.preset !== 'all') setAnchor(Date.now())
    else void refetch()
  }

  function setPage(nextPage: number) {
    const next = new URLSearchParams(searchParamsRef.current)
    if (nextPage <= 1) next.delete('page')
    else next.set('page', String(nextPage))
    searchParamsRef.current = next
    setSearchParams(next)
  }

  function setDetailId(nextId: number | null) {
    const next = new URLSearchParams(searchParamsRef.current)
    if (nextId === null) next.delete('detail')
    else next.set('detail', String(nextId))
    searchParamsRef.current = next
    setSearchParams(next)
  }

  async function copyDiagnosticSummary(detail: AccessLogDetail) {
    const summary = [
      `request_id: ${detail.request_id || t('logs.notRecorded')}`,
      `time: ${detail.created_at}`,
      `package: ${detail.package_name || '-'}`,
      `cache: ${detail.cache_result || t('logs.notRecorded')} (${detail.cache_reason || t('logs.notRecorded')})`,
      `policy: ${detail.policy_decision || t('logs.notRecorded')} (${detail.policy_reason || t('logs.notRecorded')})`,
      `delivery: ${detail.delivery_result || t('logs.notRecorded')} (${detail.delivery_reason || t('logs.notRecorded')})`,
      `upstream: ${detail.upstream || '-'}`,
    ].join('\n')
    if (await copyText(summary)) toast.show({ tone: 'success', message: t('logs.summaryCopied') })
    else toast.show({ tone: 'danger', message: t('logs.copyFailed') })
  }

  const hasFilters = Boolean(appliedSearch || ecosystems.length > 0 || hitFilter !== 'all' || timeRange.preset !== DEFAULT_RANGE)
  const resultOptions = [
    { value: 'all', label: t('all') },
    // The filter is the stored cache result (hit=true, hit=false, cache_result=unknown),
    // not the row's outcome word, which a 4xx or 5xx status decides first.
    { value: 'hit', label: t('logs.cacheHit') },
    { value: 'miss', label: t('logs.cacheMiss') },
    { value: 'unknown', label: t('logs.cacheNotRecorded') },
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
    body = <PanelError message={errorMessage} onRetry={() => { void refetch() }} />
  } else if (items.length === 0) {
    body = (
      <PanelEmpty
        className="min-h-40"
        icon="receipt_long"
        title={hasFilters ? t('logs.noMatches') : t('logs.noLogs')}
        hint={hasFilters ? t('logs.noMatchesHint') : t('logs.noLogsHint')}
      />
    )
  } else {
    body = <>
      <ul aria-label={t('logs.table')} data-access-log-mobile-list className="admin-rows lw-rows sm:hidden">
        {items.map(row => <AccessLogPhoneRow key={row.id} row={row} locale={locale} onOpen={() => setDetailId(row.id)} />)}
      </ul>
      <div className="hidden sm:block">
      <TableContainer label={t('logs.table')} minWidth={960} className="admin-scroll-region">
        <Table className="lw-table">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('logs.time')}</TableHead>
              <TableHead scope="col">{t('logs.result')}</TableHead>
              <TableHead scope="col">{t('upstreamUpdates.package')}</TableHead>
              <TableHead scope="col">{t('audit.version')}</TableHead>
              <TableHead scope="col">{t('logs.upstream')}</TableHead>
              <TableHead scope="col" numeric>{t('logs.latency')}</TableHead>
              <TableHead scope="col" numeric>{t('cache.size')}</TableHead>
              <TableHead scope="col" numeric>{t('logs.status')}</TableHead>
              <TableHead scope="col" className="lw-ip">{t('logs.clientIp')}</TableHead>
              <TableHead scope="col" className="lw-act"><span className="sr-only">{t('actions')}</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map(row => <AccessLogRow key={row.id} row={row} locale={locale} onOpen={() => setDetailId(row.id)} />)}
          </TableBody>
        </Table>
      </TableContainer>
      </div>
    </>
  }

  const detail = detailQuery.data?.data
  return (
    <AdminPage
      description={t('logs.subtitle')}
      actions={<>
        <RefreshControl updatedAt={dataUpdatedAt} fetching={isFetching} onRefresh={refresh} />
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-busy={exportMutation.isPending || undefined}
          disabled={exportMutation.isPending}
          onClick={() => exportMutation.mutate()}
        >
          <Icon name="download" size="sm" />
          {exportMutation.isPending ? t('logs.exporting') : t('logs.export')}
        </Button>
      </>}
    >
      <ListPanel
        label={t('nav.accessLogs')}
        data-access-logs
        className="lw-panel"
        toolbar={(
          <form data-admin-filters onSubmit={(event) => { event.preventDefault(); handleSearch() }}>
            <SearchField
              className="admin-list-search"
              aria-label={t('logs.searchLabel')}
              placeholder={t('logs.searchPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <SegmentedFilter label={t('logs.cacheResult')} value={hitFilter} options={resultOptions} onChange={setResult} itemHook="data-result-filter" />
            <TimeRangeControl value={timeRange} onChange={setTimeRange} />
            <Button type="submit" variant="outline" size="sm">{t('search')}</Button>
            {hasFilters && (
              <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>{t('logs.clearFilters')}</Button>
            )}
          </form>
        )}
        count={data ? t('logs.count', { formatted: formatCount(total, locale) }) : undefined}
        subbar={<EcosystemChips counts={data?.data.ecosystems ?? undefined} selected={ecosystems} onChange={setEcosystems} />}
        notice={data && isRefetchError ? <StaleDataNotice onRefresh={() => { void refetch() }} /> : undefined}
        footer={<AdminPagination page={page} pageSize={PAGE_SIZE} total={total} ready={isSuccess && !isFetching} onPageChange={setPage} />}
      >
        {body}
      </ListPanel>

      <Sheet open={detailId !== null} onOpenChange={(open) => { if (!open) setDetailId(null) }} modal>
        <SheetContent side="right" className="w-[min(480px,100vw)] gap-0" finalFocus>
          <SheetTitle className="sr-only">{t('logs.detailTitle')}</SheetTitle>
          <SheetHeader className="flex-row items-center justify-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-[12px] leading-[18px] font-medium text-muted-foreground">{t('logs.detailTitle')}</p>
              <h2 className="text-[16px] leading-6 font-semibold break-words text-foreground">{detail?.package_name || (detailQuery.isPending ? t('logs.loadingDetail') : t('logs.detailTitle'))}</h2>
            </div>
            {detail && <Tooltip>
              <TooltipTrigger render={
                <Button
                  onClick={() => { void copyDiagnosticSummary(detail) }}
                  variant="ghost"
                  size="icon-sm"
                  data-icon-button
                  aria-label={t('logs.copySummary')}
                />
              }>
                <Icon name="content_copy" size="sm" />
              </TooltipTrigger>
              <TooltipContent>{t('logs.copySummary')}</TooltipContent>
            </Tooltip>}
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
            {detailQuery.isPending ? <PanelLoading rows={10} className="-mx-4" /> : detailQuery.isError && !detail ? (
              <PanelError className="px-0" message={getApiError(detailQuery.error).message} onRetry={() => { void detailQuery.refetch() }} />
            ) : detail && <>
              {detailQuery.isRefetchError && <div className="pb-2"><StaleDataNotice onRefresh={() => { void detailQuery.refetch() }} /></div>}
              <DiagnosticDetail detail={detail} locale={locale} />
            </>}
          </div>
          {detail && (
            <SheetFooter className="sm:justify-start">
              <Button variant="outline" size="sm" render={<Link to={`${getAdminRouteHref('auditLogs')}?${new URLSearchParams({ ecosystem: detail.adapter_type, package: detail.package_name, range: '7d' })}`} />} nativeButton={false} role="link">{t('logs.relatedAudit')}</Button>
              {detail.adapter_type !== 'docker' && <Button variant="outline" size="sm" render={<Link to={`${getAdminRouteHref('upstreams')}?${new URLSearchParams({ ecosystem: detail.adapter_type })}`} />} nativeButton={false} role="link">{t('logs.viewUpstreams')}</Button>}
            </SheetFooter>
          )}
        </SheetContent>
      </Sheet>
    </AdminPage>
  )
}
