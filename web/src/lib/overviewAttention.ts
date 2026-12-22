/**
 * The figures inside B2 item texts (§3.4, R-COPY-3): the package-rule
 * snapshot age and impact, the public-clients fact line, and the disk and
 * cache titles. Each returns i18n references with formatted params, no copy;
 * the view adds the action links. Items whose text needs one formatter call
 * (upstream siblings, the security count) stay in the view.
 */
import type { PolicyStatus, PublicClients } from './adminApi.types'
import { lruThresholdInForce } from './dashboardOverview'
import { formatAgo, formatAnchor, formatBytes, formatClock, formatCount, formatElapsed, formatPercent, PLACEHOLDER } from './numberFormat'
import type { DiskAttentionItem, HttpsAttentionItem, ProtectionIssue } from './overviewCockpit'
import { protectionNoteKey } from './overviewResources'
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
 * The HTTPS item: what is wrong with the certificate, then what clients see
 * and what to do. Files that cannot be used quote the server's reason, and
 * say whether an earlier certificate still answers.
 */
export function httpsAttentionText(
  item: Pick<HttpsAttentionItem, 'problem' | 'active' | 'notAfter' | 'detail'>,
  nowMs = Date.now(),
): AttentionText {
  const time = item.notAfter ? formatAnchor(item.notAfter, nowMs) : PLACEHOLDER
  switch (item.problem) {
    case 'expired':
      return {
        title: { key: 'overview.httpsExpired' },
        detail: item.detail
          ? { key: 'overview.httpsExpiredUnusable', params: { reason: item.detail, time } }
          : { key: 'overview.httpsExpiredImpact', params: { time } },
      }
    case 'expiring':
      return { title: { key: 'overview.httpsExpiring', params: { time } }, detail: { key: 'overview.httpsExpiringImpact' } }
    case 'incomplete_chain':
      return { title: { key: 'overview.httpsIncompleteChain' }, detail: { key: 'overview.httpsIncompleteChainImpact' } }
    case 'unusable':
      return {
        title: { key: 'overview.httpsUnusable' },
        detail: { key: item.active ? 'overview.httpsUnusableActive' : 'overview.httpsUnusableOff', params: { reason: item.detail, time } },
      }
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

/** Names a list inside a B2 text shows before it says 等 N 个 / and N more. */
export const LIST_BOUND = 3

const joinNames = (names: readonly string[], locale: string) => names.join(locale.startsWith('zh') ? '、' : ', ')

/**
 * An ecosystem or upstream list inside a B2 title or detail (R-IA-14): at
 * most LIST_BOUND names, joined as the language lists names (npm、PyPI /
 * npm, PyPI), then `listMore`. {{value}} is the total in zh (npm、PyPI、Go 等
 * 5 个, as 等 reads) and the rest in en (npm, PyPI, Go and 2 more); `count`
 * is the rest, for the plural.
 */
export function boundedList(names: readonly string[], locale = 'en'): string | TextRef {
  if (names.length <= LIST_BOUND) return joinNames(names, locale)
  const rest = names.length - LIST_BOUND
  const value = formatCount(locale.startsWith('zh') ? names.length : rest, locale)
  return { key: 'overview.listMore', params: { names: joinNames(names.slice(0, LIST_BOUND), locale), count: rest, value } }
}

/**
 * The B2 overflow line's text (另有 N 项：…): every hidden title up to
 * LIST_BOUND, then 及另外 {{value}} 项 / and {{value}} more for the rest. The
 * line wraps and ends with its 全部事项 link (AttentionPanel).
 */
export function attentionOverflowText(titles: readonly string[], locale = 'en'): TextRef {
  const count = titles.length
  if (count <= LIST_BOUND) return { key: 'overview.attentionMore', params: { count, titles: joinNames(titles, locale) } }
  const value = formatCount(count - LIST_BOUND, locale)
  return { key: 'overview.attentionMoreBounded', params: { count, titles: joinNames(titles.slice(0, LIST_BOUND), locale), value } }
}

/**
 * The protection item (R-COPY-3, R-ENC-32). A missing list is the row note as
 * a title; a failed blocklist update names its ecosystems and says what still
 * holds; any other failed or stale data names the capability, with 上次成功
 * as an age. A blocklist in warn mode (`warnOnly`) uses the product's warn
 * words, 提醒 / warn (as the Quarantine page's 仅提醒 and 仅记录为提醒), and
 * never 拦截 / 阻断 / block; 告警 / alert belongs to the alert_only mode of
 * other capabilities. `labels` are the ecosystem labels (the view owns them),
 * bounded by boundedList.
 */
export function protectionAttentionText(
  issue: Pick<ProtectionIssue, 'capability' | 'issue' | 'lastSuccessAt' | 'warnOnly'>,
  args: { labels: readonly string[]; locale?: string; nowMs?: number },
): AttentionText {
  const ecosystems = boundedList(args.labels, args.locale)
  const since = issue.lastSuccessAt ? formatAgo(issue.lastSuccessAt, args.nowMs) : null
  const blocklist = issue.capability === 'malicious_blocklist'
  const warn = blocklist && issue.warnOnly
  if (issue.issue === 'missing') return { title: { key: protectionNoteKey(issue), params: { ecosystems } }, detail: null }
  if (issue.issue === 'error' && blocklist) {
    return {
      title: { key: warn ? 'overview.attentionProtectionTitleWarn' : 'overview.attentionProtectionTitle', params: { ecosystems } },
      detail: since
        ? { key: warn ? 'overview.attentionProtectionDetailWarn' : 'overview.attentionProtectionDetail', params: { time: since } }
        : { key: warn ? 'overview.attentionProtectionDetailNeverWarn' : 'overview.attentionProtectionDetailNever' },
    }
  }
  const detail: TextRef | null = since ? { key: 'overview.protectionLastSuccess', params: { time: since } } : null
  if (warn) return { title: { key: 'overview.attentionProtectionStaleTitleWarn', params: { ecosystems } }, detail }
  const capability: TextRef = { key: `security.capability_${issue.capability}` }
  return {
    title: { key: issue.issue === 'error' ? 'overview.attentionProtectionFailedTitle' : 'overview.attentionProtectionStaleTitle', params: { capability, ecosystems } },
    detail,
  }
}
