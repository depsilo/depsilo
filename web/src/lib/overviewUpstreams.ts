/**
 * Upstream panels of the Overview (R-MOD-22 to R-MOD-29, R-ENC-29): the
 * fleet chip counts by role, one fleet row per ecosystem with state marks and
 * the probe number, and the Fetches by upstream table with its aggregate row
 * and background line.
 */
import type { DashboardBreakdownUpstream, DashboardPeriod } from './adminApi.types'
import type { UpstreamHealthStatus } from './dashboardOverview'
import { formatBytes, formatCount, formatMsColumn, formatPercent, NBSP, PLACEHOLDER } from './numberFormat'
import { capRows, ROW_CAPS } from './overviewBreakdowns'
import type { FleetGroup } from './overviewCockpit'
import { fleetState, isSlowProbe, type FleetState } from './overviewThresholds'
import type { Text, TextRef } from './textRef'

export interface FleetCounts {
  /** Usable members in use: healthy or slow. */
  inUse: number
  /** Members in use with `healthy = false`. */
  down: number
  /** Members not in use, reachable or not. */
  standby: number
  /**
   * 13 在用 · 15 备用, or 1 不可用 · 12 在用 · 15 备用: a down count leads, so a
   * chip too narrow for the whole line cuts the standbys, never the problem.
   * Null with no Upstream.
   */
  label: TextRef | null
}

/**
 * R-MOD-26: chip counts by role, also the status dialog's 上游 13 在用 check.
 * Standbys are not counted as usable (the old Upstreams card did).
 */
export function fleetCounts(health: readonly Pick<UpstreamHealthStatus, 'state'>[]): FleetCounts {
  let inUse = 0
  let down = 0
  let standby = 0
  for (const member of health) {
    if (member.state === 'standby') standby += 1
    else if (member.state === 'unavailable') down += 1
    else inUse += 1
  }
  const label: TextRef | null = health.length === 0 ? null
    : down > 0 ? { key: 'overview.usableCountDown', params: { inUse, down, standby } }
    : { key: 'overview.usableCount', params: { inUse, standby } }
  return { inUse, down, standby, label }
}

/** R-MOD-23 state words (upstreamState.*), also the legend labels. */
export const FLEET_STATE_KEYS: Record<FleetState, string> = {
  healthy: 'overview.upstreamState.healthy',
  slow: 'overview.upstreamState.slow',
  unavailable: 'overview.upstreamState.unavailable',
  standby: 'overview.upstreamState.standby',
  'standby-unreachable': 'overview.upstreamState.standbyDown',
}

export interface FleetMark {
  key: string
  name: string
  state: FleetState
  /** One `title` line: name · state · probe ms · success rate (1 digit, only with observations). */
  line: Text[]
}

export interface FleetRow {
  ecosystem: string
  /** R-MOD-22: the in-use member's name, right-aligned; null when none is usable or the order is unknown. */
  primaryName: string | null
  /** Marks in selection order. */
  marks: FleetMark[]
  /** R-MOD-24: probe EMA in integer ms with grouping, or a muted PLACEHOLDER. */
  probe: string
  /** From SLOW_UPSTREAM_MS: warning text at weight 600, beside the row's triangle. */
  probeSlow: boolean
  /** Counts for the screen-reader `fleetSummary` (inUse counts healthy members only there). */
  counts: Record<'healthy' | 'slow' | 'unavailable' | 'standby', number>
}

/**
 * R-MOD-22 to R-MOD-25 from groupUpstreamFleet(): marks with the five states,
 * the probe number of the usable member answering for the ecosystem, and
 * the per-member title lines. Rendered by overview/FleetPanel.tsx.
 */
export function buildFleetRows(groups: readonly FleetGroup[], locale = 'en'): FleetRow[] {
  return groups.map(group => {
    const counts = { healthy: 0, slow: 0, unavailable: 0, standby: 0 }
    const marks = group.upstreams.map(member => {
      const state = fleetState(member)
      counts[state === 'standby-unreachable' ? 'standby' : state] += 1
      const line: Text[] = [member.name, { key: FLEET_STATE_KEYS[state] }]
      if (Number.isFinite(member.latencyMs) && member.latencyMs > 0) line.push(`${formatMsColumn(member.latencyMs, locale)}${NBSP}ms`)
      if (member.hasObservations) line.push(formatPercent(member.successRate, 1))
      return { key: member.key, name: member.name, state, line }
    })
    const probeMs = group.primaryLatencyMs
    return {
      ecosystem: group.ecosystem,
      primaryName: group.primaryName,
      marks,
      probe: probeMs === null ? PLACEHOLDER : formatMsColumn(probeMs, locale),
      // Slow is a state of a member in use (R-ENC-29); a standby answering for the row is never slow.
      probeSlow: isSlowProbe(probeMs) && marks.some(mark => mark.state === 'slow'),
      counts,
    }
  })
}

/** R-MOD-23: the legend lists the first four states and standby unreachable only while one exists. */
export function fleetLegend(rows: readonly Pick<FleetRow, 'marks'>[]): FleetState[] {
  const states: FleetState[] = ['healthy', 'slow', 'unavailable', 'standby']
  return rows.some(row => row.marks.some(mark => mark.state === 'standby-unreachable'))
    ? [...states, 'standby-unreachable'] : states
}

/** R-MOD-22: fleet columns by the fleet's own width, filled column-major. */
export function fleetColumns(width: number): 1 | 2 | 3 | 4 {
  if (!(width >= 360)) return 1
  if (width < 640) return 2
  return width < 960 ? 3 : 4
}

export interface FetchRow {
  key: string
  /** The upstream name, or null on the aggregate row. */
  name: string | null
  ecosystem: string | null
  /** 其余 {{count}} 个上游 on the aggregate row. */
  aggregate: TextRef | null
  bytes: string
  requests: string
  /** R-MOD-27: integer ms (R-ENC-11); a muted PLACEHOLDER when `miss_requests = 0` and on the aggregate row. */
  latency: string
  /** R-MOD-28: rank-bar length in the fetched role (0..1 of the largest row); only with two or more rows. */
  rank: number | null
}

export interface FetchesTable {
  /** not-collected: metering not measured (回源计量尚未启用); empty: 无回源. */
  state: 'not-collected' | 'empty' | 'rows'
  rows: FetchRow[]
  /** R-MOD-29: 其中后台 {{value}} 次 · {{bytes}}, the only home of background traffic. */
  background: TextRef | null
  /**
   * Spec §6: fewer rows than the cap holds, so one centred line says what the
   * space means (其余 {{value}} 个上游这段时间无回源); only with `configured`.
   */
  rest?: TextRef
}

/**
 * R-MOD-27 to R-MOD-29: rows with upstream requests in server order (bytes),
 * `cap` (default ROW_CAPS.fetches; the page passes balance.fetchesCap) with
 * the aggregate. `configured` (the configured Upstreams) adds the rest line. Cells are never split into client and
 * background parts. Rendered by
 * overview/FetchesPanel.tsx.
 */
export function buildFetchesByUpstream(args: {
  rows?: readonly DashboardBreakdownUpstream[]
  period?: Pick<DashboardPeriod, 'background_upstream_requests' | 'background_upstream_bytes'>
  measured: boolean
  locale?: string
  cap?: number
  configured?: number
}): FetchesTable {
  const locale = args.locale ?? 'en'
  if (!args.measured) return { state: 'not-collected', rows: [], background: null }
  const source = (args.rows ?? []).filter(row => row.upstream_requests > 0)
  const { rows, rest } = capRows(source, Math.max(1, args.cap ?? ROW_CAPS.fetches))
  const widest = Math.max(0, ...source.map(row => row.upstream_bytes))
  const bars = source.length >= 2 && widest > 0
  const shaped: FetchRow[] = rows.map(row => ({
    key: `${row.ecosystem}:${row.upstream}`,
    name: row.upstream,
    ecosystem: row.ecosystem,
    aggregate: null,
    bytes: formatBytes(row.upstream_bytes, locale),
    requests: formatCount(row.upstream_requests, locale),
    latency: row.miss_requests > 0 ? formatMsColumn(row.avg_miss_latency_ms, locale) : PLACEHOLDER,
    rank: bars ? Math.max(0, row.upstream_bytes) / widest : null,
  }))
  if (rest.length > 0) {
    shaped.push({
      key: 'more',
      name: null,
      ecosystem: null,
      aggregate: { key: 'overview.moreUpstreams', params: { count: rest.length, value: formatCount(rest.length, locale) } },
      bytes: formatBytes(rest.reduce((sum, row) => sum + row.upstream_bytes, 0), locale),
      requests: formatCount(rest.reduce((sum, row) => sum + row.upstream_requests, 0), locale),
      latency: PLACEHOLDER,
      rank: null,
    })
  }
  const backgroundCount = args.period?.background_upstream_requests ?? 0
  const background: TextRef | null = backgroundCount > 0
    ? { key: 'overview.backgroundLine', params: {
      count: backgroundCount,
      value: formatCount(backgroundCount, locale),
      bytes: formatBytes(args.period?.background_upstream_bytes ?? 0, locale),
    } }
    : null
  const table: FetchesTable = { state: shaped.length === 0 ? 'empty' : 'rows', rows: shaped, background }
  const idle = (args.configured ?? 0) - source.length
  if (shaped.length > 0 && shaped.length < (args.cap ?? ROW_CAPS.fetches) && idle > 0) {
    table.rest = { key: 'overview.fetchesRest', params: { count: idle, value: formatCount(idle, locale) } }
  }
  return table
}
