// Width classes and the band-balancing facts of the Overview (spec §7, §9.3, §12.1 owner 8).
// Every function is pure: it reads width steps and size tokens, never a rendered
// height, so a data refresh cannot change a row count (no flicker).

import type { DashboardTrendPoint } from '@/lib/adminApi.types'
import { MIN_RATE_SAMPLES } from '@/lib/dashboardOverview'
import { SPARK_MIN_ACTIVE } from '@/lib/overviewChart'
import { fleetColumns } from '@/lib/overviewUpstreams'
import type { LiveRow } from '@/lib/overviewLive'

/** S ≤700, M 701-1143, L ≥1144 of the Overview's own width (R-LAYOUT-2). */
export type WidthClass = 'S' | 'M' | 'L'

export const WIDTH = { sMax: 700, mMax: 1143, narrowMMax: 975, gap: 12, tracks: 24 } as const

export function widthClass(width: number): WidthClass {
  return width <= WIDTH.sMax ? 'S' : width <= WIDTH.mMax ? 'M' : 'L'
}

/** B2 item columns: 3 at L, 2 at M, 1 at S (spec §6 Attention). */
export function attentionColumns(cls: WidthClass): 1 | 2 | 3 {
  return cls === 'L' ? 3 : cls === 'M' ? 2 : 1
}

/** The width of a block spanning `span` of the 24 tracks. */
export function spanWidth(containerWidth: number, span: number): number {
  const track = (containerWidth - (WIDTH.tracks - 1) * WIDTH.gap) / WIDTH.tracks
  return track * span + (span - 1) * WIDTH.gap
}

/** Upstream health's span: 24 alone (fresh), at S and at narrow M; 15 at L; 12 at M. */
export function fleetSpan(containerWidth: number, alone: boolean): number {
  if (alone || containerWidth <= WIDTH.narrowMMax) return 24
  return widthClass(containerWidth) === 'L' ? 15 : 12
}

/**
 * The compact Activity rule (spec §9.3, §12.1 owner 2): under 20 requests in
 * the range, or under 3 non-zero buckets, the plot stays at 148px and the
 * traffic row shrinks. Activity and Live read this one value.
 */
export function isActivityCompact(points: readonly Pick<DashboardTrendPoint, 'requests'>[]): boolean {
  let total = 0
  let active = 0
  for (const point of points) {
    total += point.requests
    if (point.requests > 0) active++
  }
  return total < MIN_RATE_SAMPLES || active < SPARK_MIN_ACTIVE
}

/** Size tokens from admin/admin-theme.css (`--ui-panel-head`, `--ui-target`, `--ui-row`, `--ui-head`); coarse pointers differ. */
export interface SizeTokens {
  head: number
  slot: number
  row: number
  tableHead: number
}

export const FINE_TOKENS: SizeTokens = { head: 36, slot: 24, row: 24, tableHead: 28 }

/** The Live panel's fixed top: 42 for the readouts, 24 for an idle or unavailable line, +32 with the 30-minute strip. */
export function liveTop(row: LiveRow): number {
  if (row.kind !== 'rates') return 24
  return 42 + (row.spark.some(value => value > 0) ? 32 : 0)
}

/**
 * Live request slots (spec §9.3; specimen traffic.js `liveSlots`): 8, or
 * beside a compact Activity as many as end the row at Activity's minimum:
 * clamp(floor((actMin - fixed) / slot), 4, 8) with actMin = head + 8 + 178 + 12
 * and fixed = head + 8 + top + 8 + 12.
 */
export function liveSlots(args: { compact: boolean; top: number; tokens: SizeTokens }): number {
  if (!args.compact) return 8
  const { head, slot } = args.tokens
  const activityMin = head + 8 + 178 + 12
  const fixed = head + 8 + args.top + 8 + 12
  return Math.min(8, Math.max(4, Math.floor((activityMin - fixed) / slot)))
}

/** Fleet columns balanced column-major (13 → 5/4/4); the first column is the tallest. */
export function balanceColumns(count: number, columns: number): number[] {
  const base = Math.floor(count / columns)
  const extra = count % columns
  return Array.from({ length: columns }, (_, index) => base + (index < extra ? 1 : 0))
}

/** The fleet legend leaves the header bar for the body under a 710px panel (960 in English: spec §7, §10). */
export function fleetKeyInBody(panelWidth: number, english: boolean): boolean {
  return panelWidth < (english ? 960 : 710)
}

export interface FleetGeometry {
  span: number
  columns: 1 | 2 | 3 | 4
  rows: number
  keyInBody: boolean
}

/** The fleet's columns and rows from the Overview width and the number of ecosystem rows. */
export function fleetGeometry(args: { containerWidth: number; alone: boolean; groups: number; english: boolean }): FleetGeometry {
  const span = fleetSpan(args.containerWidth, args.alone)
  const panel = spanWidth(args.containerWidth, span)
  const columns = fleetColumns(panel - 24)
  const rows = balanceColumns(args.groups, columns)[0] ?? 0
  return { span, columns, rows, keyInBody: fleetKeyInBody(panel, args.english) }
}

/**
 * Fetches by upstream row cap (spec §6, specimen fleet.js `fetchesCap`).
 * Paired with the fleet: clamp(floor((fleetH - fixed) / row), 4, 8), fleetH =
 * head + 8 + rows × row + (key in body ? 26 : 0) + 12, fixed = head +
 * tableHead + (background line ? 24 : 0) + 8. Alone: 6 at narrow M, 4 at S.
 */
export function fetchesCap(args: { containerWidth: number; fleet: FleetGeometry; background: boolean; tokens: SizeTokens }): number {
  const { containerWidth, fleet, tokens } = args
  if (containerWidth <= WIDTH.narrowMMax) return containerWidth <= WIDTH.sMax ? 4 : 6
  const fleetHeight = tokens.head + 8 + fleet.rows * tokens.row + (fleet.keyInBody ? 26 : 0) + 12
  const fixed = tokens.head + tokens.tableHead + (args.background ? 24 : 0) + 8
  return Math.min(8, Math.max(4, Math.floor((fleetHeight - fixed) / tokens.row)))
}
