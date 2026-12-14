import { CHART_GEOMETRY } from '@/lib/overviewChart'

/**
 * The KPI tile fit rule (spec dir-b §6, R-KPI-3), measured after fonts load.
 * Row 2 holds the value and the 44x20 mark; row 1 the label and the delta.
 * When row 2 overflows the mark yields; when row 1 overflows the delta yields
 * (it stays as screen-reader text and in the tile's title). The value never
 * shrinks. Widths are natural widths, so the result never depends on what
 * already yielded and cannot oscillate.
 */
export interface TileWidths {
  /** Inner width of row 1 (label + delta). */
  row1: number
  /** Natural width of the label button, tone icon included. */
  label: number
  /** Natural width of the visible delta text; 0 without a delta. */
  delta: number
  /** Inner width of row 2 (value + mark). */
  row2: number
  /** Natural width of the value (prefix, figure and unit). */
  value: number
  /** True when the tile has a mark at all. */
  hasMark: boolean
}

export interface TileFit {
  markYields: boolean
  deltaYields: boolean
}

/** Row 1 gap between the label and the delta; row 2 gap between the value and the mark. */
export const FIT_GAPS = { row1: 8, row2: 6 } as const
/** The mark slot is 44x20 at every width (CHART_GEOMETRY.sparkWidth). */
export const MARK_WIDTH = CHART_GEOMETRY.sparkWidth
/** Sub-pixel layout noise allowed before a row counts as overflowing. */
const TOLERANCE = 0.5

export function fitTile(widths: TileWidths): TileFit {
  const markYields = widths.hasMark && widths.value + FIT_GAPS.row2 + MARK_WIDTH > widths.row2 + TOLERANCE
  const deltaYields = widths.delta > 0 && widths.label + FIT_GAPS.row1 + widths.delta > widths.row1 + TOLERANCE
  return { markYields, deltaYields }
}
