import type { UpstreamItem } from '@/components/UpstreamCard'
import { upstreamStatus } from '@/lib/upstreamStatus'

export type UpstreamGroup = { adapter: string; items: UpstreamItem[]; wide: boolean }

/**
 * Every ecosystem is a half-width panel of stacked rows, packed in two
 * masonry columns (one rhythm, no holes). Only the sole ecosystem takes the
 * whole width; its rows then sit in columns.
 */
export function layoutGroups(entries: ReadonlyArray<[string, UpstreamItem[]]>): UpstreamGroup[] {
  return entries.map(([adapter, items]) => ({ adapter, items, wide: entries.length === 1 }))
}

export function groupTone(items: UpstreamItem[]): 'danger' | 'warning' | undefined {
  const states = items.map(item => upstreamStatus(item))
  if (states.includes('failed')) return 'danger'
  if (states.includes('degraded')) return 'warning'
  return undefined
}
