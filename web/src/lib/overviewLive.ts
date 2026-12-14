/**
 * The Live panel of the Overview (R-MOD-15 to R-MOD-17, R-IA-11): the live
 * rate row with its idle form and 30-minute spark, and the recent request
 * rows laid into eight fixed slots.
 */
import type { AccessLog, NowResponse } from './adminApi.types'
import { requestOutcome, type RequestOutcome } from './dashboardOverview'
import { formatAge, formatBps, formatBytes, formatClock, formatLatency, formatRate } from './numberFormat'
import { liveSparkSlots } from './overviewChart'
import type { Text, TextRef } from './textRef'

/** R-IA-11: the Live panel always lays out this many request slots (`RECENT_REQUESTS`). */
export const RECENT_SLOTS = 8

export type LiveRow =
  | { kind: 'loading' }
  /** No payload: 实时统计暂不可用 after a failure, else 未采集. */
  | { kind: 'unavailable' | 'not-collected'; text: TextRef }
  /**
   * R-COPY liveIdle: 近 60 秒无请求 · 最近一次 {{ago}}（{{ecosystem}} {{package}}，{{outcome}}）.
   * The view resolves the ecosystem label and the outcome word (outcomeShort.hit / .miss).
   */
  | {
    kind: 'idle'
    ago: Text
    ecosystem: string
    packageName: string | null
    outcome: 'hit' | 'miss'
    spark: number[]
    /** The refresh failed and this is the last sample: the view adds 上次采样 (`flowRateStale`). */
    stale: boolean
  }
  /** R-ENC-4 request rate per minute, R-ENC-9 byte rates; measured zeros stay zeros. */
  | { kind: 'rates'; requests: string; downloads: string; upstream: string; spark: number[]; stale: boolean }

/**
 * R-MOD-15: the live row. Idle when the process meter observed no request
 * in the last 60 s and a last activity is known; the spark is the last 30
 * one-minute buckets, all slots kept when they are zero. `failed` with a
 * sample still shown marks it stale (R-IA-10), as LiveStrip's 上次采样 does
 * today; without a sample it is the unavailable row. Replaces the state
 * branches of LiveStrip.tsx.
 */
export function buildLiveRow(args: { now?: NowResponse; pending: boolean; failed: boolean; locale?: string; nowMs?: number }): LiveRow {
  const { now } = args
  const locale = args.locale ?? 'en'
  const stale = args.failed
  if (!now) {
    if (args.pending) return { kind: 'loading' }
    return args.failed
      ? { kind: 'unavailable', text: { key: 'overview.flowRateUnavailable' } }
      : { kind: 'not-collected', text: { key: 'overview.notCollected' } }
  }
  if (!now.rate.measured) return { kind: 'not-collected', text: { key: 'overview.notCollected' } }
  const spark = liveSparkSlots(now.sparkline, now.now_unix)
  const last = now.last_activity
  if (!now.rate.has_data && last) {
    return {
      kind: 'idle',
      ago: formatAge(last.seconds_ago, args.nowMs),
      ecosystem: last.adapter_type,
      packageName: last.package_name || null,
      outcome: last.hit ? 'hit' : 'miss',
      spark,
      stale,
    }
  }
  return {
    kind: 'rates',
    requests: formatRate(now.rate.requests_per_min, locale),
    downloads: formatBps(now.rate.service_bytes_per_sec ?? 0, locale),
    upstream: formatBps(now.rate.origin_bytes_per_sec ?? 0, locale),
    spark,
    stale,
  }
}

export interface RecentRow {
  id: number
  outcome: RequestOutcome
  /** R-MOD-17: the status code after the word on failed rows (失败 503); blocked rows add nothing. */
  statusCode: number | null
  /** Null when the log has no package name (the view says recentDownloads.unknownPackage). */
  name: string | null
  version: string | null
  ecosystem: string
  /** R-MOD-16: `upstream · latency` on fetched rows only. */
  upstream: string | null
  /** R-ENC-10 single latency, `--ink-2`, no threshold emphasis (R-ENC-30). */
  latency: string
  size: string
  /** R-ENC-14 clock time; the ISO instant goes in `<time dateTime>` and `title`. */
  time: string
  dateTime: string
}

type RecentLog = Pick<AccessLog, 'id' | 'adapter_type' | 'package_name' | 'version' | 'cache_result' | 'upstream'
  | 'latency_ms' | 'status_code' | 'bytes_sent' | 'created_at'>

/** R-MOD-16, R-MOD-17: recent rows, newest first as the API returns them, at most RECENT_SLOTS. */
export function buildRecentRows(items: readonly RecentLog[] | undefined, args: { locale?: string; nowMs?: number } = {}): RecentRow[] {
  const locale = args.locale ?? 'en'
  return (items ?? []).slice(0, RECENT_SLOTS).map(item => {
    const outcome = requestOutcome(item)
    return {
      id: item.id,
      outcome,
      statusCode: outcome === 'failed' && item.status_code > 0 ? item.status_code : null,
      name: item.package_name || null,
      version: item.version || null,
      ecosystem: item.adapter_type,
      upstream: outcome === 'miss' && item.upstream ? item.upstream : null,
      latency: formatLatency(item.latency_ms, locale),
      size: formatBytes(item.bytes_sent, locale),
      time: formatClock(item.created_at, args.nowMs),
      dateTime: item.created_at,
    }
  })
}

/**
 * R-IA-11: rows laid into the fixed slots, blanks after them, so arriving
 * requests cause no layout shift. An empty list puts its phrase in slot 1.
 */
export function recentSlots<T>(rows: readonly T[], slots: number = RECENT_SLOTS): (T | null)[] {
  return Array.from({ length: slots }, (_, index) => rows[index] ?? null)
}
