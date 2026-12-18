import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter'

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
