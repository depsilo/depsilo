import { useTranslation } from 'react-i18next'

import type { SeverityBar as SeverityModel } from '@/lib/overviewResources'

/**
 * R-MOD-38: the 8px segmented severity bar (fixed order, lengths by count,
 * 2px surface gaps, outer radius 4, zero segments not drawn) and its legend
 * in the same order (8px swatches, word muted, count ink 600; 未知 only above
 * zero). The bar is decorative; the legend is the readable list.
 */
export default function SeverityBar({ model }: { model: SeverityModel }) {
  const { t } = useTranslation()
  const segments = model.segments.map((segment, index) => ({
    ...segment,
    x: model.segments.slice(0, index).reduce((sum, before) => sum + before.share, 0),
  }))
  const pct = (value: number) => `${(value * 100).toFixed(3)}%`

  return (
    <>
      <svg className="rs-sev" width="100%" height="8" aria-hidden="true" focusable="false">
        {segments.map(segment => (
          <rect key={segment.severity} className="rs-sev-seg" data-sev={segment.severity} x={pct(segment.x)} width={pct(segment.share)} height="8" />
        ))}
        {segments.slice(1).map(segment => (
          <rect key={`gap-${segment.severity}`} className="rs-sev-gap" x={pct(segment.x)} width="2" height="8" transform="translate(-1 0)" />
        ))}
      </svg>
      <ul className="rs-sev-legend" aria-label={t('overview.severityDistribution')}>
        {model.legend.map(item => (
          <li key={item.severity} data-sev={item.severity}>
            <i className="rs-swatch" data-sev={item.severity} aria-hidden="true" />
            {t(`security.${item.severity}`)}
            {' '}
            <b>{item.count}</b>
          </li>
        ))}
      </ul>
    </>
  )
}
