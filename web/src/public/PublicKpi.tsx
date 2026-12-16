import type { ReactNode } from 'react'

import Icon from '@/components/Icon'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

import type { PublicKpiLayout, PublicKpiPlacement } from './publicKpiLayout'

import './public-kpi.css'

interface PublicKpiBandProps {
  layout: PublicKpiLayout
  /** Names the band for assistive technology (the band has no header bar). */
  label: string
  busy?: boolean
  children: ReactNode
  className?: string
  [hook: `data-${string}`]: unknown
}

/** A KPI band in the Overview's shape: one Card, 96px tiles, inset rules, no header bar. */
export function PublicKpiBand({ layout, label, busy, children, className, ...rest }: PublicKpiBandProps) {
  return (
    <Card render={<section aria-label={label} aria-busy={busy || undefined} />} className={cn('pk-band', className)} {...rest}>
      <div className="pk-grid" data-pk-layout={layout}>{children}</div>
    </Card>
  )
}

interface PublicKpiTileProps {
  id: string
  placement: PublicKpiPlacement
  /** Tracks to span; `all` fills the row (a band's only tile). */
  span?: number | 'all'
  label: ReactNode
  /** The figure (24/28 tabular) or, with `word`, a state phrase (16/24). */
  value: ReactNode
  word?: boolean
  /** The value is a placeholder: 400 weight, muted. */
  empty?: boolean
  /** A 48x20 mark after the value (a spark); it narrows before the figure clips. */
  mark?: ReactNode
  /** One 12/18 context line; text that does not fit ends in an ellipsis. */
  context?: ReactNode
  tone?: 'warning' | 'danger'
  /** `false` when the label already carries its own status mark. */
  toneIcon?: boolean
  loading?: boolean
  [hook: `data-${string}`]: unknown
}

/** Plain text that may not fit its track ends in an ellipsis and keeps its full wording as a tooltip. */
function clip(node: ReactNode) {
  return typeof node === 'string' ? <span className="pk-clip" title={node}>{node}</span> : node
}

/**
 * One tile: rows 18 / 28 / 18 with 4px gaps (label, value and mark, one
 * context line), the Overview tile's geometry. A toned tile takes a 2px tone
 * rule along its top; its words carry the tone as well.
 */
export function PublicKpiTile({ id, placement, span, label, value, word, empty, mark, context, tone, toneIcon = true, loading, ...rest }: PublicKpiTileProps) {
  return (
    <div
      className="pk-tile"
      data-tile={id}
      data-span={span === 'all' || (span && span > 1) ? span : undefined}
      data-pk-first={placement.first || undefined}
      data-pk-below={placement.below || undefined}
      data-pk-hide={placement.hide || undefined}
      data-tone={tone}
      aria-busy={loading || undefined}
      {...rest}
    >
      <div className="pk-r1">
        {loading ? <Skeleton className="pk-skel w-14" /> : (
          <>
            {tone && toneIcon && <Icon name={tone === 'danger' ? 'cancel' : 'warning'} className="pk-tone-icon" />}
            {label}
          </>
        )}
      </div>
      <div className="pk-r2">
        {loading ? <Skeleton className="pk-skel h-5 w-20" /> : (
          <>
            <span className="pk-value" data-word={word || undefined} data-empty={empty || undefined}>{word ? clip(value) : value}</span>
            {mark && <span className="pk-mark">{mark}</span>}
          </>
        )}
      </div>
      <div className="pk-r3">{loading ? <Skeleton className="pk-skel w-24" /> : clip(context)}</div>
    </div>
  )
}
