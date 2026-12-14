import type { Ref } from 'react'

import { NBSP, splitValue } from '@/lib/numberFormat'
import type { KpiTile } from '@/lib/overviewKpis'

import { useResolveText } from '../format'

/**
 * Row 2's value (spec §6, R-KPI-2): figure 24/28 600, unit or fraction 13/20
 * 500 muted after a no-break space (`%` attached), `≈` muted before an
 * estimate. A placeholder is one muted `—` with its reason for screen
 * readers (R-ENC-17); a compact count keeps the full figure in `title` and
 * the accessible text (R-ENC-3).
 */
export function KpiValue({ tile, valueRef }: { tile: KpiTile; valueRef?: Ref<HTMLSpanElement> }) {
  const resolve = useResolveText()
  if (tile.availability === 'unavailable') {
    return (
      <span ref={valueRef} className="kpi-value" data-tile-value data-empty>
        <span aria-hidden="true">—</span>
        {tile.reason && <span className="sr-only">{resolve(tile.reason)}</span>}
      </span>
    )
  }
  const text = resolve(tile.value)
  const parts = splitValue(text)
  const unit = parts.unit === '' ? null : parts.attached ? parts.unit : `${NBSP}${parts.unit}`
  const visible = (
    <>
      {parts.prefix && <span className="kpi-prefix" data-prefix={parts.prefix}>{parts.prefix}</span>}
      {parts.figure}
      {unit && <span className="kpi-unit">{unit}</span>}
    </>
  )
  if (!tile.fullValue) {
    return <span ref={valueRef} className="kpi-value" data-tile-value>{visible}</span>
  }
  return (
    <span ref={valueRef} className="kpi-value" data-tile-value title={tile.fullValue}>
      <span aria-hidden="true">{visible}</span>
      <span className="sr-only">{tile.fullValue}</span>
    </span>
  )
}
