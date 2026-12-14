import type { DashboardRange } from '@/lib/adminApi.types'
import type { OverviewLayoutState } from '@/lib/overviewState'

import type { WidthClass } from './balance'
import type { NumberLocale } from './format'

/**
 * Facts the page computes once and hands to every panel. Panels build their
 * own models from the foundation modules (src/lib/overview*.ts) with these.
 */
export interface PanelContext {
  /** The range the operator selected in B0. */
  range: DashboardRange
  /** The range of the overview payload on screen; differs from `range` while switching. */
  dataRange: DashboardRange
  /** The page clock (ms) for ages and anchors; ticks with the refresh cadence. */
  nowMs: number
  locale: NumberLocale
  /** deriveOverviewState().layout, held through a range switch (R-STATE-6). */
  layout: OverviewLayoutState
  /**
   * The layout skeletons are sized for: `layout` once known; while loading,
   * the last settled layout this browser remembered (shapeMemory), else
   * 'loading' (the busy geometry).
   */
  shape: OverviewLayoutState
  /** Trouble combines with sparse or busy; panels mirror B2 items, never add one. */
  trouble: boolean
  /** The selected range is loading and the previous values are shown (正在切换统计周期). */
  switching: boolean
  /** Width class of the Overview container: S ≤700, M 701-1143, L ≥1144. */
  widthClass: WidthClass
}

/** A failed initial read: the panel shows its error state with a retry. */
export interface PanelFailure {
  /** 403: the operator lacks the permission (common.permissionDenied), else the panel's unavailable phrase. */
  permission: boolean
  onRetry: () => void
}
