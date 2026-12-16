import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import AdminPage from '@/admin/components/AdminPage'
import { AdminGrid } from '@/admin/components/AdminGrid'
import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import { getAdminRouteHref } from '@/admin/routes'
import { HEARTBEAT_WINDOW } from '@/components/Heartbeat'
import { Button } from '@/components/ui/button'
import { statsApi } from '@/lib/api'
import type { StatsLatencySeries } from '@/lib/adminApi.types'
import { useServiceStats } from '@/lib/serviceStats'
import { useSession } from '@/lib/session'
import { upstreamStatus } from '@/lib/upstreamStatus'

import { LastHourPanel } from './LastHourBars'
import StatusControls, { type StatusFilter } from './StatusControls'
import StatusKpis from './StatusKpis'
import UpstreamStatusTable from './UpstreamStatusTable'
import { matchesUpstreamQuery, summarizeQuery, toUpstreamItem } from './upstreamItems'

/**
 * Status (`/monitor`, 服务状态): is Depsilo serving, and is it the service or
 * a mirror when an install is slow. Everyone sees the same page from the
 * anonymous GET /api/v1/stats and GET /api/v1/latency-series; signing in adds
 * only a link to manage upstreams when none is configured.
 */
export default function StatusPage() {
  const { t, i18n } = useTranslation()
  const session = useSession()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('all')
  const statsQuery = useServiceStats()
  const stats = statsQuery.data
  const latencyQuery = useQuery<StatsLatencySeries>({
    queryKey: ['latency-series'],
    queryFn: async ({ signal }) => (await statsApi.getLatencySeries({ signal })).data,
    enabled: statsQuery.isSuccess && (stats?.upstreams.length ?? 0) > 0,
    refetchInterval: 60_000,
    retry: false,
  })

  const locale = i18n.language === 'zh' ? 'zh-CN' : 'en-US'
  const all = (stats?.upstreams ?? []).map(upstream => toUpstreamItem(upstream, latencyQuery.data?.[String(upstream.id)], locale))
  const problems = all.filter(item => upstreamStatus(item) === 'degraded' || upstreamStatus(item) === 'failed').length
  // The count can drop to zero between polls; the filter is then inert
  // rather than leaving an empty list.
  const filtering = filter === 'problems' && problems > 0
  const q = query.trim().toLowerCase()
  const matched = q ? all.filter(item => matchesUpstreamQuery(item, q)) : all
  const visible = filtering ? matched.filter(item => upstreamStatus(item) !== 'healthy' && upstreamStatus(item) !== 'unknown') : matched
  const summarized = summarizeQuery(query.trim())
  const unavailable = statsQuery.isError && !stats

  return (
    <AdminPage
      actions={(
        <StatusControls
          query={query}
          onQuery={setQuery}
          filter={filtering ? 'problems' : 'all'}
          onFilter={setFilter}
          total={all.length}
          problems={problems}
          unavailable={unavailable}
          updatedAt={statsQuery.dataUpdatedAt}
        />
      )}
    >
      <div className="flex flex-col gap-3">
        {statsQuery.isRefetchError && stats && (
          <Notice tone="warning" data-status-refresh-error action={<Button type="button" variant="outline" size="sm" onClick={() => void statsQuery.refetch()}>{t('common.retry')}</Button>}>
            {t('status.refreshUnavailable')}
          </Notice>
        )}
        {all.length > 0 && latencyQuery.isError && (
          <Notice tone="warning" data-status-history-error action={<Button type="button" variant="outline" size="sm" onClick={() => void latencyQuery.refetch()}>{t('common.retry')}</Button>}>
            {t('status.historyUnavailable')}
          </Notice>
        )}
        <StatusKpis stats={stats} upstreams={all} pending={statsQuery.isPending} unavailable={unavailable} />
        <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {q
            ? visible.length === 0 ? t('status.noMatch', { q: summarized }) : t('status.searchResults', { count: visible.length })
            : filtering ? t('status.onlyProblemsShown', { count: visible.length }) : ''}
        </p>
        <AdminGrid layout="main-side">
          <AdminPanel
            title={t('status.table.title')}
            chip={stats ? <PanelChip>{visible.length === all.length ? all.length : `${visible.length} / ${all.length}`}</PanelChip> : undefined}
            extra={<span className="st-updated st-panel-note">{t('status.historyWindow', { count: HEARTBEAT_WINDOW })}</span>}
            flush
            data-status-upstreams
            aria-busy={statsQuery.isPending || undefined}
          >
            {statsQuery.isPending ? (
              <>
                <span className="sr-only">{t('status.loading')}</span>
                <PanelLoading rows={8} head />
              </>
            ) : unavailable ? (
              <PanelError message={t('status.loadError')} onRetry={() => void statsQuery.refetch()} />
            ) : all.length === 0 ? (
              <PanelEmpty
                icon="dns"
                title={t('status.noUpstreams')}
                hint={t('status.noUpstreamsHint')}
                action={session.state === 'signed-in' ? (
                  <Button variant="outline" size="sm" render={<Link to={getAdminRouteHref('upstreams')} />} nativeButton={false} role="link">
                    {t('status.configureUpstreams')}
                  </Button>
                ) : undefined}
              />
            ) : visible.length === 0 ? (
              <PanelEmpty icon="search" title={t('status.noMatch', { q: summarized })} hint={t('status.noMatchHint')} />
            ) : (
              <UpstreamStatusTable items={visible} all={all} />
            )}
          </AdminPanel>
          <div className="flex flex-col gap-3" data-grid-align="start">
            <LastHourPanel stats={stats} pending={statsQuery.isPending} failed={statsQuery.isError} onRetry={() => void statsQuery.refetch()} />
            <AdminPanel title={t('status.legend.title')}>
              <div className="st-legend">
                <p>{t('status.legend.service')}</p>
                <p>{t('status.historyLegend')}</p>
              </div>
            </AdminPanel>
          </div>
        </AdminGrid>
      </div>
    </AdminPage>
  )
}
