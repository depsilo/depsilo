/**
 * The figures inside B2 item texts (§3.4, R-COPY-3): the package-rule
 * snapshot age and impact, the public-clients fact line, and the disk and
 * cache titles. Each returns i18n references with formatted params, no copy;
 * the view adds the action links. Items whose text needs one formatter call
 * (upstream siblings, the security count) stay in the view.
 */
import type { PolicyStatus, PublicClients } from './adminApi.types'
import { lruThresholdInForce } from './dashboardOverview'
import { formatAnchor, formatBytes, formatClock, formatCount, formatElapsed, formatPercent, PLACEHOLDER } from './numberFormat'
import type { DiskAttentionItem } from './overviewCockpit'
import type { TextRef } from './textRef'

/** An item's bold title and its one detail line (null: the title stands alone). */
export interface AttentionText {
  title: TextRef
  detail: TextRef | null
}

/**
 * The package-rule item. A stale snapshot (`using_stale_snapshot`, the
 * usePolicyStatus rule) reads 包规则快照已过期（3 小时未更新） with the age
 * as a duration (formatElapsed; `snapshot_age_seconds`, else the time since
 * `snapshot_loaded_at`), and its impact 刷新已失败 {{count}} 次，目前仍按
 * {{time}} 加载的规则放行和拦截。 with the load time as an anchor (R-ENC-16),
 * or `policyImpactNoFailures` with no failed refresh. Any other policy
 * problem never claims a snapshot exists: 包规则状态暂时不可用, no detail.
 */
export function policyAttentionText(
  policy: Pick<PolicyStatus, 'using_stale_snapshot' | 'snapshot_loaded_at' | 'snapshot_age_seconds' | 'refresh_failures'> | undefined,
  args: { locale?: string; nowMs?: number } = {},
): AttentionText {
  if (policy?.using_stale_snapshot !== true) return { title: { key: 'overview.problemPolicy' }, detail: null }
  const nowMs = args.nowMs ?? Date.now()
  const loadedAt = policy.snapshot_loaded_at
  const loadedMs = loadedAt ? Date.parse(loadedAt) : Number.NaN
  const reported = policy.snapshot_age_seconds
  const seconds = Number.isFinite(reported) && reported >= 0 ? reported
    : Number.isFinite(loadedMs) ? Math.max(0, (nowMs - loadedMs) / 1000)
    : Number.NaN
  const title: TextRef = { key: 'overview.problemPolicyStale', params: { age: formatElapsed(seconds, args.locale) } }
  if (!loadedAt) return { title, detail: null }
  const time = formatAnchor(loadedAt, nowMs)
  const failures = policy.refresh_failures
  const detail: TextRef = failures > 0
    ? { key: 'overview.policyImpact', params: { count: failures, value: formatCount(failures, args.locale), time } }
    : { key: 'overview.policyImpactNoFailures', params: { time } }
  return { title, detail }
}

function seenMs(at: string): number {
  const time = Date.parse(at)
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY
}

/**
 * The public-clients fact line that replaces the 68-character explanation on
 * the Overview: the most recently seen network (the server lists it first),
 * the requests summed over every network and `other`, and the latest request
 * as a clock time (R-ENC-14). One network: `factOne`. Several: `factMore`
 * with the network total in {{networks}} (zh) and the rest in {{more}} (en);
 * `other` sums an unknown number of further networks, so both read as a
 * lower bound (`3+`, `2+`). Null without a listed network.
 */
export function publicClientsFact(
  clients: Pick<PublicClients, 'networks' | 'other'> | undefined,
  args: { locale?: string; nowMs?: number } = {},
): TextRef | null {
  const networks = clients?.networks ?? []
  if (networks.length === 0) return null
  const other = clients?.other ?? null
  const named = networks.reduce((best, entry) => (seenMs(entry.last_seen_at) > seenMs(best.last_seen_at) ? entry : best))
  const count = networks.reduce((sum, entry) => sum + entry.requests, 0) + (other?.requests ?? 0)
  const latest = [...networks, ...(other ? [other] : [])]
    .reduce((best, entry) => (seenMs(entry.last_seen_at) > seenMs(best.last_seen_at) ? entry : best))
  const params = {
    network: named.network,
    count,
    value: formatCount(count, args.locale),
    time: formatClock(latest.last_seen_at, args.nowMs),
  }
  if (networks.length === 1 && !other) return { key: 'publicClients.factOne', params }
  const listed = networks.length
  return {
    key: 'publicClients.factMore',
    params: {
      ...params,
      networks: other ? `${formatCount(listed + 1, args.locale)}+` : formatCount(listed, args.locale),
      more: other ? `${formatCount(listed, args.locale)}+` : formatCount(listed - 1, args.locale),
    },
  }
}

/** The disk item (R-IA-12): 磁盘已用 93% with the disk line's percent, then 剩余 {{free}}，共 {{total}}。 */
export function diskAttentionText(
  disk: Pick<DiskAttentionItem, 'percent' | 'freeBytes' | 'totalBytes'>,
  locale = 'en',
): AttentionText {
  return {
    title: { key: 'overview.problemDisk', params: { percent: disk.percent } },
    detail: { key: 'overview.diskImpact', params: { free: formatBytes(disk.freeBytes, locale), total: formatBytes(disk.totalBytes, locale) } },
  }
}

/**
 * The cache item: 缓存已用 96%，超过清理阈值 90% in whole percent (R-ENC-5,
 * so 99.7 reads `>99`), naming the LRU threshold in force (the reported one,
 * else the default), then the cause and its two actions (`cacheImpact`).
 */
export function cacheAttentionText(args: { percent: number | undefined; lruThresholdPercent: number | undefined }): AttentionText {
  const percent = args.percent === undefined ? PLACEHOLDER : formatPercent(args.percent / 100, 0).replace('%', '')
  return {
    title: { key: 'overview.problemCache', params: { percent, threshold: String(lruThresholdInForce(args.lruThresholdPercent)) } },
    detail: { key: 'overview.cacheImpact' },
  }
}
