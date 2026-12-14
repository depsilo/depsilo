// Bare KPI primitive — label + tabular value (+ optional delta), in the
// Admin's tile type roles (spec §4 and §6): label 12/18 500 in the muted text
// role, value 24/28 600 sans with tabular figures, delta 12/18 500, 4px
// apart. Use it inline on the page (no Card / Box wrapper); group with a
// parent grid. The Overview's KPI band has its own tile; this stays the
// simple figure for other Admin pages.

export type MetricChangeIntent = 'neutral' | 'higher-is-better' | 'lower-is-better'

interface MetricProps {
  label: string
  value: string
  change?: number | null
  /**
   * Deltas are neutral unless the domain supplies a direction. This avoids
   * presenting higher latency as success or lower traffic as failure.
   */
  changeIntent?: MetricChangeIntent
  /** `warn` is for a count that needs attention without being an error. */
  valueTone?: 'default' | 'ok' | 'warn'
  /** Operational summaries scan left-to-right; legacy report grids remain centered. */
  align?: 'start' | 'center'
}

const valueToneClass = {
  default: 'text-foreground',
  ok: 'text-[var(--ok-text)]',
  warn: 'text-[var(--warn-text)]',
} as const

const changeToneClass = {
  positive: 'text-[var(--ok-text)]',
  negative: 'text-[var(--danger-text)]',
  neutral: 'text-muted-foreground',
} as const

export default function Metric({
  label,
  value,
  change,
  changeIntent = 'neutral',
  valueTone = 'default',
  align = 'center',
}: MetricProps) {
  const changeTone = typeof change !== 'number' || change === 0 || changeIntent === 'neutral'
    ? 'neutral'
    : (change > 0) === (changeIntent === 'higher-is-better')
      ? 'positive'
      : 'negative'

  return (
    <div
      className={`flex flex-col gap-1 ${align === 'start' ? 'items-start text-left' : 'items-center text-center'}`}
      data-metric-label={label}
    >
      <span className="text-[12px] leading-[18px] font-[500] text-muted-foreground">
        {label}
      </span>
      <span
        data-metric-value
        className={`text-[24px] leading-7 font-[600] whitespace-nowrap tabular-nums ${valueToneClass[valueTone]}`}
      >
        {value}
      </span>
      {typeof change === 'number' && (
        <span
          data-metric-change
          data-change-intent={changeIntent}
          data-change-tone={changeTone}
          className={`text-[12px] leading-[18px] font-[500] tabular-nums ${changeToneClass[changeTone]}`}
        >
          {change >= 0 ? '+' : ''}{change.toFixed(1)}%
        </span>
      )}
    </div>
  )
}
