import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { KeyValueList } from '@/admin/components/KeyValueList'
import { PanelLoading } from '@/admin/components/PanelState'
import { useListLocale } from '@/admin/components/useListLocale'
import { formatCount, formatPercent } from '@/lib/numberFormat'
import type { StatsResponse, StatsSeriesPoint } from '@/lib/adminApi.types'

import { lastHourPoints, lastHourTotals } from './lastHour'

import '../public-kpi.css'

/**
 * Twelve bars: all requests in the fetched series colour with the cache hits
 * over them in the hit colour. A bucket without requests keeps a 1px stub on
 * the track, so the hour still reads as twelve slots.
 */
function Bars({ points, width, height, gap }: { points: readonly StatsSeriesPoint[]; width: number; height: number; gap: number }) {
  const peak = Math.max(1, ...points.map(point => point.requests))
  const slot = width / 12
  const bar = slot - gap
  const offset = 12 - points.length
  return (
    <>
      {points.map((point, index) => {
        const x = (index + offset) * slot + gap / 2
        const total = point.requests === 0 ? 1 : Math.max(1, (point.requests / peak) * height)
        const hit = (point.hits / peak) * height
        return (
          <g key={point.time_unix}>
            <rect className={point.requests ? 'lh-fetched' : 'lh-track'} x={x} y={height - total} width={bar} height={total} rx={1} />
            {point.hits > 0 && <rect className="lh-hit" x={x} y={height - hit} width={bar} height={hit} rx={1} />}
          </g>
        )
      })}
    </>
  )
}

/** The 48x20 spark of a KPI tile. */
export function LastHourSpark({ points }: { points: readonly StatsSeriesPoint[] }) {
  return (
    <svg className="lh-svg" viewBox="0 0 48 20" width={48} height={20} preserveAspectRatio="none" aria-hidden="true">
      <Bars points={points} width={48} height={20} gap={1} />
    </svg>
  )
}

interface LastHourPanelProps {
  stats?: StatsResponse
  pending: boolean
  /** The first read failed: one muted line (the table panel holds the page's retry). */
  failed: boolean
}

/** The Status page's 最近一小时 panel: the twelve bars, their legend and the hour's totals. */
export function LastHourPanel({ stats, pending, failed }: LastHourPanelProps) {
  const { t } = useTranslation()
  const locale = useListLocale()
  const points = lastHourPoints(stats)
  const totals = lastHourTotals(points)
  return (
    <AdminPanel
      title={t('status.lastHour.title')}
      chip={stats ? <PanelChip>{formatCount(totals.requests, locale)}</PanelChip> : undefined}
      data-status-last-hour={stats ? (totals.requests > 0 ? 'active' : 'idle') : undefined}
      data-grid-align="start"
    >
      {pending ? <PanelLoading rows={4} density="compact" /> : failed && !stats ? (
        <p data-status-last-hour-unavailable className="m-0 text-xs leading-[18px] text-[var(--muted-foreground)]">{t('status.kpi.unavailable')}</p>
      ) : (
        <div className="flex flex-col gap-2">
          <figure className="m-0" title={t('quickstart.status.lastHourHint')}>
            <svg className="lh-svg lh-chart" viewBox="0 0 240 64" preserveAspectRatio="none" role="img" aria-label={t('quickstart.status.lastHourHint')}>
              <Bars points={points} width={240} height={64} gap={4} />
            </svg>
            <figcaption className="lh-axis">
              <span>{t('status.lastHour.start')}</span>
              <span>{t('status.lastHour.now')}</span>
            </figcaption>
          </figure>
          <div className="lh-legend" aria-hidden="true">
            <span><i className="lh-swatch lh-hit" />{t('status.lastHour.hits')}</span>
            <span><i className="lh-swatch lh-fetched" />{t('status.lastHour.fetched')}</span>
          </div>
          <KeyValueList
            aria-label={t('status.lastHour.title')}
            items={[
              { label: t('status.lastHour.requests'), value: totals.requests ? formatCount(totals.requests, locale) : t('quickstart.status.noRequests') },
              { label: t('status.lastHour.hits'), value: formatCount(totals.hits, locale) },
              { label: t('status.lastHour.fetched'), value: formatCount(totals.misses, locale) },
              { label: t('status.lastHour.hitRate'), value: totals.requests ? formatPercent(totals.hits / totals.requests) : '—' },
            ]}
          />
        </div>
      )}
    </AdminPanel>
  )
}
