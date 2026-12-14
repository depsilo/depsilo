import { useTranslation } from 'react-i18next'

import type { DashboardResponse } from '@/lib/adminApi.types'
import { latencyComparison } from '@/lib/dashboardOverview'
import { formatBytes, formatCount } from '@/lib/numberFormat'
import type { KpiTileId } from '@/lib/overviewKpis'

import { useNumberLocale } from '../format'

const HINTS: Record<KpiTileId, readonly string[]> = {
  cache: ['overview.hintSavedBytes'],
  'hit-rate': ['overview.hintHitRate'],
  served: ['overview.hintServed'],
  origin: ['overview.hintOriginTotal'],
  latency: ['overview.responseComparisonBasis'],
  'time-saved': ['overview.hintTimeSaved'],
  errors: ['overview.hintErrors'],
  'cache-usage': ['overview.hintCache', 'overview.hintCacheInventory'],
}

/**
 * A metric's existing definition (the old tiles' help text): the upstream
 * tile adds its background share, the fetch-time tile its sample counts.
 */
export function KpiDefinition({ id, overview }: { id: KpiTileId; overview?: DashboardResponse }) {
  const { t } = useTranslation()
  const locale = useNumberLocale()
  const period = overview?.window
  const background = id === 'origin' && period && period.background_upstream_bytes > 0 ? period : null
  const latency = id === 'latency' && period ? latencyComparison(period) : null
  const samples = (count: number) => (count > 0 ? t('overview.samples', { count: formatCount(count, locale) }) : t('overview.noSamples'))
  return (
    <>
      {HINTS[id].map(key => <p key={key}>{t(key)}</p>)}
      {background && (
        <p>
          {t('overview.hintOriginBackground', {
            bytes: formatBytes(background.background_upstream_bytes, locale),
            count: formatCount(background.background_upstream_requests, locale),
          })}
        </p>
      )}
      {latency && (
        <dl className="kpi-help-samples">
          <div><dt>{t('overview.latencyHit')}</dt><dd>{samples(latency.hitSamples)}</dd></div>
          <div><dt>{t('overview.latencyMiss')}</dt><dd>{samples(latency.missSamples)}</dd></div>
        </dl>
      )}
    </>
  )
}
