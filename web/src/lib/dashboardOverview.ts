import type {
  DashboardPeriod,
  DashboardRange,
  DashboardUpstream,
  DashboardUsage,
  NowResponse,
  OriginCoverage,
  ReadinessResponse,
} from './adminApi.types'
import type { TFunction } from 'i18next'
import { readLocalStorage, writeLocalStorage } from './storage'

export const DASHBOARD_RANGES: readonly DashboardRange[] = ['1h', '24h', '7d', '30d', 'all']

/*
 * The Overview thresholds (design brief R-ENC-25): one block read by the
 * tiles, meters, chart marks, the fleet, Attention and the service status, so
 * a mark never disagrees with the item it stands for. The rules that apply
 * them live in overviewThresholds.ts.
 */
/** Requests (or latency samples) a period needs before a ratio, comparison or delta is claimed. */
export const MIN_RATE_SAMPLES = 20
/** Period failures: warning from 1 failure at 0.1% of requests (OWNER Q7). */
export const FAILURE_WARN_RATE = 0.001
/** Period failures: danger from 5 failures at 1% of requests; also a chart column's diamond rate. */
export const FAILURE_DANGER_RATE = 0.01
export const FAILURE_DANGER_MIN_COUNT = 5
/** An Upstream in use whose probe moving average reaches this is slow. */
export const SLOW_UPSTREAM_MS = 1000
/** Cache usage this many points above the LRU threshold means cleanup is not keeping up. */
export const CACHE_ATTENTION_MARGIN = 5
/** Disk used: warning, then danger (OWNER Q14). */
export const DISK_WARN_RATIO = 0.9
export const DISK_DANGER_RATIO = 0.95
/** Resident memory at this share of a reported limit is a warning (OWNER Q19). */
export const MEMORY_WARN_RATIO = 0.9
/** Smaller moves keep a delta's neutral tone (OWNER Q15): points, percent, points. */
export const DELTA_DEADBAND = { hitRatePoints: 1, latencyPercent: 10, failureRatePoints: 0.1 } as const

/** First-run default. The operator's choice is remembered after that. */
const DEFAULT_DASHBOARD_RANGE: DashboardRange = '30d'

const RANGE_STORAGE_KEY = 'depsilo-dashboard-range'

function isDashboardRange(value: unknown): value is DashboardRange {
  return typeof value === 'string' && (DASHBOARD_RANGES as readonly string[]).includes(value)
}

export function readDashboardRange(): DashboardRange {
  const stored = readLocalStorage(RANGE_STORAGE_KEY)
  return isDashboardRange(stored) ? stored : DEFAULT_DASHBOARD_RANGE
}

export function writeDashboardRange(range: DashboardRange): void {
  writeLocalStorage(RANGE_STORAGE_KEY, range)
}

/**
 * Hit rate for display. Returns null when the period has no hit/miss sample so
 * the UI renders "—" instead of a misleading 0% or 100%.
 */
export function hitRateValue(period: DashboardPeriod | undefined): number | null {
  if (!period || period.total_requests <= 0) return null
  return period.hit_rate
}

export type DashboardActivityState = 'unknown' | 'active' | 'empty-period' | 'no-recent-evidence' | 'waiting-first-request'

/** Only durable, complete history can establish that no request has succeeded. */
export function deriveUsageState({ period, hasHistoricalRequests, hasSuccessfulRequest = false, usage }: {
  period?: DashboardPeriod
  hasHistoricalRequests: boolean
  /** Prior durable "used" evidence; generic request records do not suffice. */
  hasSuccessfulRequest?: boolean
  usage?: DashboardUsage
}): DashboardActivityState {
  if (!period || !Number.isFinite(period.total_requests) || period.total_requests < 0) return 'unknown'
  // Generic requests include metadata, failures, and HEAD probes. They cannot
  // override complete evidence that no artifact download has succeeded yet.
  if (usage?.state === 'never-used' && !hasSuccessfulRequest) return 'waiting-first-request'
  if (period.total_requests > 0) return 'active'
  return hasSuccessfulRequest || hasHistoricalRequests || usage?.state === 'used' ? 'empty-period' : 'no-recent-evidence'
}

export interface LatencyComparison {
  hitMs: number | null
  missMs: number | null
  hitSamples: number
  missSamples: number
  /** Estimated reduction of hit latency vs miss latency, when credible. */
  reductionPct: number | null
  sufficient: boolean
}

/**
 * Compares hit vs miss response time using the period's own sample counts.
 * Averages are the period-weighted averages the server already computed, so
 * this never averages pre-averaged buckets.
 */
export function latencyComparison(period: DashboardPeriod | undefined): LatencyComparison {
  const hitSamples = period ? Math.max(0, period.hit_requests) : 0
  const missSamples = period ? Math.max(0, period.miss_requests) : 0
  const hitMs = period && hitSamples > 0 && Number.isFinite(period.avg_hit_latency_ms) && period.avg_hit_latency_ms >= 0
    ? period.avg_hit_latency_ms : null
  const missMs = period && missSamples > 0 && Number.isFinite(period.avg_miss_latency_ms) && period.avg_miss_latency_ms >= 0
    ? period.avg_miss_latency_ms : null
  const sufficient = hitSamples >= MIN_RATE_SAMPLES
    && missSamples >= MIN_RATE_SAMPLES
    && hitMs !== null
    && missMs !== null
    && missMs > 0
  const reductionPct = sufficient && missMs > hitMs
    ? ((missMs - hitMs) / missMs) * 100
    : null
  return { hitMs, missMs, hitSamples, missSamples, reductionPct, sufficient }
}

export interface OriginCoverageNote {
  partial: boolean
  since: string | null
  measured: boolean
}

/**
 * Reports whether the selected range's origin totals cover the whole window.
 * A window that starts before origin metering began must be labelled partial.
 */
export function originCoverageNote(
  coverage: OriginCoverage | undefined,
  rangeStart: string | undefined,
): OriginCoverageNote {
  if (!coverage || !coverage.measured) {
    return { partial: true, since: null, measured: false }
  }
  if (!rangeStart) {
    return { partial: !coverage.window_complete, since: coverage.since, measured: true }
  }
  const start = Date.parse(rangeStart)
  const since = coverage.since ? Date.parse(coverage.since) : NaN
  const partial = !coverage.window_complete
    || (Number.isFinite(start) && Number.isFinite(since) && start < since)
  return { partial, since: coverage.since, measured: true }
}

/** Percentage with one decimal; null renders as an em dash. */
export function formatPercentRatio(ratio: number | null, fractionDigits = 1): string {
  if (ratio === null || !Number.isFinite(ratio)) return '—'
  return `${(ratio * 100).toFixed(fractionDigits)}%`
}

/**
 * Relative change between the selected period and the same-length preceding
 * period. Returns null when the comparison is not complete (no baseline).
 */
export function periodChange(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null
  return ((current - previous) / previous) * 100
}

/**
 * Estimated waiting avoided by cache hits in the period. Withheld unless the
 * hit and miss latency comparison has enough comparable samples on both sides,
 * because the server reports 0 for "no comparable pair" as well as for a real
 * zero. Always presented as an estimate: it is the period's latency difference
 * summed over hits, not a measured reduction of any downstream build.
 */
export function timeSavedMs(period: DashboardPeriod | undefined): number | null {
  if (!period) return null
  const comparison = latencyComparison(period)
  if (!comparison.sufficient || comparison.reductionPct === null) return null
  return period.time_saved_ms > 0 ? period.time_saved_ms : null
}

/**
 * Overview metric dictionary — the only place that decides what each Overview
 * figure means. UI copy stays out of this file; the gating lives here so the
 * tiles, cards, and tests all read from one definition.
 *
 * - Service status           deriveServiceStatus(...) + now.status/upstreams/policy
 * - Last 60 s strip          now.rate.*, gated by rate.measured
 * - Tile: traffic saved      window.saved_bytes: client downloads minus upstream
 *                            bytes (background reads included), never below zero;
 *                            null unless origin metering spans the window.
 * - Tile: origin traffic     window.upstream_bytes / upstream_requests, gated by
 *                            origin coverage: an unmetered window is "not collected",
 *                            never a measured zero. background_upstream_bytes is the
 *                            part no client request carried.
 * - Tile: client downloads   window.bytes_served / total_requests
 * - Tile: hit rate           window.hit_rate + hit/miss requests (no sample → —)
 * - Tile: latency            latencyComparison(window): hit vs miss averages
 * - Tile: wait avoided       timeSavedMs(window), withheld without comparable samples
 * - Tile: errors             window.errors (5xx). Blocked rows are excluded from the
 *                            period aggregate (internal/api/admin/dashboard.go), so
 *                            they cannot share the hit-rate denominator. Security
 *                            owns the blocked/quarantine record.
 * - Activity, bursts         dashboard/trends buckets, summed (overviewCockpit.ts)
 * - Breakdown cards          dashboard/breakdown, the same period and request set
 * - Storage, runtime         runtime.cache / runtime.disk / runtime.process
 *
 * A zero is rendered only when the API measured a zero. "Not collected", "no
 * sample" and "unsupported" keep their own honest states throughout.
 */

/** The cache.lru_threshold default, for a server that does not report it. */
const DEFAULT_CACHE_LRU_THRESHOLD_PERCENT = 90

/** The LRU cleanup threshold in force, as a usage percentage. */
export function lruThresholdInForce(reported: number | undefined): number {
  return reported && reported > 0 ? reported : DEFAULT_CACHE_LRU_THRESHOLD_PERCENT
}

/**
 * Cache usage above which the Overview and Attention raise a capacity signal.
 * Versioned artifacts never expire, so a healthy cache fills to its LRU
 * cleanup threshold and stays just below it; only usage more than five points
 * above the threshold means cleanup is not keeping up.
 */
export function cacheAttentionPercent(reportedLRUThreshold: number | undefined): number {
  return lruThresholdInForce(reportedLRUThreshold) + CACHE_ATTENTION_MARGIN
}

export interface RequestFlowModel {
  /** Live 60s byte rates; null until the meter has produced a sample. */
  liveServiceBytesPerSec: number | null
  liveOriginBytesPerSec: number | null
  /** Period hit rate; null without a hit/miss sample (renders —, not 0%). */
  hitRate: number | null
  hitRequests: number | null
  missRequests: number | null
  /** Period totals; 0 stays a measured zero once the payload exists. */
  servedBytes: number | null
  servedRequests: number | null
  /** Upstream period totals; null when origin metering never ran. */
  originBytes: number | null
  originRequests: number | null
  originMeasured: boolean
}

export function buildRequestFlow(args: {
  now?: NowResponse
  period?: DashboardPeriod
  coverage?: OriginCoverage
  rangeStart?: string
}): RequestFlowModel {
  const { now, period, coverage, rangeStart } = args
  const measured = now?.rate.measured === true
  const hitRate = hitRateValue(period)
  const originMeasured = originCoverageNote(coverage, rangeStart).measured
  return {
    liveServiceBytesPerSec: measured ? (now?.rate.service_bytes_per_sec ?? 0) : null,
    liveOriginBytesPerSec: measured ? (now?.rate.origin_bytes_per_sec ?? 0) : null,
    hitRate,
    hitRequests: period?.hit_requests ?? null,
    missRequests: period?.miss_requests ?? null,
    servedBytes: period ? period.bytes_served : null,
    servedRequests: period ? period.total_requests : null,
    originBytes: period && originMeasured ? period.upstream_bytes : null,
    originRequests: period && originMeasured ? period.upstream_requests : null,
    originMeasured,
  }
}

/**
 * Coarse duration for the estimated time saved, rounded to one unit so the
 * figure stays readable ("3.4 小时", not "3 小时 24 分 12 秒").
 */
export function formatEstimatedDuration(ms: number, t: TFunction): string {
  const seconds = ms / 1000
  if (seconds < 60) return t('overview.durationSeconds', { value: trimTo(seconds) })
  const minutes = seconds / 60
  if (minutes < 60) return t('overview.durationMinutes', { value: trimTo(minutes) })
  const hours = minutes / 60
  if (hours < 24) return t('overview.durationHours', { value: trimTo(hours) })
  return t('overview.durationDays', { value: trimTo(hours / 24) })
}

function trimTo(value: number): string {
  return value < 10 ? value.toFixed(1) : value.toFixed(0)
}

export type ServiceHealth = 'healthy' | 'partial' | 'unavailable' | 'unknown'

export type ServiceProblemCode = 'status-unavailable' | 'readiness-unavailable' | 'readiness-stale'
  | 'upstream-status-unavailable' | 'upstream-status-stale' | 'policy-status-unavailable' | 'policy-status-stale'
  | 'database' | 'storage' | 'upstreams' | 'upstreams-slow' | 'policy' | 'cache' | 'degraded'

export interface ServiceProblem {
  code: ServiceProblemCode
  severity: 'warning' | 'danger'
  count?: number
  names?: string
  percent?: number
}

export interface ServiceStatusModel {
  health: ServiceHealth
  problems: ServiceProblem[]
  upstreams: UpstreamHealthStatus[]
  upstreamIssues: UpstreamHealthStatus[]
  affectedUpstreamCount: number
  upstreamCheckCount: number
  /** Individual upstream checks plus the remaining service/signal issues. */
  checkCount: number
}

export type UpstreamHealthCheck = 'unavailable' | 'slow'

export interface UpstreamHealthStatus extends DashboardUpstream {
  /** Persisted IDs identify objects. Unidentified legacy rows stay separate. */
  key: string
  state: 'healthy' | 'slow' | 'unavailable' | 'standby'
  checks: UpstreamHealthCheck[]
}

/**
 * The endpoint returns one current runtime snapshot per persisted upstream ID.
 * Names are labels, not identity: several ecosystems can each have "official".
 * Both checks remain visible when an unavailable upstream also has a high
 * latency average. The average is an EMA, not the selected statistics window.
 * An Upstream that is not in use is a standby: its problems raise no check,
 * so an official source a mainland instance does not use never needs
 * attention.
 */
export function buildUpstreamHealth(upstreams: DashboardUpstream[]): UpstreamHealthStatus[] {
  const objects = new Map<string, UpstreamHealthStatus>()
  for (const [index, upstream] of upstreams.entries()) {
    const key = Number.isSafeInteger(upstream.id) && upstream.id > 0
      ? `upstream:${upstream.id}` : `unidentified:${index}`
    if (objects.has(key)) continue
    if (upstream.in_use === false) {
      objects.set(key, { ...upstream, key, state: 'standby', checks: [] })
      continue
    }
    const checks: UpstreamHealthCheck[] = []
    if (!upstream.healthy) checks.push('unavailable')
    // Match the one-second threshold in upstreamStatus, independently from
    // its single presentation status that prioritizes availability.
    if (Number.isFinite(upstream.avg_latency_ms) && upstream.avg_latency_ms >= SLOW_UPSTREAM_MS) checks.push('slow')
    objects.set(key, {
      ...upstream,
      key,
      state: checks.includes('unavailable') ? 'unavailable' : checks.includes('slow') ? 'slow' : 'healthy',
      checks,
    })
  }
  return [...objects.values()].sort((a, b) => {
    const priority = { unavailable: 0, slow: 1, healthy: 2, standby: 3 }
    return priority[a.state] - priority[b.state] || a.id - b.id
  })
}

/** Compact compatibility label; full diagnostic rows use the object model. */
function summarizeUpstreamNames(upstreams: UpstreamHealthStatus[]): string {
  return upstreams.slice(0, 3)
    .map(item => `${item.name} (${item.adapter}${item.id > 0 ? ` #${item.id}` : ''})`)
    .join(', ')
}

const SIGNAL_PROBLEM_CODES: ReadonlySet<ServiceProblemCode> = new Set([
  'status-unavailable', 'readiness-unavailable', 'readiness-stale',
  'upstream-status-unavailable', 'upstream-status-stale', 'policy-status-unavailable', 'policy-status-stale',
])

/**
 * Combines availability, upstream health, and policy-snapshot state into one
 * status. Availability, upstreams, policy, and data collection are distinct:
 * a missing sample is "unknown", not a healthy service, and idle is not failure.
 */
export function deriveServiceStatus(args: {
  nowAvailable: boolean
  nowStatus?: NowResponse['status']
  readiness?: ReadinessResponse
  readinessAvailable?: boolean
  readinessStale?: boolean
  upstreams: DashboardUpstream[]
  /** Whether a payload exists, independently from whether its refresh failed. */
  upstreamsAvailable?: boolean
  upstreamsStale?: boolean
  /** Confirmed payload state, not a transport error synthesized as a failure. */
  policyNeedsAttention: boolean
  policyAvailable?: boolean
  policyStale?: boolean
  cacheUsagePercent?: number
  /** The usage at which LRU cleanup runs; the cache signal sits above it. */
  cacheLRUThresholdPercent?: number
}): ServiceStatusModel {
  const problems: ServiceProblem[] = []
  // Keep confirmed dependency failures visible even if a different probe or
  // the next refresh fails. A stale healthy reading cannot establish all-clear.
  if (args.readiness?.checks.database === 'unavailable') {
    problems.push({ code: 'database', severity: 'danger' })
  }
  if (args.readiness?.checks.storage === 'unavailable') {
    problems.push({ code: 'storage', severity: 'danger' })
  }
  const readinessAvailable = args.readinessAvailable ?? Boolean(args.readiness)
  const readinessKnown = readinessAvailable && args.readiness?.status === 'ready'
    && args.readiness.checks.database === 'ready' && args.readiness.checks.storage === 'ready'
  const readinessFailed = args.readiness?.status === 'not_ready'
    && problems.some(problem => problem.severity === 'danger')
  if (args.readinessStale) {
    problems.push({ code: 'readiness-stale', severity: 'warning' })
  } else if (!readinessKnown && !readinessFailed) {
    problems.push({ code: 'readiness-unavailable', severity: 'warning' })
  }
  if (!args.nowAvailable) {
    problems.push({ code: 'status-unavailable', severity: 'warning' })
  }
  if (args.upstreamsStale) {
    problems.push({ code: 'upstream-status-stale', severity: 'warning' })
  } else if (args.upstreamsAvailable === false) {
    problems.push({ code: 'upstream-status-unavailable', severity: 'warning' })
  }
  if (args.policyStale) {
    problems.push({ code: 'policy-status-stale', severity: 'warning' })
  } else if (args.policyAvailable === false) {
    problems.push({ code: 'policy-status-unavailable', severity: 'warning' })
  }

  const upstreams = buildUpstreamHealth(args.upstreams)
  const upstreamIssues = upstreams.filter(item => item.checks.length > 0)
  const unreachable = upstreamIssues.filter(item => item.checks.includes('unavailable'))
  const slow = upstreamIssues.filter(item => item.checks.includes('slow'))
  if (unreachable.length > 0) {
    problems.push({
      code: 'upstreams',
      severity: 'warning',
      count: unreachable.length,
      names: summarizeUpstreamNames(unreachable),
    })
  } else if (args.nowStatus === 'down' || args.nowStatus === 'degraded') {
    problems.push({ code: 'degraded', severity: 'warning' })
  }
  if (slow.length > 0) {
    problems.push({ code: 'upstreams-slow', severity: 'warning', count: slow.length, names: summarizeUpstreamNames(slow) })
  }
  if (args.policyNeedsAttention) {
    problems.push({ code: 'policy', severity: 'warning' })
  }
  if (args.cacheUsagePercent !== undefined && args.cacheUsagePercent > cacheAttentionPercent(args.cacheLRUThresholdPercent)) {
    problems.push({ code: 'cache', severity: 'warning', percent: args.cacheUsagePercent })
  }

  const upstreamCheckCount = upstreamIssues.reduce((count, item) => count + item.checks.length, 0)
  const health: ServiceHealth = problems.some(problem => problem.severity === 'danger')
    ? 'unavailable'
    : problems.some(problem => !SIGNAL_PROBLEM_CODES.has(problem.code))
      ? 'partial'
      : problems.length > 0 ? 'unknown' : 'healthy'
  return {
    health,
    problems,
    upstreams,
    upstreamIssues,
    affectedUpstreamCount: upstreamIssues.length,
    upstreamCheckCount,
    checkCount: upstreamCheckCount + problems.filter(problem => problem.code !== 'upstreams' && problem.code !== 'upstreams-slow').length,
  }
}

export type RequestOutcome = 'hit' | 'miss' | 'blocked' | 'failed' | 'unknown'

/**
 * Normalizes one client request row into the outcome shown in the list and
 * detail dialog. Blocks are distinguished from ordinary failures by status;
 * the plain cache_result value alone cannot tell "refused by policy" apart.
 */
export function requestOutcome(log: {
  cache_result?: string
  status_code?: number
}): RequestOutcome {
  const status = log.status_code ?? 0
  if (status === 403 || status === 451) return 'blocked'
  if (status >= 400) return 'failed'
  if (log.cache_result === 'hit') return 'hit'
  if (log.cache_result === 'miss') return 'miss'
  return 'unknown'
}

export const REQUEST_OUTCOME_META: Record<RequestOutcome, { key: string; variant: 'success' | 'warning' | 'destructive' | 'neutral' }> = {
  hit: { key: 'overview.outcomeHit', variant: 'success' },
  miss: { key: 'overview.outcomeMiss', variant: 'neutral' },
  blocked: { key: 'overview.outcomeBlocked', variant: 'warning' },
  failed: { key: 'overview.outcomeFailed', variant: 'destructive' },
  unknown: { key: 'overview.outcomeUnknown', variant: 'neutral' },
}

export function rangeLabelKey(range: DashboardRange): string {
  switch (range) {
    case '1h': return 'overview.range1h'
    case '7d': return 'overview.range7d'
    case '30d': return 'overview.range30d'
    case 'all': return 'overview.rangeAll'
    default: return 'overview.range24h'
  }
}

/** Whether the selected range's origin bytes cover the whole window. */
export function coverageDetail(
  coverage: OriginCoverage | undefined,
  rangeStart: string | undefined,
  t: TFunction,
  locale?: string,
): string {
  const note = originCoverageNote(coverage, rangeStart)
  if (!note.measured) return t('overview.originNotCollected')
  if (!note.partial) return ''
  return note.since
    ? t('overview.originPartialSince', {
      time: new Date(note.since).toLocaleString(locale, {
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
      }),
    })
    : t('overview.originPartial')
}

export function formatUptimeSeconds(seconds: number, t: TFunction): string {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  if (days > 0) return t('now.uptimeDH', { days, hours })
  const minutes = Math.floor((seconds % 3600) / 60)
  if (hours > 0) return t('now.uptimeHM', { hours, minutes })
  return t('now.uptimeMin', { minutes })
}
