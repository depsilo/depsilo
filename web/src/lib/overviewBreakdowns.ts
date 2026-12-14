/**
 * Breakdown tables of the Overview (R-MOD-19 to R-MOD-21, R-MOD-30 to
 * R-MOD-33): Top packages, Ecosystems and the Storage composition, with the
 * row caps that include an aggregate row (R-MOD-31). Values are formatted
 * strings; bars are ratios the view draws only where `bars` is true.
 */
import type { CacheTypeBreakdown, DashboardBreakdownEcosystem, DashboardBreakdownPackage } from './adminApi.types'
import { formatBytes, formatCount, formatMsColumn, formatPercent, PLACEHOLDER } from './numberFormat'
import type { TextRef } from './textRef'

/** R-MOD-31: visible rows per table, the aggregate row included (Top packages has none). */
export const ROW_CAPS = { packages: 8, ecosystems: 8, composition: 7, fetches: 4 } as const

export interface Capped<T> {
  /** The rows shown as themselves. */
  rows: T[]
  /** The rows folded into the aggregate row; empty when everything fits. */
  rest: T[]
}

/** R-MOD-31: past the cap, the last visible slot becomes the aggregate of the rest. */
export function capRows<T>(rows: readonly T[], cap: number): Capped<T> {
  if (rows.length <= cap) return { rows: [...rows], rest: [] }
  const keep = Math.max(0, cap - 1)
  return { rows: rows.slice(0, keep), rest: rows.slice(keep) }
}

/** A split rank bar (R-CHART-2): both parts as shares of the widest row's total. */
export interface SplitRank {
  hit: number
  fetched: number
}

function splitRank(hitBytes: number, fetchedBytes: number, widest: number): SplitRank {
  if (widest <= 0) return { hit: 0, fetched: 0 }
  return { hit: Math.max(0, hitBytes) / widest, fetched: Math.max(0, fetchedBytes) / widest }
}

/** From-cache share in its own cell: 0 digits, `<1%` and `>99%` at the ends, PLACEHOLDER without bytes. */
function cacheShare(hitBytes: number, totalBytes: number): string {
  return totalBytes > 0 ? formatPercent(Math.max(0, hitBytes) / totalBytes, 0) : PLACEHOLDER
}

export interface PackageRow {
  key: string
  name: string
  ecosystem: string
  requests: string
  downloaded: string
  share: string
  bar: SplitRank | null
}

/**
 * R-MOD-19 to R-MOD-21: server order (total bytes), 8 rows, no aggregate.
 * The split rank bar only with two or more rows (sparse: one row, no bar).
 * Replaces the row shaping in BreakdownCards.tsx (PACKAGE_ROWS).
 */
export function buildPackageRows(packages: readonly DashboardBreakdownPackage[] | undefined, locale = 'en'): PackageRow[] {
  const rows = (packages ?? []).slice(0, ROW_CAPS.packages)
  const widest = Math.max(0, ...rows.map(row => row.total_bytes))
  const bars = rows.length >= 2
  return rows.map(row => ({
    key: `${row.ecosystem}:${row.package_name}`,
    name: row.package_name,
    ecosystem: row.ecosystem,
    requests: formatCount(row.requests, locale),
    downloaded: formatBytes(row.total_bytes, locale),
    share: cacheShare(row.hit_bytes, row.total_bytes),
    bar: bars ? splitRank(row.hit_bytes, row.total_bytes - row.hit_bytes, widest) : null,
  }))
}

export interface EcosystemRow {
  key: string
  /** The ecosystem id, or null on the aggregate row. */
  ecosystem: string | null
  /** 其余 {{count}} 个生态 on the aggregate row. */
  aggregate: TextRef | null
  requests: string
  downloaded: string
  share: string
  bar: SplitRank | null
  /** Integer ms (R-ENC-11); PLACEHOLDER for a side without samples and on the aggregate row. */
  hitLatency: string
  fetchedLatency: string
}

export interface EcosystemTable {
  rows: EcosystemRow[]
  /** R-MOD-32: the 缓存 / 回源 legend shows only while split bars are drawn. */
  legend: boolean
}

/**
 * R-MOD-30 to R-MOD-32: rows by hit + fetched bytes, cap 8 with the
 * aggregate, a split bar only with two or more ecosystems. Replaces
 * ECOSYSTEM_ROWS and the `moreEcosystems` note in BreakdownCards.tsx.
 */
export function buildEcosystemTable(ecosystems: readonly DashboardBreakdownEcosystem[] | undefined, locale = 'en'): EcosystemTable {
  const bytes = (row: DashboardBreakdownEcosystem) => row.hit_bytes + row.miss_bytes
  const sorted = (ecosystems ?? []).toSorted((a, b) => bytes(b) - bytes(a) || a.ecosystem.localeCompare(b.ecosystem))
  const { rows, rest } = capRows(sorted, ROW_CAPS.ecosystems)
  const legend = sorted.length >= 2
  const widest = Math.max(0, ...sorted.map(bytes))
  const latency = (samples: number, ms: number) => (samples > 0 ? formatMsColumn(ms, locale) : PLACEHOLDER)
  const shaped: EcosystemRow[] = rows.map(row => ({
    key: row.ecosystem,
    ecosystem: row.ecosystem,
    aggregate: null,
    requests: formatCount(row.hit_requests + row.miss_requests, locale),
    downloaded: formatBytes(bytes(row), locale),
    share: cacheShare(row.hit_bytes, bytes(row)),
    bar: legend ? splitRank(row.hit_bytes, row.miss_bytes, widest) : null,
    hitLatency: latency(row.hit_requests, row.avg_hit_latency_ms),
    fetchedLatency: latency(row.miss_requests, row.avg_miss_latency_ms),
  }))
  if (rest.length > 0) {
    const hit = rest.reduce((sum, row) => sum + row.hit_bytes, 0)
    const total = rest.reduce((sum, row) => sum + bytes(row), 0)
    shaped.push({
      key: 'more',
      ecosystem: null,
      aggregate: { key: 'overview.moreEcosystems', params: { count: rest.length, value: formatCount(rest.length, locale) } },
      requests: formatCount(rest.reduce((sum, row) => sum + row.hit_requests + row.miss_requests, 0), locale),
      downloaded: formatBytes(total, locale),
      share: cacheShare(hit, total),
      bar: null,
      hitLatency: PLACEHOLDER,
      fetchedLatency: PLACEHOLDER,
    })
  }
  return { rows: shaped, legend }
}

export interface CompositionRow {
  key: string
  /** The cache type, or null on the aggregate row. */
  type: string | null
  /** 其余 {{count}} 类 on the aggregate row. */
  aggregate: TextRef | null
  used: string
  objects: string
  /** R-MOD-33: neutral rank bar (0..1 of the largest type); null for a single row and on the aggregate row. */
  rank: number | null
}

/**
 * R-MOD-33: Storage composition by used bytes, cap 7 with the aggregate.
 * Replaces TYPE_ROWS in StorageCard.tsx.
 */
export function buildCompositionRows(types: readonly CacheTypeBreakdown[] | undefined, locale = 'en'): CompositionRow[] {
  const sorted = (types ?? []).toSorted((a, b) => b.size - a.size || a.type.localeCompare(b.type))
  const { rows, rest } = capRows(sorted, ROW_CAPS.composition)
  const widest = Math.max(0, ...sorted.map(row => row.size))
  const bars = sorted.length >= 2 && widest > 0
  const shaped: CompositionRow[] = rows.map(row => ({
    key: row.type,
    type: row.type,
    aggregate: null,
    used: formatBytes(row.size, locale),
    objects: formatCount(row.file_count, locale),
    rank: bars ? Math.max(0, row.size) / widest : null,
  }))
  if (rest.length > 0) {
    shaped.push({
      key: 'more',
      type: null,
      aggregate: { key: 'overview.moreTypes', params: { count: rest.length, value: formatCount(rest.length, locale) } },
      used: formatBytes(rest.reduce((sum, row) => sum + row.size, 0), locale),
      objects: formatCount(rest.reduce((sum, row) => sum + row.file_count, 0), locale),
      rank: null,
    })
  }
  return shaped
}
