import { useTranslation } from 'react-i18next'

import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Skeleton } from '@/components/ui/skeleton'
import { NBSP, splitValue } from '@/lib/numberFormat'
import type { LiveRow } from '@/lib/overviewLive'

import { useResolveText } from '../format'
import LiveSpark from './LiveSpark'

function Readout({ label, value, unit, hook }: { label: string; value: string; unit: string; hook: string }) {
  return (
    <div className="live-rd" data-live={hook}>
      <span className="live-rd-k">{label}</span>
      <span className="live-rd-v">{value}{unit && <span className="live-rd-u">{NBSP}{unit}</span>}</span>
    </div>
  )
}

/** A byte rate split into figure and unit (`2.9` + `MB/s`), so the unit steps down to 12/18. */
function rate(text: string) {
  const parts = splitValue(text)
  return { value: `${parts.prefix}${parts.figure}`, unit: parts.unit }
}

/**
 * The top of the Live panel (spec §6 Live, R-MOD-15): three readouts for 近
 * 60 秒 (42px) or one 24px line (idle, unavailable, not collected), then the
 * neutral 30-minute strip unless all 30 minutes are zero. Heights match
 * balance.liveTop, which the page uses for the slot count. While loading,
 * the line reserves `reserve` (24, 42 or 74) so the slots do not move.
 */
export default function LiveTop({ row, reserve }: { row: LiveRow; reserve: number }) {
  const { t } = useTranslation()
  const resolve = useResolveText()
  if (row.kind === 'loading') {
    return (
      <div className="live-line" role="status" aria-label={t('loading')} data-reserve={reserve}>
        <Skeleton aria-hidden className="live-line-skeleton" />
      </div>
    )
  }
  if ('text' in row) {
    return <div className="live-line" data-live-state={row.kind}><span className="live-line-text">{resolve(row.text)}</span></div>
  }
  const strip = row.spark.some(value => value > 0) ? <LiveSpark values={row.spark} /> : null
  if (row.kind === 'idle') {
    const text = t('overview.liveIdle', {
      ago: resolve(row.ago),
      ecosystem: ecosystemLabel(row.ecosystem),
      package: row.packageName ?? t('recentDownloads.unknownPackage'),
      outcome: t(`overview.outcomeShort.${row.outcome}`),
    })
    return (
      <>
        <div className="live-line" data-live-state="idle" title={text}>
          <span className="live-line-text">{text}</span>
        </div>
        {strip}
      </>
    )
  }
  const downloads = rate(row.downloads)
  const upstream = rate(row.upstream)
  return (
    <>
      <div className="live-rds" data-live-state="rates">
        <Readout hook="requests" label={t('overview.liveReadRequests')} value={row.requests} unit={t('overview.liveRateUnit')} />
        <Readout hook="downloads" label={t('overview.liveReadDownload')} value={downloads.value} unit={downloads.unit} />
        <Readout hook="upstream" label={t('overview.liveReadUpstream')} value={upstream.value} unit={upstream.unit} />
      </div>
      {strip}
    </>
  )
}
