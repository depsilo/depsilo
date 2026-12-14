import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { getAdminRouteHref } from '@/admin/routes'
import Icon from '@/components/Icon'
import type { ServiceStatusModel } from '@/lib/dashboardOverview'
import { formatCount } from '@/lib/numberFormat'

import type { NumberLocale } from './format'

interface StatusUpstreamsProps {
  status: ServiceStatusModel
  stale: boolean
  updatedAt: number
  locale: NumberLocale
  onNavigate: () => void
}

/** The status dialog's Upstream section: the affected Upstreams, or every one when none is affected. */
export default function StatusUpstreams({ status, stale, updatedAt, locale, onNavigate }: StatusUpstreamsProps) {
  const { t } = useTranslation()
  const upstreams = status.upstreamIssues.length > 0 ? status.upstreamIssues : status.upstreams
  if (upstreams.length === 0) return null
  return (
    <section aria-label={t('dashboard.viewUpstreams')} className="ov-dialog-section">
      <div className="ov-dialog-section-head">
        <h3 className="ov-dialog-h">
          {status.affectedUpstreamCount > 0
            ? t('overview.upstreamChecksSummary', { count: status.affectedUpstreamCount, checks: status.upstreamCheckCount })
            : t('overview.upstreamChecksHealthy', { count: upstreams.length })}
        </h3>
        <Link to={getAdminRouteHref('upstreams')} onClick={onNavigate} className="ov-link">
          {t('dashboard.viewUpstreams')}<Icon name="chevron_right" size="sm" />
        </Link>
      </div>
      <ul className="ov-dialog-upstreams">
        {upstreams.map(upstream => (
          <li key={upstream.key} data-upstream-health-id={upstream.id} className="ov-dialog-upstream">
            <div className="ov-dialog-upstream-name">
              <span>{upstream.name}</span>
              <span className="ov-muted">
                {ecosystemLabel(upstream.adapter)}{upstream.id > 0 && ` · #${upstream.id}`}
              </span>
            </div>
            <span className="ov-dialog-upstream-state" data-state={upstream.state}>
              {stale && `${t('overview.previousState')} · `}{t(`overview.upstreamState.${upstream.state}`)}
              {upstream.avg_latency_ms > 0 && ` · ${t('overview.upstreamLatencyCheck')} ${formatCount(Math.round(upstream.avg_latency_ms), locale)} ms`}
            </span>
          </li>
        ))}
      </ul>
      {status.affectedUpstreamCount > 0 && <p className="ov-dialog-note">{t('overview.upstreamImpact')}</p>}
      <p className="ov-dialog-note">{t('overview.upstreamObservationBasis')}</p>
      {updatedAt > 0 && <p className="ov-dialog-note">{t('overview.statusDataUpdatedAt', { time: new Date(updatedAt).toLocaleString(locale) })}</p>}
    </section>
  )
}
