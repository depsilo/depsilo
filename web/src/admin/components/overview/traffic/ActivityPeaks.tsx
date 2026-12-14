import { useTranslation } from 'react-i18next'

import StatusMark from '@/components/StatusMark'
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter'
import { formatBytes, formatCount, formatPercent } from '@/lib/numberFormat'
import type { ActivityList } from '@/lib/overviewChart'

import type { SpanFormat } from './spanFormat'

interface ActivityPeaksProps {
  list: ActivityList
  format: SpanFormat
  locale: string
}

/**
 * The list under the chart (spec §6 peaks strip, R-MOD-12): at most three
 * cells divided by rules, one column of rows under a 700px panel. `peaks`
 * ranks the busiest columns (流量最高的时段); `bursts` lists recent bursts,
 * newest first. Each cell: rank, span and count, then the hit-share bar on a
 * track, the hit share, bytes, and failures when the span reaches 1%.
 */
export default function ActivityPeaks({ list, format, locale }: ActivityPeaksProps) {
  const { t } = useTranslation()
  const failedWord = t('overview.outcomeShort.failed')
  return (
    <div className="act-peaks" data-activity-bursts data-list-kind={list.kind}>
      <h3 className="act-peaks-cap">{t(list.kind === 'peaks' ? 'overview.activityPeaks' : 'overview.burstsTitle')}</h3>
      <ol className="act-peaks-row">
        {list.rows.map((row, index) => {
          const failures = formatCount(row.bucket.errors, locale)
          const share = formatPercent(row.hitShare, 0)
          return (
            <li key={row.bucket.start} className="act-peak">
              <div className="act-pk-l1">
                {list.kind === 'peaks' && <span className="act-pk-n" aria-hidden="true">{index + 1}</span>}
                <span className="act-pk-span">
                  {row.failureMarked && <StatusMark kind="failed" label={`${failedWord} ${failures}`} />}
                  {format.short(row.bucket)}
                </span>
                <span className="act-pk-cnt">{t('overview.burstRequests', { count: formatCount(row.requests, locale) })}</span>
              </div>
              <div className="act-pk-l2">
                <Meter value={(row.hitShare ?? 0) * 100} aria-hidden="true" className="act-pk-bar">
                  <MeterTrack>
                    {(row.hitShare ?? 0) > 0 && <MeterIndicator className="min-w-[2px] bg-viz-hit" />}
                  </MeterTrack>
                </Meter>
                <span className="act-pk-pct">{t('overview.burstHitRate', { percent: share })}</span>
                <span className="act-pk-byt">{formatBytes(row.bytes, locale)}</span>
                {row.failureMarked && <span className="act-pk-fail">{`${failedWord} ${failures}`}</span>}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
