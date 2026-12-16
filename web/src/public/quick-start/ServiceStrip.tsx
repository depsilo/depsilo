import { useTranslation } from 'react-i18next'

import { PanelLink } from '@/admin/components/AdminPanel'
import { useListLocale } from '@/admin/components/useListLocale'
import { getRouteHref } from '@/admin/routes'
import StatusMark from '@/components/StatusMark'
import { Badge } from '@/components/ui/badge'
import { formatUptimeSeconds } from '@/lib/dashboardOverview'
import { LANGUAGES } from '@/lib/ecosystemData'
import { formatBytes, formatCount, formatPercent } from '@/lib/numberFormat'
import { serviceHealth, useServiceStats } from '@/lib/serviceStats'
import { unreachableByRole } from '@/lib/upstreamGroups'
import { PublicKpiBand, PublicKpiTile } from '@/public/PublicKpi'
import { placePublicKpis } from '@/public/publicKpiLayout'
import { LastHourSpark } from '@/public/status/LastHourBars'
import { lastHourPoints, lastHourTotals } from '@/public/status/lastHour'

/** Phones keep the service, the hour, today's requests and hit rate, and the mirrors. */
const PLACEMENT = placePublicKpis('strip', [
  { id: 'service' },
  { id: 'hour' },
  { id: 'requests' },
  { id: 'hit-rate' },
  { id: 'served', hide: ['s'] },
  { id: 'saved', hide: ['s'] },
  { id: 'cache', hide: ['s'] },
  { id: 'upstreams', span: 2 },
])

interface Props {
  /** Opens an ecosystem's configuration, e.g. from a failing mirror. */
  onOpenEcosystem: (id: string) => void
}

/**
 * Quick Start's service strip: is Depsilo serving, what it served today and
 * in the last hour, what the cache saved, and which mirrors in use are
 * failing (each opens its ecosystem below). It reads only the anonymous
 * GET /api/v1/stats. A standby mirror carries no traffic, so one that cannot
 * be reached is a muted count, not a failing mirror; an isolated instance
 * contacts no mirror at all. While no stats can be read the strip is the
 * service tile alone, with its retry, rather than a row of dashes.
 */
export default function ServiceStrip({ onOpenEcosystem }: Props) {
  const { t } = useTranslation()
  const locale = useListLocale()
  const { data: stats, isPending, isError, refetch } = useServiceStats()
  const unavailable = isError && !stats
  const health = isPending || unavailable ? 'unknown' : serviceHealth(stats)
  const isolated = stats?.service.offline === true
  const upstreams = stats?.upstreams ?? []
  const { inUse: failing, standby } = unreachableByRole(isolated ? [] : upstreams)
  const hour = lastHourPoints(stats)
  const hourTotals = lastHourTotals(hour)
  const count = (value: number | undefined) => formatCount(value, locale)
  const headline = isPending
    ? t('quickstart.status.loading')
    : unavailable
      ? t('quickstart.status.unavailable')
      : health === 'healthy'
        ? t('quickstart.status.serving')
        : health === 'failed' ? t('quickstart.status.offline') : t('quickstart.status.unknown')
  const loading = isPending

  return (
    <PublicKpiBand layout="strip" label={t('quickstart.status.label')} busy={isPending} data-service-strip>
      <PublicKpiTile
        id="service"
        placement={PLACEMENT.service}
        span={unavailable ? 'all' : undefined}
        word
        label={(
          <>
            <span className="pk-label">{t('quickstart.status.service')}</span>
            {isolated && (
              <Badge variant="neutral" data-service-mode="isolated" title={t('quickstart.status.isolatedHint')}>
                {t('quickstart.status.isolated')}
              </Badge>
            )}
          </>
        )}
        value={(
          <>
            <StatusMark kind={health === 'healthy' ? 'live' : health === 'failed' ? 'down' : 'unknown'} />
            <span role="status" className="pk-clip" title={headline}>{headline}</span>
          </>
        )}
        tone={health === 'failed' ? 'danger' : undefined}
        context={unavailable ? (
          <button type="button" className="pk-action" onClick={() => void refetch()}>
            {t('quickstart.status.retry')}
          </button>
        ) : (
          <span className="pk-clip">
            {stats ? t('quickstart.status.uptime', { duration: formatUptimeSeconds(stats.service.uptime_seconds, t) }) : ''}
            {stats && isError ? ` · ${t('quickstart.status.refreshFailed')}` : ''}
          </span>
        )}
      />
      {!unavailable && (
        <>
          <PublicKpiTile
            id="hour"
            placement={PLACEMENT.hour}
            loading={loading}
            data-service-hour={stats ? (hourTotals.requests > 0 ? 'active' : 'idle') : undefined}
            label={<span className="pk-label" title={t('quickstart.status.lastHourHint')}>{t('quickstart.status.lastHour')}</span>}
            value={stats ? (hourTotals.requests > 0 ? count(hourTotals.requests) : t('quickstart.status.noRequests')) : '—'}
            word={Boolean(stats) && hourTotals.requests === 0}
            empty={!stats || hourTotals.requests === 0}
            mark={hourTotals.requests > 0 ? <LastHourSpark points={hour} /> : undefined}
            context={hourTotals.requests > 0 ? t('quickstart.status.lastHourHits', { hits: count(hourTotals.hits) }) : undefined}
          />
          <PublicKpiTile
            id="requests"
            placement={PLACEMENT.requests}
            loading={loading}
            label={<span className="pk-label">{t('quickstart.status.requestsToday')}</span>}
            value={count(stats?.today?.total_requests)}
            empty={!stats?.today}
            context={stats?.today ? t('quickstart.status.todaySplit', { hits: count(stats.today.hit_count), misses: count(stats.today.miss_count) }) : undefined}
          />
          <PublicKpiTile
            id="hit-rate"
            placement={PLACEMENT['hit-rate']}
            loading={loading}
            label={<span className="pk-label">{t('quickstart.status.hitRateToday')}</span>}
            value={stats?.today ? formatPercent(stats.today.hit_rate) : '—'}
            empty={!stats?.today}
            context={stats?.week ? t('quickstart.status.hitRateWeek', { rate: formatPercent(stats.week.hit_rate) }) : undefined}
          />
          <PublicKpiTile
            id="served"
            placement={PLACEMENT.served}
            loading={loading}
            label={<span className="pk-label">{t('quickstart.status.servedToday')}</span>}
            value={formatBytes(stats?.today?.bytes_served, locale)}
            empty={!stats?.today}
            context={stats?.today ? t('quickstart.status.savedToday', { saved: formatBytes(stats.today.bytes_saved, locale) }) : undefined}
          />
          <PublicKpiTile
            id="saved"
            placement={PLACEMENT.saved}
            loading={loading}
            label={<span className="pk-label">{t('quickstart.status.savedWeek')}</span>}
            value={formatBytes(stats?.week?.bytes_saved, locale)}
            empty={!stats?.week}
            context={stats?.week ? t('quickstart.status.weekRequests', { requests: count(stats.week.total_requests) }) : undefined}
          />
          <PublicKpiTile
            id="cache"
            placement={PLACEMENT.cache}
            loading={loading}
            label={<span className="pk-label">{t('quickstart.status.cacheSize')}</span>}
            value={formatBytes(stats?.cache?.total_size_bytes, locale)}
            empty={!stats?.cache}
            context={stats?.cache ? t('quickstart.status.cacheFiles', { files: count(stats.cache.total_files) }) : undefined}
          />
          <PublicKpiTile
            id="upstreams"
            span={2}
            placement={PLACEMENT.upstreams}
            loading={loading}
            tone={stats && !isolated && failing.length > 0 ? 'warning' : undefined}
            data-service-upstreams={stats && !isolated ? (failing.length ? 'failing' : 'ok') : undefined}
            label={(
              <>
                <span className="pk-label">
                  {stats && upstreams.length > 0 ? t('quickstart.status.upstreamsTotal', { count: upstreams.length }) : t('quickstart.status.upstreams')}
                </span>
                <PanelLink to={getRouteHref('status')} className="ml-auto">{t('quickstart.viewUpstreamHealth')}</PanelLink>
              </>
            )}
            word
            empty={!stats || isolated}
            value={!stats ? '—' : isolated ? t('quickstart.status.upstreamsIsolated') : failing.length ? (
              <>
                <StatusMark kind="down" />
                <span className="pk-clip">{t('quickstart.status.upstreamsFailing', { count: failing.length })}</span>
              </>
            ) : (
              <>
                <StatusMark kind="ok" />
                <span className="pk-clip">{standby.length ? t('quickstart.status.upstreamsInUseHealthy') : t('quickstart.status.upstreamsHealthy')}</span>
              </>
            )}
            context={stats && !isolated && (failing.length > 0 || standby.length > 0) ? (
              <>
                {failing.slice(0, 2).map(upstream => {
                  const language = LANGUAGES.find(item => item.iconAdapter === upstream.adapter)
                  const label = language ? `${language.name} · ${upstream.name}` : upstream.name
                  return language ? (
                    <button
                      key={upstream.id}
                      type="button"
                      className="pk-action"
                      data-tone="warning"
                      data-service-failing
                      onClick={() => onOpenEcosystem(language.id)}
                      aria-label={t('quickstart.status.openFailing', { mirror: label, name: language.name })}
                    >
                      <span className="pk-clip">{label}</span>
                    </button>
                  ) : (
                    <span key={upstream.id} className="pk-clip" data-service-failing>{label}</span>
                  )
                })}
                {failing.length > 2 && <span>+{failing.length - 2}</span>}
                {standby.length > 0 && (
                  <span className="pk-clip pk-muted" data-service-standby={standby.length}>
                    {t('quickstart.status.upstreamsStandby', { count: standby.length })}
                  </span>
                )}
              </>
            ) : undefined}
          />
        </>
      )}
    </PublicKpiBand>
  )
}
