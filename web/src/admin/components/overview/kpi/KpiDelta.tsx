import type { Ref } from 'react'
import { useTranslation } from 'react-i18next'

import type { KpiDelta as KpiDeltaModel } from '@/lib/overviewKpis'

import { useResolveText } from '../format'

/**
 * Row 1's delta, right-aligned 12/18 500 (spec §6, R-KPI-4): ok text when
 * better and danger text when worse beyond the dead band, `--foreground-2`
 * for a neutral flow, muted `持平` when flat. Arrows carry the direction, so
 * colour never stands alone. The sentence (较前 24 小时上升 8%) is the
 * accessible text and the `title`; when the row has no room the visible text
 * yields and the sentence stays.
 */
export function KpiDelta({ delta, yielded, textRef }: { delta: KpiDeltaModel; yielded: boolean; textRef?: Ref<HTMLSpanElement> }) {
  const { t } = useTranslation()
  const resolve = useResolveText()
  const sentence = resolve(delta.sentence)
  const tone = delta.direction === 'flat' ? 'flat' : delta.tone
  return (
    <span className="kpi-delta" data-tone={tone} data-yield={yielded || undefined} title={sentence} data-tile-delta>
      <span ref={textRef} className="kpi-delta-text" aria-hidden="true">
        {delta.direction === 'flat' ? t('overview.deltaFlat') : delta.text}
      </span>
      <span className="sr-only">{sentence}</span>
    </span>
  )
}
