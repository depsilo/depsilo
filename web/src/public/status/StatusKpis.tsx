import { useTranslation } from 'react-i18next'

import { useListLocale } from '@/admin/components/useListLocale'
import { HealthMark } from '@/components/StatusMark'
import type { UpstreamItem } from '@/components/Heartbeat'
import { formatBytes, formatCount, formatPercent } from '@/lib/numberFormat'
import type { StatsResponse } from '@/lib/adminApi.types'
import { upstreamStatus } from '@/lib/upstreamStatus'
import { PublicKpiBand, PublicKpiTile } from '@/public/PublicKpi'
import { placePublicKpis } from '@/public/publicKpiLayout'

const PLACEMENT = placePublicKpis('status', [
  { id: 'total' }, { id: 'healthy' }, { id: 'degraded' }, { id: 'failed' }, { id: 'hit-rate' }, { id: 'saved' },
])

interface Props {
  stats?: StatsResponse
  upstreams: UpstreamItem[]
  pending: boolean
  /** The first stats read failed: no figure is known, so none is shown (never a 0). */
  unavailable?: boolean
}

/**
 * The Status figures from GET /api/v1/stats: every upstream and how many are
 * healthy, degraded and failed (a failed mirror in use is the danger tone; a
 * standby that cannot be reached carries no traffic), then the cache's 7-day
 * hit rate and the traffic it saved. The counts describe the service, never
 * the current search or filter. Without an answer the band is one tile that
 * says the figures cannot be read (no figure at all: zero failed upstreams
 * would be a false all-clear during an outage); the table panel below holds
 * the page's one retry, as Quick Start's strip collapses to its service tile.
 */
export default function StatusKpis({ stats, upstreams, pending, unavailable = false }: Props) {
  const { t } = useTranslation()
  const locale = useListLocale()
  const count = (value: number) => formatCount(value, locale)
  const byStatus = { healthy: 0, degraded: 0, failed: 0, unknown: 0 }
  for (const upstream of upstreams) byStatus[upstreamStatus(upstream)] += 1
  const failed = upstreams.filter(upstream => upstreamStatus(upstream) === 'failed')
  const failedStandby = failed.filter(upstream => upstream.inUse === false).length
  const failedInUse = failed.length - failedStandby
  const rolesKnown = failed.some(upstream => upstream.inUse !== undefined)
  const ecosystems = new Set(upstreams.map(upstream => upstream.adapter)).size
  const total = upstreams.length
  const week = stats?.week
  const weekTraffic = Boolean(week && week.total_requests > 0)

  if (unavailable) {
    return (
      <PublicKpiBand layout="status" label={t('status.kpis')} data-status-kpis data-status-kpis-unavailable>
        <PublicKpiTile
          id="unavailable"
          placement={PLACEMENT.total}
          span="all"
          label={<span className="pk-label">{t('status.kpis')}</span>}
          value={t('status.kpi.unavailable')}
          word
          empty
        />
      </PublicKpiBand>
    )
  }

  return (
    <PublicKpiBand layout="status" label={t('status.kpis')} busy={pending} data-status-kpis>
      <PublicKpiTile
        id="total"
        placement={PLACEMENT.total}
        loading={pending}
        label={<span className="pk-label">{t('status.kpi.total')}</span>}
        value={count(total)}
        context={(byStatus.unknown > 0
          ? t('status.kpi.unobserved', { n: count(byStatus.unknown) })
          : t('status.kpi.ecosystems', { n: count(ecosystems) }))}
      />
      <PublicKpiTile
        id="healthy"
        placement={PLACEMENT.healthy}
        loading={pending}
        label={<><HealthMark status="healthy" /><span className="pk-label">{t('status.kpi.healthy')}</span></>}
        value={count(byStatus.healthy)}
        context={(total > 0 ? t('status.kpi.share', { share: formatPercent(byStatus.healthy / total, 0) }) : undefined)}
      />
      <PublicKpiTile
        id="degraded"
        placement={PLACEMENT.degraded}
        loading={pending}
        tone={byStatus.degraded > 0 ? 'warning' : undefined}
        toneIcon={false}
        label={<><HealthMark status="degraded" /><span className="pk-label">{t('status.kpi.degraded')}</span></>}
        value={count(byStatus.degraded)}
        context={t('status.kpi.degradedContext')}
      />
      <PublicKpiTile
        id="failed"
        placement={PLACEMENT.failed}
        loading={pending}
        tone={failedInUse > 0 ? 'danger' : failed.length > 0 ? 'warning' : undefined}
        toneIcon={false}
        label={<><HealthMark status="failed" /><span className="pk-label">{t('status.kpi.failed')}</span></>}
        value={count(failed.length)}
        context={(rolesKnown
          ? t('status.kpi.failedRoles', { inUse: count(failedInUse), standby: count(failedStandby) })
          : t('status.kpi.failedContext'))}
      />
      <PublicKpiTile
        id="hit-rate"
        placement={PLACEMENT['hit-rate']}
        loading={pending}
        label={<span className="pk-label">{t('status.hitRate7d')}</span>}
        value={weekTraffic && week ? formatPercent(week.hit_rate) : '—'}
        empty={!weekTraffic}
        context={(week && weekTraffic
          ? t('status.kpi.hitContext', { hits: count(week.hit_count), total: count(week.total_requests) })
          : t('status.kpi.noTraffic'))}
      />
      <PublicKpiTile
        id="saved"
        placement={PLACEMENT.saved}
        loading={pending}
        label={<span className="pk-label">{t('status.saved7d')}</span>}
        value={weekTraffic && week ? formatBytes(week.bytes_saved, locale) : '—'}
        empty={!weekTraffic}
        context={t('status.kpi.savedContext')}
      />
    </PublicKpiBand>
  )
}
