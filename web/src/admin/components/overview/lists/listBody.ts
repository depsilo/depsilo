import type { DashboardRange } from '@/lib/adminApi.types'
import { rangeLabelKey } from '@/lib/dashboardOverview'
import { ROW_CAPS } from '@/lib/overviewBreakdowns'
import type { OverviewLayoutState } from '@/lib/overviewState'

/** What a B7 table body shows (spec §8 B7 row, R-IA-10). */
export type ListBody = 'loading' | 'error' | 'empty' | 'rows'

/**
 * The body state of a breakdown list. A payload on screen always wins (a
 * failed refresh or a range switch keeps it); without one, a pending read is
 * the skeleton and a failed read the error state.
 */
export function listBody(query: { hasData: boolean; pending: boolean }, rowCount: number): ListBody {
  if (!query.hasData) return query.pending ? 'loading' : 'error'
  return rowCount > 0 ? 'rows' : 'empty'
}

/**
 * Skeleton rows at the loaded geometry (R-STATE-5): sparse pages hold one
 * row (the 96px band), every other layout the table's cap.
 */
export function skeletonRows(layout: OverviewLayoutState, cap: number = ROW_CAPS.packages): number {
  return layout === 'sparse' ? 1 : layout === 'empty-period' ? 1 : cap
}

/** The range chip names the range of the payload on screen (全部时间 for all time, as B0). */
export function rangeChipKey(range: DashboardRange): string {
  return range === 'all' ? 'filters.timeAll' : rangeLabelKey(range)
}
