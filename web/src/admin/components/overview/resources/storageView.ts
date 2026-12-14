import type { CompositionRow } from '@/lib/overviewBreakdowns'

/** What the Storage panel's upper part shows (spec §6 "Storage (B8)", §8 B8). */
export type CompositionBody = 'loading' | 'error' | 'empty' | 'rows'

/**
 * The composition (GET /admin/cache/distribution, a live GROUP BY over every
 * cache entry) is the Storage panel's truth. The inventory (GET
 * /admin/runtime) samples the same table through a 15 s memo, so right after
 * the cache is emptied it can still count objects: with no composition rows
 * the panel says 尚无缓存内容 (`empty`) and shows no inventory counts beside
 * it (showInventoryCounts).
 */
export function compositionBody(query: { hasData: boolean; pending: boolean }, rowCount: number): CompositionBody {
  if (!query.hasData) return query.pending ? 'loading' : 'error'
  return rowCount > 0 ? 'rows' : 'empty'
}

/** Inventory counts stand beside a composition only; beside 尚无缓存内容 they could be stale. */
export function showInventoryCounts(body: CompositionBody): boolean {
  return body !== 'empty'
}

/**
 * The count for 其余 N 个生态尚无缓存内容 under a short composition (1 or 2
 * rows): configured ecosystems (distinct Upstream adapter types) with no
 * cached content. Zero when the list is long enough to fill the panel, when
 * it ends in an aggregate row, or when the configured set is unknown.
 */
export function compositionRestCount(rows: readonly CompositionRow[], configured: readonly string[] | undefined): number {
  if (!configured || rows.length === 0 || rows.length > 2 || rows.some(row => row.type === null)) return 0
  const cached = new Set(rows.map(row => row.type))
  return new Set(configured.filter(id => !cached.has(id))).size
}
