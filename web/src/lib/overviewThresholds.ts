/**
 * The Overview's severity rules (design brief R-ENC-25 to R-ENC-33). The
 * numbers are the constants block in dashboardOverview.ts. Where the
 * attention model already decides (cache capacity, upstream state), these
 * rules call it instead of comparing again, so a tile, meter, chart mark or
 * fleet mark is toned exactly when its Attention item exists.
 */
import type { RuntimeDisk, SecurityDashboard, SecuritySeverity } from './adminApi.types'
import {
  cacheAttentionPercent,
  DISK_DANGER_RATIO,
  DISK_WARN_RATIO,
  FAILURE_DANGER_MIN_COUNT,
  FAILURE_DANGER_RATE,
  FAILURE_WARN_RATE,
  MEMORY_WARN_RATIO,
  SLOW_UPSTREAM_MS,
  type UpstreamHealthStatus,
} from './dashboardOverview'

export type AlertTone = 'warning' | 'danger'

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/**
 * R-ENC-28 (OWNER Q7): the selected range's failure tier. Danger at 5 or more
 * failures and at least 1% of requests; warning at 1 or more and at least
 * 0.1%; otherwise none. 3 of 48,205 is none; 3 of 3 is warning.
 */
export function failureTier(errors: number | null | undefined, requests: number | null | undefined): AlertTone | null {
  if (!isNumber(errors) || !isNumber(requests) || requests <= 0 || errors <= 0) return null
  const rate = errors / requests
  if (errors >= FAILURE_DANGER_MIN_COUNT && rate >= FAILURE_DANGER_RATE) return 'danger'
  return rate >= FAILURE_WARN_RATE ? 'warning' : null
}

/** R-ENC-28, R-MOD-10: a chart column whose failures reach 1% of its requests gets the lane diamond. */
export function columnFailureMarked(errors: number, requests: number): boolean {
  return isNumber(errors) && isNumber(requests) && requests > 0 && errors > 0 && errors / requests >= FAILURE_DANGER_RATE
}

/**
 * R-ENC-26: cache usage strictly above the LRU threshold plus 5 points (above
 * 95% by default), the comparison deriveServiceStatus makes. Warning only;
 * the cache has no danger tier.
 */
export function cacheCapacityTone(usagePercent: number | null | undefined, lruThresholdPercent: number | undefined): 'warning' | null {
  return isNumber(usagePercent) && usagePercent > cacheAttentionPercent(lruThresholdPercent) ? 'warning' : null
}

/** R-ENC-27 (OWNER Q14): disk used at 90% is a warning, at 95% danger. */
export function diskTone(usedRatio: number | null | undefined): AlertTone | null {
  if (!isNumber(usedRatio)) return null
  if (usedRatio >= DISK_DANGER_RATIO) return 'danger'
  return usedRatio >= DISK_WARN_RATIO ? 'warning' : null
}

export interface DiskUsage {
  usedBytes: number
  freeBytes: number
  totalBytes: number
  /** Used ÷ total: what the disk meter draws (R-MOD-35). */
  usedRatio: number
  tone: AlertTone | null
}

/** R-MOD-35, R-IA-12: the disk under the storage path; null when the platform does not report it. */
export function diskUsage(disk: RuntimeDisk | undefined): DiskUsage | null {
  if (!disk?.supported || !isNumber(disk.total_bytes) || disk.total_bytes <= 0 || !isNumber(disk.free_bytes)) return null
  const freeBytes = Math.min(Math.max(0, disk.free_bytes), disk.total_bytes)
  const usedBytes = disk.total_bytes - freeBytes
  const usedRatio = usedBytes / disk.total_bytes
  return { usedBytes, freeBytes, totalBytes: disk.total_bytes, usedRatio, tone: diskTone(usedRatio) }
}

/** R-ENC-33 (OWNER Q19): resident memory at 90% of a reported limit; without a limit there is no tone. */
export function memoryTone(rssBytes: number | null | undefined, limitBytes: number | null | undefined): 'warning' | null {
  return isNumber(rssBytes) && isNumber(limitBytes) && limitBytes > 0 && rssBytes >= MEMORY_WARN_RATIO * limitBytes
    ? 'warning' : null
}

/** R-ENC-31: critical vulnerabilities are danger, else high ones warning; the tone colours the lead count and glyph. */
export function vulnerabilityTone(bySeverity: SecurityDashboard['by_severity'] | undefined): AlertTone | null {
  if ((bySeverity?.critical ?? 0) > 0) return 'danger'
  return (bySeverity?.high ?? 0) > 0 ? 'warning' : null
}

/** R-ENC-38, R-MOD-38: the fixed severity order of the bar, its legend and the Security page. */
export const SEVERITY_ORDER: readonly SecuritySeverity[] = ['critical', 'high', 'medium', 'low', 'unknown']

/**
 * R-MOD-23: the five fleet states. A standby that cannot be reached is drawn
 * (a mainland instance never reaches its official sources) but raises nothing.
 */
export type FleetState = 'healthy' | 'slow' | 'unavailable' | 'standby' | 'standby-unreachable'

/**
 * R-ENC-29: an in-use member's state comes from buildUpstreamHealth, the
 * service status's own source (unavailable when unhealthy, slow at the probe
 * threshold); only the standby split is added here.
 */
export function fleetState(member: Pick<UpstreamHealthStatus, 'state' | 'healthy'>): FleetState {
  return member.state === 'standby' && !member.healthy ? 'standby-unreachable' : member.state
}

/**
 * R-ENC-29: the Upstreams an unavailable member's ecosystem can fall back to:
 * any other member of the same ecosystem with `healthy = true`, whatever its
 * role. An unreachable standby does not count.
 */
export function usableSiblingCount(
  member: Pick<UpstreamHealthStatus, 'key' | 'adapter'>,
  all: readonly Pick<UpstreamHealthStatus, 'key' | 'adapter' | 'healthy'>[],
): number {
  return all.filter(other => other.adapter === member.adapter && other.key !== member.key && other.healthy).length
}

/** R-ENC-29: an unavailable member in use is danger without a usable sibling, else warning; a slow one is warning. */
export function upstreamIssueTone(down: boolean, usableSiblings: number): AlertTone {
  return down && usableSiblings === 0 ? 'danger' : 'warning'
}

/** R-MOD-24: the fleet's probe number turns warning at the slow threshold, and only there. */
export function isSlowProbe(ms: number | null | undefined): boolean {
  return isNumber(ms) && ms >= SLOW_UPSTREAM_MS
}
