import { Meter as MeterPrimitive } from '@base-ui/react/meter'

import { cn } from '@/lib/utils'

// A bounded measurement, not task completion. Base UI owns the accessible
// value and the indicator width; callers only supply a known denominator.
// Admin anatomy (spec §6 "Bars and meters"): a 6px `--viz-track` track with
// radius 3; the fill is neutral, warning or danger by threshold (shape and
// words carry the meaning too, never the colour alone). The caller picks the
// tone, because only it knows whether a full meter is a problem (a disk) or
// normal (a cache under its LRU limit).
type MeterTone = 'neutral' | 'warning' | 'danger'

const toneFill: Record<MeterTone, string> = {
  neutral: 'bg-viz-neutral',
  warning: 'bg-warn',
  danger: 'bg-danger',
}

function Meter({ className, ...props }: MeterPrimitive.Root.Props) {
  return <MeterPrimitive.Root data-slot="meter" className={cn('w-full', className)} {...props} />
}

// `tick` (0..1) draws the 1.5px `--foreground-2` threshold mark, overhanging
// the track by 2px (the cache meter's LRU threshold).
function MeterTrack({ className, tick, children, ...props }: MeterPrimitive.Track.Props & { tick?: number }) {
  const hasTick = typeof tick === 'number' && Number.isFinite(tick)
  return (
    <MeterPrimitive.Track
      data-slot="meter-track"
      className={cn('relative h-1.5 w-full rounded-[3px] bg-viz-track', hasTick ? 'overflow-visible' : 'overflow-hidden', className)}
      {...props}
    >
      {children}
      {hasTick && (
        <span
          aria-hidden="true"
          data-slot="meter-tick"
          className="absolute -top-0.5 -bottom-0.5 -ml-[0.75px] w-[1.5px] bg-foreground-2"
          style={{ left: `${Math.min(Math.max(tick, 0), 1) * 100}%` }}
        />
      )}
    </MeterPrimitive.Track>
  )
}

function MeterIndicator({ className, tone = 'neutral', ...props }: MeterPrimitive.Indicator.Props & { tone?: MeterTone }) {
  return (
    <MeterPrimitive.Indicator
      data-slot="meter-indicator"
      data-tone={tone}
      className={cn('h-full rounded-[3px] transition-[width] duration-300 motion-reduce:transition-none', toneFill[tone], className)}
      {...props}
    />
  )
}

function MeterLabel({ className, ...props }: MeterPrimitive.Label.Props) {
  return <MeterPrimitive.Label data-slot="meter-label" className={cn('text-[12px] leading-[18px] font-medium', className)} {...props} />
}

function MeterValue({ className, ...props }: MeterPrimitive.Value.Props) {
  return <MeterPrimitive.Value data-slot="meter-value" className={cn('text-[12px] leading-[18px] text-muted-foreground tabular-nums', className)} {...props} />
}

export { Meter, MeterIndicator, MeterLabel, MeterTrack, MeterValue }
