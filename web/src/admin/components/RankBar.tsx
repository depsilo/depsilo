import { useId } from 'react'

import './admin-parts.css'

/**
 * A rank bar (R-MOD-28, spec §6 "Compact table"): a 6px `--viz-track` track
 * with radius 3 and the row's share of the widest row, clipped by the track so
 * only the start is rounded. Decorative: the figure beside it carries the
 * value. `neutral` (sizes, composition) or `fetched` (upstream fetches).
 * Width comes from the cell or the caller's class.
 */
export default function RankBar({ ratio, tone = 'neutral', className }: { ratio: number; tone?: 'neutral' | 'fetched'; className?: string }) {
  const clip = `admin-rank-${useId().replace(/[^\w-]/g, '')}`
  const share = Math.min(1, Math.max(0, ratio))
  return (
    <svg className={className ? `admin-rank ${className}` : 'admin-rank'} data-tone={tone} width="100%" height="6" aria-hidden="true" focusable="false">
      <clipPath id={clip}>
        <rect width="100%" height="6" rx="3" />
      </clipPath>
      <rect className="admin-rank-track" width="100%" height="6" rx="3" />
      {share > 0 && <rect className="admin-rank-fill" width={`${(share * 100).toFixed(3)}%`} height="6" clipPath={`url(#${clip})`} />}
    </svg>
  )
}
