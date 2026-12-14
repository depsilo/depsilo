import { useTranslation } from 'react-i18next'

/**
 * The Activity legend in the header bar (R-CHART-7, R-MOD-10): 8px swatches
 * in stack order, text in the text role. The failure key exists only while a
 * column reaches the failure rate, so a healthy page carries no red.
 */
export default function ActivityLegend({ failing }: { failing: boolean }) {
  const { t } = useTranslation()
  return (
    <div className="act-legend" data-activity-legend>
      <span><i className="act-sw" data-series="hit" aria-hidden="true" />{t('overview.seriesHit')}</span>
      <span><i className="act-sw" data-series="fetched" aria-hidden="true" />{t('overview.seriesMiss')}</span>
      {failing && <span><i className="act-sw" data-series="failed" aria-hidden="true" />{t('overview.activityFailLegend')}</span>}
    </div>
  )
}
