import { useTranslation } from 'react-i18next'

import { columnPath } from './activityGeometry'
import { useBoxSize } from './useBoxSize'

const STRIP_HEIGHT = 24
const COLUMN_MAX = 8

/**
 * The neutral 30-minute strip (spec §6 Live, R-MOD-15, R-ENC-39): requests per
 * minute as `--viz-neutral` columns on a `--viz-axis` baseline, at most 8px
 * wide, the running minute mixed toward the panel. One measure, so no series
 * colour; every minute keeps its slot, so the first request moves nothing.
 */
export default function LiveSpark({ values }: { values: readonly number[] }) {
  const { t } = useTranslation()
  const [ref, size] = useBoxSize<HTMLDivElement>()
  const width = size.width
  const max = Math.max(1, ...values)
  const pitch = values.length > 0 ? width / values.length : 0
  const columnWidth = Math.min(COLUMN_MAX, Math.max(2, pitch * 0.6))
  return (
    <div className="live-strip" data-live-strip>
      <span className="live-strip-k" aria-hidden="true">{t('overview.liveSparkWindow')}</span>
      <div ref={ref} className="live-chart" role="img" aria-label={t('overview.liveSparkLabel')}>
        {width > 0 && (
          <svg width={width} height={STRIP_HEIGHT} viewBox={`0 0 ${width} ${STRIP_HEIGHT}`} aria-hidden="true" focusable="false">
            <line className="live-base" x1={0} x2={width} y1={STRIP_HEIGHT - 0.5} y2={STRIP_HEIGHT - 0.5} />
            {values.map((value, index) => {
              if (value <= 0) return null
              const height = Math.max(2, (value / max) * (STRIP_HEIGHT - 2))
              return (
                <path
                  key={index}
                  className="live-col"
                  data-current={index === values.length - 1 || undefined}
                  d={columnPath(index * pitch + (pitch - columnWidth) / 2, STRIP_HEIGHT - 1 - height, columnWidth, height, 1.5)}
                />
              )
            })}
          </svg>
        )}
      </div>
    </div>
  )
}
