/** Band widths (public-kpi.css): s phones, m tablets, l laptops and narrow windows, w wide content. */
type BandWidth = 's' | 'm' | 'l' | 'w'
const WIDTHS: readonly BandWidth[] = ['s', 'm', 'l', 'w']

/** A tile's place in the band: how many tracks it spans and the widths it is hidden at. */
export interface PublicKpiSlot {
  id: string
  span?: number
  hide?: readonly BandWidth[]
}

/** The band's shapes; the track counts per width match public-kpi.css. */
export const PUBLIC_KPI_LAYOUTS = {
  strip: { s: 2, m: 3, l: 5, w: 9 },
  status: { s: 2, m: 3, l: 6, w: 6 },
} as const satisfies Record<string, Record<BandWidth, number>>
export type PublicKpiLayout = keyof typeof PUBLIC_KPI_LAYOUTS

export interface PublicKpiPlacement {
  /** Widths at which the tile starts a row (no vertical rule before it). */
  first: string
  /** Widths at which the tile sits below the first row (a row rule above it). */
  below: string
  hide?: string
}

/**
 * Where every tile falls at each band width, so the inset vertical rules
 * skip the first tile of a row and the row rules start at the second row,
 * as the Overview's KPI band draws them.
 */
export function placePublicKpis(layout: PublicKpiLayout, slots: readonly PublicKpiSlot[]): Record<string, PublicKpiPlacement> {
  const first: Record<string, BandWidth[]> = {}
  const below: Record<string, BandWidth[]> = {}
  for (const width of WIDTHS) {
    const columns = PUBLIC_KPI_LAYOUTS[layout][width]
    let column = 0
    let row = 0
    for (const slot of slots) {
      if (slot.hide?.includes(width)) continue
      const span = Math.min(slot.span ?? 1, columns)
      if (column + span > columns) {
        column = 0
        row += 1
      }
      if (column === 0) (first[slot.id] ??= []).push(width)
      if (row > 0) (below[slot.id] ??= []).push(width)
      column += span
    }
  }
  return Object.fromEntries(slots.map(slot => [slot.id, {
    first: (first[slot.id] ?? []).join(' '),
    below: (below[slot.id] ?? []).join(' '),
    hide: slot.hide?.join(' '),
  }]))
}
