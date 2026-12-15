import type { ReactNode } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'

import { TableContainer, Table, TableCaption, TableHeader, TableRow, TableHead, TableBody, TableCell } from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import Icon from '@/components/Icon'
import SearchField from '@/components/SearchField'

import { isKnownEcosystemId } from '@/admin/operatorEcosystems'
import AdminPage from '@/admin/components/AdminPage'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import EcosystemChips from '@/admin/components/EcosystemChips'
import TimeRangeControl from '@/admin/components/TimeRangeControl'
import { ListPanel } from '@/admin/components/ListPanel'
import SegmentedFilter from '@/admin/components/SegmentedFilter'
import { UpstreamUpdatePhoneList } from '@/admin/logviews/UpstreamUpdatePhoneList'
import { useUpstreamUpdateCells } from '@/admin/logviews/useUpstreamUpdateCells'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import { parseEcosystemList, parseTimeRange, resolveTimeWindow, serializeEcosystemList, writeTimeRange, type TimePreset, type TimeRangeValue } from '@/admin/listFilters'
import { formatTime as formatClock } from '@/lib/utils'
import { formatCount } from '@/lib/numberFormat'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'
import {
  type AdminUpstreamUpdateQuery,
  type UpstreamUpdateResult,
} from '@/lib/adminApi.types'

type ResultFilter = 'all' | UpstreamUpdateResult

/** Refresh records open on everything kept, as before. */
const DEFAULT_RANGE: TimePreset = 'all'

const updateResults: UpstreamUpdateResult[] = ['error', 'updated', 'unchanged']

function isUpdateResult(value: string | null): value is UpstreamUpdateResult {
  return value !== null && updateResults.includes(value as UpstreamUpdateResult)
}


export default function UpstreamUpdates() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const searchParamsRef = useRef(searchParams)
  const serializedSearchParams = searchParams.toString()

  const packageFilter = searchParams.get('package')?.trim() ?? ''
  const ecosystems = parseEcosystemList(searchParams.get('ecosystem'), id => isKnownEcosystemId(id))
  const ecosystemFilter = serializeEcosystemList(ecosystems) ?? 'all'
  const timeRange = parseTimeRange(searchParams, DEFAULT_RANGE)
  // Presets count back from this moment; a manual refresh moves it to now.
  const [anchor, setAnchor] = useState(() => Date.now())
  // The list polls every 30 s for new events, so a preset stays open-ended.
  const timeWindow = resolveTimeWindow(timeRange, anchor, { openEnd: true })
  const requestedResult = searchParams.get('result')
  const resultFilter: ResultFilter = isUpdateResult(requestedResult)
    ? requestedResult
    : 'all'
  const [packageDraft, setPackageDraft] = useState(packageFilter)
  const [manualRefreshing, setManualRefreshing] = useState(false)
  const [manualRefreshError, setManualRefreshError] = useState(false)

  useEffect(() => {
    searchParamsRef.current = new URLSearchParams(serializedSearchParams)
  }, [serializedSearchParams])

  useEffect(() => {
    setPackageDraft(packageFilter)
    setManualRefreshError(false)
  }, [ecosystemFilter, packageFilter, resultFilter])

  const filterQuery = useMemo<AdminUpstreamUpdateQuery>(() => {
    // Twenty a page like the other Admin lists; "Load more" appends the next.
    const params: AdminUpstreamUpdateQuery = { limit: 20 }
    if (packageFilter) params.package = packageFilter
    if (ecosystemFilter !== 'all') params.ecosystem = ecosystemFilter
    if (resultFilter !== 'all') params.result = resultFilter
    if (timeWindow.start) params.start = timeWindow.start
    if (timeWindow.end) params.end = timeWindow.end
    return params
  }, [ecosystemFilter, packageFilter, resultFilter, timeWindow.start, timeWindow.end])

  const queryKey = ['admin', 'upstream-updates', filterQuery] as const
  const query = useInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => (
      await adminApi.listUpstreamUpdates({
        ...filterQuery,
        cursor: pageParam ?? undefined,
      }, { signal })
    ).data,
    initialPageParam: null as string | null,
    getNextPageParam: lastPage => lastPage.next_cursor || undefined,
    refetchInterval: currentQuery => (
      (currentQuery.state.data?.pages.length ?? 0) > 1 ? false : 30000
    ),
    retry: false,
  })

  const events = useMemo(
    () => query.data?.pages.flatMap(page => page.items) ?? [],
    [query.data],
  )
  const loadedChecks = useMemo(
    () => events.reduce((sum, event) => sum + event.occurrence_count, 0),
    [events],
  )
  const total = query.data?.pages[0]?.total ?? 0
  const pageCount = query.data?.pages.length ?? 0
  const autoRefreshPaused = pageCount > 1
  const backgroundRefreshing = manualRefreshing || (
    query.isFetching
    && !query.isFetchingNextPage
    && !query.isPending
  )
  const hasFilters = Boolean(packageFilter)
    || ecosystemFilter !== 'all'
    || resultFilter !== 'all'
    || timeRange.preset !== DEFAULT_RANGE
  const apiError = getApiError(query.error)
  const errorMessage = apiError.status === 403
    ? t('common.permissionDenied')
    : t('upstreamUpdates.loadError')

  const cells = useUpstreamUpdateCells()
  const numberLocale = cells.locale

  // Like the result filter, a chip or range change also applies the package
  // text being typed, which the filter-change effect would otherwise reset.
  function updateParams(mutator: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(searchParamsRef.current)
    const normalizedPackage = packageDraft.trim()
    if (normalizedPackage) next.set('package', normalizedPackage)
    else next.delete('package')
    mutator(next)
    next.delete('cursor')
    searchParamsRef.current = next
    setSearchParams(next, { replace: true })
  }

  function setEcosystems(ids: string[]) {
    updateParams(next => {
      const value = serializeEcosystemList(ids)
      if (value) next.set('ecosystem', value)
      else next.delete('ecosystem')
    })
  }

  function setTimeRange(value: TimeRangeValue) {
    setAnchor(Date.now())
    updateParams(next => writeTimeRange(next, value, DEFAULT_RANGE))
  }

  function updateFilter(name: 'result', value: string) {
    const normalizedPackage = packageDraft.trim()
    const next = new URLSearchParams(searchParamsRef.current)
    if (normalizedPackage) next.set('package', normalizedPackage)
    else next.delete('package')
    if (value === 'all') next.delete(name)
    else next.set(name, value)
    next.delete('cursor')
    searchParamsRef.current = next
    setSearchParams(next, { replace: true })
  }

  function applyPackageFilter() {
    const normalized = packageDraft.trim()
    const next = new URLSearchParams(searchParamsRef.current)
    if (normalized) next.set('package', normalized)
    else next.delete('package')
    next.delete('cursor')
    searchParamsRef.current = next
    setSearchParams(next, { replace: true })
  }

  function clearFilters() {
    setPackageDraft('')
    const next = new URLSearchParams(searchParamsRef.current)
    next.delete('package')
    next.delete('ecosystem')
    next.delete('result')
    writeTimeRange(next, { preset: DEFAULT_RANGE }, DEFAULT_RANGE)
    next.delete('cursor')
    searchParamsRef.current = next
    setSearchParams(next, { replace: true })
  }

  async function refreshLatest() {
    // A relative window moves to now, which is a new first page.
    if (timeRange.preset !== 'custom' && timeRange.preset !== 'all') {
      setManualRefreshError(false)
      setAnchor(Date.now())
      return
    }
    if (!autoRefreshPaused) {
      setManualRefreshError(false)
      await query.refetch()
      return
    }
    setManualRefreshing(true)
    setManualRefreshError(false)
    try {
      const { data: latestPage } = await adminApi.listUpstreamUpdates(filterQuery)
      queryClient.setQueryData(queryKey, {
        pages: [latestPage],
        pageParams: [null],
      })
    } catch {
      setManualRefreshError(true)
    } finally {
      setManualRefreshing(false)
    }
  }

  const summaryStatus = backgroundRefreshing
    ? t('upstreamUpdates.refreshing')
    : autoRefreshPaused
      ? t('upstreamUpdates.autoRefreshPaused')
      : t('upstreamUpdates.autoRefreshActive')

  let body: ReactNode
  if (query.isPending) {
    body = <PanelLoading rows={8} head />
  } else if (query.isError && !query.data) {
    body = <PanelError message={errorMessage} onRetry={() => { void query.refetch() }} />
  } else if (events.length === 0) {
    body = (
      <PanelEmpty
        className="min-h-40"
        icon={hasFilters ? 'search' : 'history'}
        title={hasFilters ? t('upstreamUpdates.noMatches') : t('upstreamUpdates.emptyTitle')}
        hint={hasFilters ? t('upstreamUpdates.noMatchesHint') : t('upstreamUpdates.emptyHint')}
        action={hasFilters ? (
          <Button type="button" variant="outline" size="sm" onClick={clearFilters}>{t('upstreamUpdates.clearFilters')}</Button>
        ) : undefined}
      />
    )
  } else {
    body = <>
      <UpstreamUpdatePhoneList events={events} cells={cells} />
      <div className="hidden md:block">
        <TableContainer label={t('upstreamUpdates.tableLabel')} minWidth={860} className="admin-scroll-region">
          <Table data-upstream-update-table className="lw-table">
            <TableCaption className="sr-only">{t('upstreamUpdates.tableLabel')}</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('upstreamUpdates.time')}</TableHead>
                <TableHead scope="col">{t('upstreamUpdates.source')}</TableHead>
                <TableHead scope="col">{t('upstreamUpdates.package')}</TableHead>
                <TableHead scope="col">{t('upstreamUpdates.outcome')}</TableHead>
                <TableHead scope="col" numeric>{t('upstreamUpdates.latestLatency')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map(event => (
                <TableRow key={event.id}>
                  <TableCell rowHeader className="w-[1%]">{cells.observation(event)}</TableCell>
                  <TableCell className="max-w-[240px]">{cells.source(event)}</TableCell>
                  <TableCell className="max-w-[300px]">{cells.packageLink(event, 'block')}</TableCell>
                  <TableCell className="lw-wrap min-w-[240px]">
                    <div className="flex min-w-0 items-baseline gap-x-3 gap-y-0.5 max-lg:flex-col">
                      {cells.outcome(event)}
                      <span className="min-w-0 text-muted-foreground">{cells.detail(event)}</span>
                    </div>
                  </TableCell>
                  <TableCell numeric>{cells.latency(event)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </div>
    </>
  }

  const showNextPage = events.length > 0 && (query.hasNextPage || query.isFetchNextPageError)
  return (
    <AdminPage
      description={t('upstreamUpdates.subtitle')}
      actions={(<>
        {query.dataUpdatedAt > 0 && (
          <span className="text-[12px] leading-[18px] tabular-nums text-muted-foreground" data-refresh-updated>
            {t('filters.updatedAt', { time: formatClock(new Date(query.dataUpdatedAt).toISOString(), 'time') })}
          </span>
        )}
        {query.data && (
          <span className="text-[12px] leading-[18px] text-muted-foreground" data-upstream-updates-status role="status" aria-live="polite" aria-atomic="true">
            {summaryStatus}
          </span>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-busy={backgroundRefreshing || undefined}
          disabled={query.isPending || query.isFetching || manualRefreshing}
          onClick={() => { void refreshLatest() }}
        >
          <Icon name="refresh" size="sm" className={backgroundRefreshing ? 'animate-spin motion-reduce:animate-none' : ''} />
          {autoRefreshPaused
            ? t('upstreamUpdates.backToLatest')
            : backgroundRefreshing
              ? t('upstreamUpdates.refreshing')
              : t('upstreamUpdates.refresh')}
        </Button>
      </>)}
    >
      <ListPanel
        label={t('nav.upstreamUpdates')}
        className="lw-panel"
        toolbar={(
          <form
            role="search"
            aria-label={t('upstreamUpdates.filtersLabel')}
            data-upstream-updates-toolbar
            onSubmit={(event) => {
              event.preventDefault()
              applyPackageFilter()
            }}
          >
            <SearchField
              className="admin-list-search"
              type="text"
              aria-label={t('upstreamUpdates.searchLabel')}
              placeholder={t('upstreamUpdates.searchPlaceholder')}
              value={packageDraft}
              onChange={event => setPackageDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  setPackageDraft('')
                  event.currentTarget.blur()
                }
              }}
            />
            <SegmentedFilter
              label={t('upstreamUpdates.filterResult')}
              value={resultFilter}
              options={[
                { value: 'all', label: t('all') },
                ...(['updated', 'unchanged', 'error'] as const).map(result => ({ value: result, label: cells.resultLabels[result] })),
              ]}
              onChange={value => updateFilter('result', value)}
              itemHook="data-result-filter"
            />
            <TimeRangeControl value={timeRange} onChange={setTimeRange} />
            <Button type="submit" variant="outline" size="sm">{t('search')}</Button>
            {hasFilters && (
              <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>{t('upstreamUpdates.clearFilters')}</Button>
            )}
          </form>
        )}
        count={query.data ? (
          <span data-upstream-updates-summary>
            {t('upstreamUpdates.loadedSummary', {
              loaded: formatCount(events.length, numberLocale),
              total: formatCount(total, numberLocale),
              checks: formatCount(loadedChecks, numberLocale),
            })}
          </span>
        ) : undefined}
        subbar={<EcosystemChips counts={query.data?.pages[0]?.ecosystems} selected={ecosystems} onChange={setEcosystems} />}
        notice={query.data && (manualRefreshError || (query.isRefetchError && !query.isFetchNextPageError)) ? (
          <div role="alert">
            <StaleDataNotice
              message={t('upstreamUpdates.staleNotice')}
              refreshing={backgroundRefreshing}
              onRefresh={refreshLatest}
            />
          </div>
        ) : undefined}
        footer={showNextPage ? (
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-center gap-x-3 gap-y-2">
            {query.isFetchNextPageError && (
              <Notice tone="danger" variant="line" className="min-w-0 flex-1">{t('upstreamUpdates.nextPageError')}</Notice>
            )}
            {query.hasNextPage && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={query.isFetchingNextPage}
                aria-busy={query.isFetchingNextPage || undefined}
                onClick={() => { void query.fetchNextPage() }}
              >
                {query.isFetchingNextPage ? t('upstreamUpdates.loadingMore') : t('upstreamUpdates.loadMore')}
              </Button>
            )}
          </div>
        ) : undefined}
      >
        {body}
      </ListPanel>
    </AdminPage>
  )
}
