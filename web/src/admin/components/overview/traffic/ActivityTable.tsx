import { useTranslation } from 'react-i18next'

import { formatCount } from '@/lib/numberFormat'
import { columnTotal } from '@/lib/overviewChart'
import type { ActivityBucket } from '@/lib/overviewCockpit'

interface ActivityTableProps {
  buckets: readonly ActivityBucket[]
  label: string
  span: (bucket: ActivityBucket) => string
  locale: string
}

/**
 * The chart's table view (R-CHART-9) for readers that cannot send arrow keys.
 * It sits inside `div.sr-only` (sr-only on a table adds blank scroll); quiet
 * columns are summarised in the footer, not listed.
 */
export default function ActivityTable({ buckets, label, span, locale }: ActivityTableProps) {
  const { t } = useTranslation()
  const rows = buckets.filter(bucket => columnTotal(bucket) > 0)
  return (
    <div className="sr-only">
      <table data-activity-table>
        <caption>{label}</caption>
        <thead>
          <tr>
            <th scope="col">{t('overview.colTime')}</th>
            <th scope="col">{t('overview.colRequests')}</th>
            <th scope="col">{t('overview.seriesHit')}</th>
            <th scope="col">{t('overview.seriesMiss')}</th>
            <th scope="col">{t('overview.outcomeShort.failed')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(bucket => (
            <tr key={bucket.start}>
              <th scope="row">{span(bucket)}</th>
              <td>{formatCount(columnTotal(bucket), locale)}</td>
              <td>{formatCount(bucket.hits, locale)}</td>
              <td>{formatCount(bucket.misses, locale)}</td>
              <td>{formatCount(bucket.errors, locale)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td colSpan={5}>{t(rows.length > 0 ? 'overview.activityTableQuiet' : 'overview.activityEmpty')}</td></tr>
        </tfoot>
      </table>
    </div>
  )
}
