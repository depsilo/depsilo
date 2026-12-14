import { useRef } from 'react'
import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import type { DashboardResponse } from '@/lib/adminApi.types'
import { formatCount, formatPercent } from '@/lib/numberFormat'
import type { KpiTile as KpiTileModel, KpiTileId } from '@/lib/overviewKpis'

import { useNumberLocale, useResolveText } from '../format'
import { KpiDelta } from './KpiDelta'
import { KpiHelp } from './KpiHelp'
import { KpiMeter, KpiShareBar, KpiSpark } from './KpiMarks'
import { KpiValue } from './KpiValue'
import { useTileFit } from './useTileFit'

/** Test hooks the old tiles carried (R-TEST-9); kept where the meaning is the same. */
const TEST_IDS: Partial<Record<KpiTileId, string>> = {
  served: 'traffic-served-total',
  origin: 'traffic-origin-total',
  'cache-usage': 'resource-cache',
}
const BENEFITS: Partial<Record<KpiTileId, string>> = { cache: 'saved', 'hit-rate': 'hit', latency: 'latency' }

function TileMark({ tile, overview }: { tile: KpiTileModel; overview?: DashboardResponse }) {
  const { t } = useTranslation()
  const locale = useNumberLocale()
  const mark = tile.mark
  if (!mark) return null
  if (mark.kind === 'spark') return <KpiSpark values={mark.values} series={mark.series} />
  if (mark.kind === 'share') {
    const period = overview?.window
    const label = t('overview.hitRateDetail', { hits: formatCount(period?.hit_requests, locale), total: formatCount(period?.total_requests, locale) })
    return <KpiShareBar ratio={mark.ratio} label={label} />
  }
  return (
    <KpiMeter
      ratio={mark.ratio}
      tick={mark.tick}
      tone={mark.tone}
      label={t('overview.cacheUsageLabel')}
      valueText={t('overview.kpiMeterValue', { used: formatPercent(mark.ratio, 0), threshold: formatPercent(mark.tick, 0) })}
    />
  )
}

/**
 * One KPI tile (spec §6, R-KPI-2): 96px, rows 18 / 28 / 18 with 4px gaps.
 * Row 1 the label button and the delta; row 2 the value and the 44x20 mark;
 * row 3 one context line. Tiles 7 and 8 take a 2px tone rule and a 14px tone
 * glyph (shape as well as colour); the value stays in ink.
 */
export function KpiTile({ tile, overview }: { tile: KpiTileModel; overview?: DashboardResponse }) {
  const { t } = useTranslation()
  const resolve = useResolveText()
  const label = t(tile.labelKey)
  const value = resolve(tile.value)
  const context = tile.context ? resolve(tile.context) : null
  const deltaText = tile.delta ? `${tile.delta.direction}${tile.delta.text}` : ''
  const row1 = useRef<HTMLDivElement>(null)
  const row2 = useRef<HTMLDivElement>(null)
  const labelRef = useRef<HTMLButtonElement>(null)
  const deltaRef = useRef<HTMLSpanElement>(null)
  const valueRef = useRef<HTMLSpanElement>(null)
  const fit = useTileFit({ row1, row2, label: labelRef, delta: deltaRef, value: valueRef }, tile.mark !== null, `${label}|${value}|${deltaText}`)
  const tone = tile.tone
  const glyph = tone ? <Icon name={tone === 'danger' ? 'cancel' : 'warning'} className="kpi-tone-icon" /> : undefined
  const yieldedSentence = fit.deltaYields && tile.delta ? resolve(tile.delta.sentence) : undefined

  return (
    <div
      className="kpi-tile"
      data-tile={tile.id}
      data-testid={TEST_IDS[tile.id]}
      data-benefit={BENEFITS[tile.id]}
      data-dashboard-metric
      data-tone={tone ?? undefined}
      data-alert={tone ? 'true' : undefined}
      data-empty={tile.availability === 'unavailable' || undefined}
      data-availability={tile.availability}
      title={yieldedSentence}
    >
      {tone && <span className="sr-only">{t(tone === 'danger' ? 'overview.kpiToneDanger' : 'overview.kpiToneWarning')}</span>}
      <div ref={row1} className="kpi-r1">
        <KpiHelp tile={tile} label={label} overview={overview} glyph={glyph} labelRef={labelRef} />
        {tile.delta && <KpiDelta delta={tile.delta} yielded={fit.deltaYields} textRef={deltaRef} />}
      </div>
      <div ref={row2} className="kpi-r2">
        <KpiValue tile={tile} valueRef={valueRef} />
        {tile.mark && (
          <div className="kpi-mark" data-yield={fit.markYields || undefined}>
            <TileMark tile={tile} overview={overview} />
          </div>
        )}
      </div>
      <p className="kpi-r3" data-tile-context title={context ?? undefined}>{context}</p>
    </div>
  )
}
