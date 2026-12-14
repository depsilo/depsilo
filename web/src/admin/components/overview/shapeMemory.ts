import { useEffect, type RefObject } from 'react'

import type { OverviewLayoutState } from '@/lib/overviewState'

/**
 * The shape of the last settled Overview, remembered in this browser so the
 * next cold load draws its skeletons at that shape instead of the busy one
 * (spec §8 sizes the first-visit skeleton for a busy instance; an idle
 * instance then jumped by up to 208px when its data arrived).
 *
 * Only geometry is kept, never a figure: the layout (sizes the B7 and B8
 * skeleton rows), the compact Activity flag and the Live top height (size
 * B5), the number of ecosystem rows in the fleet and the background-fetch
 * line of Fetches by upstream (size B6), the B1/B2 context line's height,
 * and the height of the delta baseline line that stood alone under the B2
 * panel. B2 itself is never reserved (R-STATE-5, spec §8): a page that
 * settled in trouble moves the blocks below down by B2's height when the
 * status arrives. A stale memory costs one shifted first paint, as before; a
 * missing or unreadable store falls back to the busy geometry.
 */
export interface OverviewShape {
  layout: Extract<OverviewLayoutState, 'sparse' | 'busy' | 'empty-period'>
  compact: boolean
  /** balance.liveTop of the settled Live row: 24, 42 or 74. */
  liveTop: 24 | 42 | 74
  /** Distinct ecosystems in the fleet. */
  groups: number
  /** Fetches by upstream carries the background-fetch line. */
  background: boolean
  /** Fetches by upstream's table rows (the aggregate included). */
  fetchesRows: number
  /** The context line's reserved height: none, one 24px line, or the 28px info line. */
  context: 0 | 24 | 28
  /** The delta baseline line that stood alone under the B2 panel: none, 24 or 28. */
  baseline: 0 | 24 | 28
}

/** The parts of a shape measured from the rendered page, not planned. */
type Measured = 'context' | 'fetchesRows' | 'baseline'

const KEY = 'depsilo-overview-shape'
const LAYOUTS = new Set(['sparse', 'busy', 'empty-period'])

let cached: string | null | undefined

/** A stored shape, validated; null when absent or malformed. */
export function parseShape(raw: string | null): OverviewShape | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<OverviewShape>
    if (!value || !LAYOUTS.has(String(value.layout))) return null
    if (typeof value.compact !== 'boolean' || typeof value.background !== 'boolean' || ![24, 42, 74].includes(Number(value.liveTop))) return null
    if (!Number.isInteger(value.groups) || Number(value.groups) < 0 || Number(value.groups) > 64) return null
    if (![0, 24, 28].includes(Number(value.context))) return null
    if (!Number.isInteger(value.fetchesRows) || Number(value.fetchesRows) < 0 || Number(value.fetchesRows) > 8) return null
    // A shape stored before the baseline was remembered reserves no line.
    const baseline = Number(value.baseline ?? 0)
    if (![0, 24, 28].includes(baseline)) return null
    return { ...(value as OverviewShape), baseline: baseline as OverviewShape['baseline'] }
  } catch {
    return null
  }
}

/** The remembered shape, or null on a first visit or when storage is unavailable. */
export function readShape(): OverviewShape | null {
  if (cached === undefined) {
    try {
      cached = window.localStorage.getItem(KEY)
    } catch {
      cached = null
    }
  }
  return parseShape(cached)
}

function writeShape(shape: OverviewShape): void {
  const raw = JSON.stringify(shape)
  if (raw === cached) return
  cached = raw
  try {
    window.localStorage.setItem(KEY, raw)
  } catch {
    // Private windows and blocked storage: the next load uses the busy geometry.
  }
}

/** A measured context-line height as the reservation a loading page makes (wrapped lines reserve one line). */
export function contextReserve(height: number): OverviewShape['context'] {
  if (height <= 0) return 0
  return height >= 28 ? 28 : 24
}

/**
 * Remember the settled shape after each render that has one. `shape` is null
 * while anything that decides the geometry is still loading, switching or
 * stale. The context height and the Fetches row count are read from the
 * rendered page after layout (the grid that holds the context slot).
 */
export function useRememberShape(shape: Omit<OverviewShape, Measured> | null, contextRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const slot = contextRef.current
    if (!shape || !slot) return
    const grid = slot.parentElement
    const fetches = grid?.querySelector<HTMLElement>('[data-dashboard-origin-upstreams]')
    const fetchesRows = Number(fetches?.dataset.fetchesRows ?? 0)
    const baseline = grid?.querySelector('[data-ov-slot="baseline"]')
    writeShape({
      ...shape,
      context: contextReserve(Math.round(slot.getBoundingClientRect().height)),
      fetchesRows: Number.isInteger(fetchesRows) ? Math.min(8, Math.max(0, fetchesRows)) : 0,
      baseline: baseline ? contextReserve(Math.round(baseline.getBoundingClientRect().height)) : 0,
    })
  })
}
