import { useTranslation } from 'react-i18next'

import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter'

import { severityTone, type SeverityCount } from './securityView'
import './security.css'

/** A severity as swatch + word (spec §3.4: severity colours never colour text). */
export function SeverityWord({ severity, className }: { severity: string; className?: string }) {
  const { t } = useTranslation()
  return (
    <span className={`sec-sev-word ${className ?? ''}`} data-severity-word={severity}>
      <i className="sec-swatch" data-sev={severityTone(severity)} aria-hidden="true" />
      {t(`security.${severity}`, { defaultValue: severity })}
    </span>
  )
}

/**
 * The severity readout: the 8px segmented bar (decorative, fixed order,
 * lengths by count), then one row per non-zero severity with its word, a
 * meter against the largest count and the count. The meters keep their
 * accessible names (总漏洞 · 严重) and plain count values.
 */
export function SeverityReadout({ rows }: { rows: SeverityCount[] }) {
  const { t } = useTranslation()
  const total = rows.reduce((sum, row) => sum + row.count, 0)
  const max = Math.max(...rows.map(row => row.count), 1)
  const segments = rows.map((row, index) => ({
    severity: row.severity,
    share: row.count / Math.max(total, 1),
    x: rows.slice(0, index).reduce((sum, before) => sum + before.count, 0) / Math.max(total, 1),
  }))
  const pct = (value: number) => `${(value * 100).toFixed(3)}%`
  return (
    <div>
      <svg className="sec-sev-bar" width="100%" height="8" aria-hidden="true" focusable="false">
        {segments.map(segment => (
          <rect key={segment.severity} data-sev={severityTone(segment.severity)} x={pct(segment.x)} width={pct(segment.share)} height="8" />
        ))}
        {segments.slice(1).map(segment => (
          <rect key={`gap-${segment.severity}`} className="sec-sev-gap" x={pct(segment.x)} width="2" height="8" transform="translate(-1 0)" />
        ))}
      </svg>
      <ul className="sec-sev-rows">
        {rows.map(row => {
          const word = t(`security.${row.severity}`, { defaultValue: row.severity })
          return (
            <li key={row.severity} data-severity={row.severity} className="sec-sev-row">
              <SeverityWord severity={row.severity} />
              <Meter value={row.count} max={max} format={{ style: 'decimal' }} aria-label={`${t('security.totalVulnerabilities')} · ${word}`}>
                <MeterTrack className="h-1.5">
                  <MeterIndicator className="sec-sev-meter-fill" data-sev={severityTone(row.severity)} />
                </MeterTrack>
              </Meter>
              <b>{row.count}</b>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
