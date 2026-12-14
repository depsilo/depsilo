import { useId } from 'react'

import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter'
import { CHART_GEOMETRY } from '@/lib/overviewChart'

import { shareWidth, sparkBars } from './geometry'

const { sparkWidth: WIDTH, sparkHeight: HEIGHT } = CHART_GEOMETRY
const BAR = 6

/**
 * The saved (hit) or upstream (fetched) spark: discrete bars, because the
 * buckets are counts. Decorative: the tile's value states the total, and the
 * Activity panel carries the readable series.
 */
export function KpiSpark({ values, series }: { values: readonly number[]; series: 'hit' | 'fetched' }) {
  return (
    <svg
      className="kpi-spark"
      data-series={series}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
      aria-hidden="true"
      focusable="false"
    >
      {sparkBars(values).map(bar => (
        <rect key={bar.x} x={bar.x} y={bar.y} width={bar.width} height={bar.height} rx={0.6} data-latest={bar.latest || undefined} />
      ))}
    </svg>
  )
}

/** R-MOD-1: hits ÷ (hits + fetched) as a 44x6 hit part on the track, named by its counts. */
export function KpiShareBar({ ratio, label }: { ratio: number; label: string }) {
  const clip = useId()
  const hit = shareWidth(ratio)
  return (
    <svg className="kpi-share" viewBox={`0 0 ${WIDTH} ${BAR}`} width={WIDTH} height={BAR} role="img" aria-label={label}>
      <clipPath id={clip}><rect x={0} y={0} width={WIDTH} height={BAR} rx={BAR / 2} /></clipPath>
      <g clipPath={`url(#${CSS.escape(clip)})`}>
        <rect className="kpi-share-track" x={0} y={0} width={WIDTH} height={BAR} />
        {hit > 0 && <rect className="kpi-share-hit" x={0} y={0} width={hit} height={BAR} />}
      </g>
    </svg>
  )
}

interface KpiMeterProps {
  ratio: number
  tick: number
  tone: 'warning' | null
  label: string
  valueText: string
}

/** R-MOD-6: the cache meter with the LRU threshold tick; warning fill above LRU + 5 (the model decides). */
export function KpiMeter({ ratio, tick, tone, label, valueText }: KpiMeterProps) {
  return (
    <Meter
      className="kpi-meter"
      value={Math.round(ratio * 1000) / 10}
      min={0}
      max={100}
      aria-label={label}
      getAriaValueText={() => valueText}
      data-progress-ratio={ratio}
    >
      <MeterTrack tick={tick}>
        <MeterIndicator tone={tone ?? 'neutral'} />
      </MeterTrack>
    </Meter>
  )
}
