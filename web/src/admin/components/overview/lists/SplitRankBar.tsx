import { useId } from 'react'

import type { SplitRank } from '@/lib/overviewBreakdowns'

/**
 * The split rank bar (R-CHART-2, R-MOD-20, OWNER Q16): a 6px `--viz-track`
 * track, radius 3, with the row's hit part then its fetched part, both as
 * shares of the widest row, a 1px panel gap between them. Decorative: the
 * downloaded and from-cache cells beside it carry the figures. The cell sets
 * the width (72px, 30 under a 430px table, gone under 400).
 */
export default function SplitRankBar({ bar }: { bar: SplitRank }) {
  const clip = `ls-rank-${useId().replace(/[^\w-]/g, '')}`
  const hit = Math.min(1, Math.max(0, bar.hit))
  const fetched = Math.min(1 - hit, Math.max(0, bar.fetched))
  const pct = (value: number) => `${(value * 100).toFixed(3)}%`
  return (
    <svg className="ls-rank" width="100%" height="6" aria-hidden="true" focusable="false">
      <clipPath id={clip}>
        <rect width="100%" height="6" rx="3" />
      </clipPath>
      <g clipPath={`url(#${clip})`}>
        <rect className="ls-rank-track" width="100%" height="6" />
        {hit > 0 && <rect className="ls-rank-hit" width={pct(hit)} height="6" />}
        {fetched > 0 && <rect className="ls-rank-fetched" x={pct(hit)} width={pct(fetched)} height="6" />}
        {hit > 0 && fetched > 0 && <rect className="ls-rank-gap" x={pct(hit)} width="1" height="6" />}
      </g>
    </svg>
  )
}
