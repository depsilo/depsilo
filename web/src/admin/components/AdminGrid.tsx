import type { ComponentProps } from 'react'

import { cn } from '@/lib/utils'

import './admin-parts.css'

/**
 * Page grid layouts, by the content width (a container query, so a page
 * inside a narrower frame steps down on its own):
 *
 * - `main-side`: one column; from 1232px a main column and a 320-400px side
 *   column (a summary, a guide, quick actions) beside it.
 * - `side-main`: one column; from 1232px a 200-240px section nav or filter
 *   column before the main column (settings).
 * - `halves`: one column; two equal columns from 960px.
 * - `thirds`: one column; two from 960px, three from 1232px.
 * - `cards`: one column; two from 960px, three from 1232px, four from 1500px
 *   (repeated items such as per-ecosystem panels).
 *
 * Gaps are 12px; cells stretch, so panels in a row share top and bottom
 * edges. A child with `data-grid-span="full"` takes the whole row; one with
 * `data-grid-align="start"` keeps its own height.
 */
export type AdminGridLayout = 'main-side' | 'side-main' | 'halves' | 'thirds' | 'cards'

interface AdminGridProps extends ComponentProps<'div'> {
  layout: AdminGridLayout
}

export function AdminGrid({ layout, className, children, ...rest }: AdminGridProps) {
  return (
    <div className="admin-grid-frame">
      <div data-layout={layout} data-admin-grid className={cn('admin-grid', className)} {...rest}>
        {children}
      </div>
    </div>
  )
}
