import { useId } from 'react'

/**
 * A rank bar in the fetched role (R-MOD-28, spec §6 "Compact table"): a 6px
 * `--viz-track` track with radius 3 and the row's share of the widest row,
 * clipped by the track so only the start is rounded. Decorative: the number
 * in the cell before it carries the value. Width comes from the cell (72px,
 * 30 when the table is under 430px wide).
 */
export default function RankBar({ ratio }: { ratio: number }) {
  const clip = `ov-rank-${useId().replace(/[^\w-]/g, '')}`
  const share = Math.min(1, Math.max(0, ratio))
  return (
    <svg className="ov-rank" width="100%" height="6" aria-hidden="true" focusable="false">
      <clipPath id={clip}>
        <rect width="100%" height="6" rx="3" />
      </clipPath>
      <rect className="ov-rank-track" width="100%" height="6" rx="3" />
      {share > 0 && <rect className="ov-rank-fill" width={`${share * 100}%`} height="6" clipPath={`url(#${clip})`} />}
    </svg>
  )
}
