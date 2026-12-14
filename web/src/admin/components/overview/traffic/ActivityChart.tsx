import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'

import type { DashboardRange } from '@/lib/adminApi.types'
import { formatCount } from '@/lib/numberFormat'
import type { ActivityBucket } from '@/lib/overviewCockpit'

import { activityLayout, columnAt } from './activityGeometry'
import ActivityPlot from './ActivityPlot'
import { readoutLines } from './activityReadout'
import ActivityTable from './ActivityTable'
import type { SpanFormat } from './spanFormat'
import { useBoxSize } from './useBoxSize'

interface ActivityChartProps {
  buckets: readonly ActivityBucket[]
  range: DashboardRange
  format: SpanFormat
  /** The plot's accessible name (activityChartLabel). */
  label: string
  nowSeconds: number
  locale: string
  /** Column indexes busiest first while the list names peaks: rank numbers on the plot. */
  peaks?: readonly number[]
  compact: boolean
}

const KEYS: Record<string, (from: number, last: number) => number> = {
  ArrowLeft: from => Math.max(0, from - 1),
  ArrowRight: (from, last) => Math.min(last, from + 1),
  Home: () => 0,
  End: (_, last) => last,
}

/**
 * The Activity plot (spec §6, R-CHART-8 to R-CHART-10): the SVG marks, a
 * per-column readout on hover and on keyboard focus (arrows, Home, End), an
 * announced copy of it, and the table view. The box grows with the panel
 * unless the range is compact (148px plot).
 */
export default function ActivityChart({ buckets, range, format, label, nowSeconds, locale, peaks, compact }: ActivityChartProps) {
  const { t } = useTranslation()
  const [boxRef, size] = useBoxSize<HTMLDivElement>()
  const tipRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState<number | null>(null)
  const layout = useMemo(() => activityLayout({
    buckets, width: size.width, height: size.height, range, nowSeconds, locale, peaks,
  }), [buckets, size.width, size.height, range, nowSeconds, locale, peaks])
  const current = active !== null ? buckets[active] : undefined
  const lines = current ? readoutLines({ bucket: current, span: format.span(current), nowSeconds, locale, t }) : []

  // The readout sits beside the active column on whichever side has room and
  // never covers it; placed before paint, so it never flashes at an edge.
  useLayoutEffect(() => {
    const tip = tipRef.current
    if (!tip || active === null) return
    const left = layout.x0 + active * layout.pitch
    const right = left + layout.pitch
    const gap = 8
    const fits = right + gap + tip.offsetWidth <= size.width
    const x = fits ? right + gap : Math.max(0, left - gap - tip.offsetWidth)
    tip.style.transform = `translateX(${Math.round(x)}px)`
  }, [active, layout.x0, layout.pitch, size.width])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const move = KEYS[event.key]
    if (!move || buckets.length === 0) return
    event.preventDefault()
    setActive(move(active ?? buckets.length - 1, buckets.length - 1))
  }
  const onPointer = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    if (event.clientY - box.top > layout.plotHeight + 12) return
    setActive(columnAt(layout, event.clientX - box.left))
  }

  return (
    <div className="act-chart" data-compact={compact || undefined}>
      <div
        ref={boxRef}
        className="act-box"
        data-trend-chart
        role="application"
        aria-label={label}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onFocus={() => setActive(previous => previous ?? (buckets.length > 0 ? buckets.length - 1 : null))}
        onBlur={() => setActive(null)}
        onPointerMove={onPointer}
        onPointerLeave={event => { if (event.currentTarget !== document.activeElement) setActive(null) }}
      >
        {size.width > 0 && (
          <ActivityPlot
            layout={layout}
            width={size.width}
            height={size.height}
            active={active}
            tickLabel={index => format.tick(buckets[index], range)}
            failureTitle={column => `${t('overview.outcomeShort.failed')} ${formatCount(column.bucket.errors, locale)}`}
          />
        )}
        {layout.empty && <p className="act-empty">{t('overview.activityEmpty')}</p>}
        {current && (
          <div ref={tipRef} className="act-tip" aria-hidden="true" data-trend-tooltip>
            {lines.map(line => <p key={line.kind} data-line={line.kind}>{line.text}</p>)}
          </div>
        )}
        <p className="sr-only" aria-live="polite">{lines.map(line => line.text).join(', ')}</p>
      </div>
      <ActivityTable buckets={buckets} label={label} span={format.span} locale={locale} />
    </div>
  )
}
