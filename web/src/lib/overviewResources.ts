/**
 * Security, Storage and Runtime panels of the Overview (R-MOD-34 to R-MOD-43,
 * R-ENC-27, R-ENC-31 to R-ENC-33): the vulnerability lead and severity bar,
 * the last scan, protection rows with their issues, the cache inventory and
 * disk line, and the runtime figures with OWNER Q9 and Q19.
 */
import type {
  BlocklistStatusResponse,
  CapabilityFact,
  NowResponse,
  RuntimeCacheStorage,
  RuntimeDisk,
  RuntimeResponse,
  SecurityDashboard,
  SecuritySeverity,
} from './adminApi.types'
import { DISK_DANGER_RATIO, DISK_WARN_RATIO } from './dashboardOverview'
import { formatAgo, formatAnchor, formatBytes, formatCount, formatPercent, PLACEHOLDER, formatUptime } from './numberFormat'
import { summarizeProtections, type ProtectionIssue, type ProtectionKey } from './overviewCockpit'
import { diskUsage, memoryTone, SEVERITY_ORDER, vulnerabilityTone, type AlertTone } from './overviewThresholds'
import type { Text, TextRef } from './textRef'

export interface SecurityLead {
  /** R-ENC-31: colours the vulnerability count and its leading glyph only. */
  tone: AlertTone | null
  text: TextRef
}

/** R-MOD-37: two counts, or 未发现已知漏洞 at zero. Null without a payload. */
export function securityLead(security: SecurityDashboard | undefined, locale = 'en'): SecurityLead | null {
  if (!security) return null
  if (security.total_vulnerabilities <= 0) return { tone: null, text: { key: 'overview.securityLeadNone' } }
  return {
    tone: vulnerabilityTone(security.by_severity),
    text: { key: 'overview.securityLead', params: {
      vulnerabilities: formatCount(security.total_vulnerabilities, locale),
      packages: formatCount(security.affected_packages, locale),
    } },
  }
}

export interface SeveritySegment {
  severity: SecuritySeverity
  count: number
  /** Length as a share of all vulnerabilities. */
  share: number
}

export interface SeverityBar {
  /** Non-zero severities in fixed order; zero segments are not drawn. */
  segments: SeveritySegment[]
  /** Legend in the same order; 未知 only when above zero. */
  legend: { severity: SecuritySeverity; count: string }[]
}

/** R-MOD-38: the segmented severity bar and its legend. */
export function severityBar(bySeverity: SecurityDashboard['by_severity'] | undefined, locale = 'en'): SeverityBar {
  const count = (severity: SecuritySeverity) => Math.max(0, bySeverity?.[severity] ?? 0)
  const total = SEVERITY_ORDER.reduce((sum, severity) => sum + count(severity), 0)
  return {
    segments: SEVERITY_ORDER.filter(severity => count(severity) > 0)
      .map(severity => ({ severity, count: count(severity), share: count(severity) / total })),
    legend: SEVERITY_ORDER.filter(severity => severity !== 'unknown' || count(severity) > 0)
      .map(severity => ({ severity, count: formatCount(count(severity), locale) })),
  }
}

export interface LastScan {
  /** An age (3 小时前), or the words 扫描中 / 尚未扫描. */
  text: Text
  /** The absolute time for `title`; null for the words. */
  title: string | null
}

/** R-MOD-39, R-ENC-15. The B8 Security panel's last-scan line. */
export function lastScan(security: SecurityDashboard | undefined, nowMs?: number): LastScan | null {
  if (!security) return null
  if (security.scan_in_progress) return { text: { key: 'overview.scanRunning' }, title: null }
  if (!security.last_scan_at) return { text: { key: 'overview.neverScanned' }, title: null }
  return { text: formatAgo(security.last_scan_at, nowMs), title: formatAnchor(security.last_scan_at, nowMs) }
}

/** The protection mode words of the B8 Security panel. */
export const PROTECTION_MODE_KEYS: Record<string, string> = {
  block: 'security.capabilityBlock',
  warn: 'security.capabilityWarn',
  alert_only: 'security.capabilityAlertOnly',
  mixed: 'overview.protectionMixed',
}

/** R-MOD-40 marks: filled circle, triangle, hollow circle (off, or waiting for first use). */
export type ProtectionMark = 'ok' | 'warning' | 'off' | 'waiting'

/**
 * The row note for an issue; the view joins the ecosystem labels into
 * {{ecosystems}}. A missing list says 暂不拦截 only where the list would block;
 * in warn mode it says 暂不提醒 (the product's warn word, open point 19).
 */
export function protectionNoteKey(issue: Pick<ProtectionIssue, 'issue' | 'warnOnly'>): string {
  if (issue.issue === 'error') return 'overview.protectionUpdateFailed'
  if (issue.issue === 'stale') return 'security.capabilityStale'
  return issue.warnOnly ? 'overview.protectionBlocklistMissingWarn' : 'overview.protectionBlocklistMissing'
}

const WARN_MODES = new Set(['warn', 'alert_only'])

/** Whether every listed ecosystem only warns: its own fact's mode, else the shared one. */
function onlyWarns(ecosystems: readonly string[], armed: readonly CapabilityFact[], shared: string | null): boolean {
  if (ecosystems.length === 0) return false
  return ecosystems.every(ecosystem => WARN_MODES.has(armed.find(fact => fact.ecosystem === ecosystem)?.mode ?? shared ?? ''))
}

export interface ProtectionRow {
  key: ProtectionKey
  /** `security.capability_<key>` */
  labelKey: string
  mark: ProtectionMark
  /** Mode and coverage, `--ink-2`. */
  coverage: TextRef
  /** The warning note and its ecosystems; never lighter than the claim it qualifies. */
  issue: ProtectionIssue | null
  /** `title` of the note: 上次成功 {{time}} as an age (`protectionLastSuccess`). */
  noteTitle: TextRef | null
}

function newest(instants: readonly (string | undefined)[]): string | null {
  let best: string | null = null
  for (const at of instants) {
    if (at && Number.isFinite(Date.parse(at)) && (best === null || Date.parse(at) > Date.parse(best))) best = at
  }
  return best
}

/**
 * R-MOD-40, R-ENC-32: one row per protection capability. Error or stale data
 * is a warning naming the ecosystems; a blocklist whose first download failed
 * for an ecosystem that served traffic is a warning (missingWithTraffic); not
 * downloaded and unused, or a first download still running or queued, stays
 * neutral; manual package rules carry no data note. Coverage states the mode
 * (拦截 / 仅提醒), so a warn-mode blocklist never reads as blocking. Rendered by
 * overview/SecurityPanel.tsx.
 */
export function buildProtectionRows(
  facts: readonly CapabilityFact[] | undefined,
  blocklist?: BlocklistStatusResponse,
  args: { locale?: string; nowMs?: number } = {},
): ProtectionRow[] {
  const locale = args.locale ?? 'en'
  return summarizeProtections(facts ? [...facts] : undefined).map(summary => {
    const key = summary.key
    const base = { key, labelKey: `security.capability_${key}` }
    if (summary.armed === 0 || summary.mode === null) {
      return { ...base, mark: 'off', coverage: { key: 'security.capabilityOff' }, issue: null, noteTitle: null }
    }
    const mode: TextRef = { key: PROTECTION_MODE_KEYS[summary.mode] ?? 'security.capabilityUnknown' }
    const armed = (facts ?? []).filter(fact => (
      fact.name === key && Boolean(fact.ecosystem) && fact.support === 'supported' && fact.mode !== 'off'
    ))
    let issue: ProtectionIssue | null = null
    if (summary.dataIssue && key !== 'manual_rules') {
      const affected = armed.filter(fact => fact.data_status === summary.dataIssue)
      issue = {
        capability: key,
        issue: summary.dataIssue,
        ecosystems: affected.map(fact => fact.ecosystem),
        lastSuccessAt: newest(affected.map(fact => fact.last_success_at)),
        warnOnly: onlyWarns(affected.map(fact => fact.ecosystem), armed, summary.mode),
      }
    }
    let coverage: TextRef = { key: 'overview.protectionArmed', params: { mode, count: summary.armed } }
    let waiting = false
    if (key === 'malicious_blocklist') {
      const ready = Math.max(0, summary.armed - summary.neverSynced)
      if (summary.neverSynced > 0) {
        coverage = { key: 'overview.protectionBlocklistReady', params: { mode, count: ready, value: formatCount(ready, locale) } }
      }
      const missing = blocklist?.enabled
        ? blocklist.ecosystems.filter(missingWithTraffic).map(entry => entry.ecosystem)
        : []
      if (!issue && missing.length > 0) {
        // The blocklist status names its own mode (warn: matches are served
        // and recorded as warnings); the facts may hold no row for a missing
        // ecosystem, so either source saying warn makes the issue warn-only.
        const warnOnly = (blocklist?.enabled === true && blocklist.mode === 'warn') || onlyWarns(missing, armed, summary.mode)
        issue = { capability: key, issue: 'missing', ecosystems: missing, lastSuccessAt: null, warnOnly }
      }
      waiting = ready === 0
    } else if (key === 'vulnerability_scanning' && summary.mode === 'alert_only') {
      coverage = { key: 'overview.protectionScanned', params: { count: summary.armed, value: formatCount(summary.armed, locale) } }
    }
    const mark: ProtectionMark = issue ? 'warning' : waiting ? 'waiting' : 'ok'
    const noteTitle: TextRef | null = issue?.lastSuccessAt
      ? { key: 'overview.protectionLastSuccess', params: { time: formatAgo(issue.lastSuccessAt, args.nowMs) } }
      : null
    return { ...base, mark, coverage, issue, noteTitle }
  })
}

/** R-STATE-4 (5): each warning row has exactly one B2 item; pass these to buildOverviewAttention. */
export function protectionIssues(rows: readonly ProtectionRow[]): ProtectionIssue[] {
  return rows.flatMap(row => (row.issue ? [row.issue] : []))
}

export interface StorageInventory {
  /** R-MOD-34: counts, or a muted PLACEHOLDER while the inventory is unknown. */
  packages: string
  objects: string
  known: boolean
}

/** Each count on its own: a reconciled inventory (reconcileCacheInventory) can know its objects but not yet its packages. */
export function storageInventory(cache: RuntimeCacheStorage | undefined, locale = 'en'): StorageInventory {
  const packages = cache?.packages ?? null
  const objects = cache?.entries ?? null
  return {
    packages: packages === null ? PLACEHOLDER : formatCount(packages, locale),
    objects: objects === null ? PLACEHOLDER : formatCount(objects, locale),
    known: packages !== null && objects !== null,
  }
}

/**
 * The cache figures tile 8 and the Storage panel share. GET /admin/runtime
 * samples the cache table through a 15 s memo; GET /admin/cache/distribution
 * (`byType`) groups the same table live. When the two disagree on whether the
 * cache holds anything (it was just emptied, or just filled from empty), the
 * composition stands: its totals replace the sample's bytes and objects, and
 * the package count, which only the sample has, is unknown until the sample
 * catches up (zero for an empty cache). Small differences between two reads of
 * a busy cache are not a disagreement and leave the sample as it is.
 */
export function reconcileCacheInventory<T extends { cache?: RuntimeCacheStorage }>(
  runtime: T | undefined,
  byType: readonly { size: number; file_count: number }[] | undefined,
): T | undefined {
  const cache = runtime?.cache
  if (!runtime || !cache || !byType || cache.entries === null) return runtime
  const objects = byType.reduce((sum, row) => sum + row.file_count, 0)
  if ((objects === 0) === (cache.entries === 0)) return runtime
  const bytes = byType.reduce((sum, row) => sum + row.size, 0)
  return { ...runtime, cache: { ...cache, logical_bytes: bytes, entries: objects, packages: objects === 0 ? 0 : null } }
}

/**
 * Served traffic (activation starts the download) and no list arrived because
 * the download failed (`failing` with `imported_at` null: 尚无数据，不拦截任何包
 * on the blocklist page). A first download in progress (`importing`, 下载中)
 * or queued behind another ecosystem (`waiting` once activated, 已排队) is how
 * every new instance starts, so it stays neutral; `not_served` and `offline`
 * are not faults an operator fixes here.
 */
function missingWithTraffic(entry: Extract<BlocklistStatusResponse, { enabled: true }>['ecosystems'][number]): boolean {
  return entry.state === 'failing' && entry.activated_at !== null && entry.imported_at === null
}

export interface DiskLine {
  /** 磁盘已用 {{used}} / {{total}} in ink. */
  used: TextRef
  /** · 可用 {{free}}, muted. */
  free: TextRef
  /** Meter fill, used ÷ total. */
  ratio: number
  /** R-ENC-27 tone of the meter and the line; the same tone as the B2 disk item. */
  tone: AlertTone | null
  /** The used percent as shown, without `%` (`31`, `<1`, `>99`): diskPercent(). */
  percent: string
  /** Accessible meter text 磁盘已用 31% (`problemDisk {percent}`), the B2 disk title too. */
  meterText: TextRef
  usedBytes: number
  freeBytes: number
  totalBytes: number
}

/**
 * The used percent for the disk line, the meter text and the B2 disk title:
 * formatPercent at 0 digits (R-ENC-5, R-ENC-6: `0`, `<1`, `31`, `>99`,
 * `100`; never a false zero), held one point below a threshold its tone has
 * not reached, so 89.6% reads 89 beside a neutral meter and 94.6% reads 94
 * beside a warning one.
 */
function diskPercent(usedRatio: number, tone: AlertTone | null): string {
  const figure = formatPercent(usedRatio, 0).replace('%', '')
  const shown = Number(figure)
  const warnAt = Math.round(DISK_WARN_RATIO * 100)
  const dangerAt = Math.round(DISK_DANGER_RATIO * 100)
  if (tone === null && shown >= warnAt) return String(warnAt - 1)
  if (tone === 'warning' && shown >= dangerAt) return String(dangerAt - 1)
  return figure
}

/** R-MOD-35: absent (null) when `disk.supported` is false or the totals are unknown. */
export function buildDiskLine(disk: RuntimeDisk | undefined, locale = 'en'): DiskLine | null {
  const usage = diskUsage(disk)
  if (!usage) return null
  const percent = diskPercent(usage.usedRatio, usage.tone)
  return {
    used: { key: 'overview.diskUsed', params: { used: formatBytes(usage.usedBytes, locale), total: formatBytes(usage.totalBytes, locale) } },
    free: { key: 'overview.diskFreeShort', params: { free: formatBytes(usage.freeBytes, locale) } },
    ratio: usage.usedRatio,
    tone: usage.tone,
    percent,
    meterText: { key: 'overview.problemDisk', params: { percent } },
    usedBytes: usage.usedBytes,
    freeBytes: usage.freeBytes,
    totalBytes: usage.totalBytes,
  }
}

/** R-IA-12: the B2 disk item input for buildOverviewAttention, null below 90%. */
export function diskAttention(line: DiskLine | null): { tone: AlertTone; usedRatio: number; percent: string; freeBytes: number; totalBytes: number } | null {
  if (!line?.tone) return null
  return { tone: line.tone, usedRatio: line.ratio, percent: line.percent, freeBytes: line.freeBytes, totalBytes: line.totalBytes }
}

export type RuntimeCpu =
  | { kind: 'unsupported'; text: TextRef }
  /** R-MOD-41: 6.1%（单核 = 100%）· 12 核; above 100% as computed (240.5%), no threshold tone. */
  | { kind: 'value'; value: string; basis: TextRef; cores: TextRef | null }

export interface RuntimeMemory {
  /** RSS (R-ENC-8), or 35.3 MB / 上限 512 MB (`memoryWithLimit`) with a reported limit. */
  value: Text
  /** 峰值 for a peak RSS; 运行时 when only the Go runtime's own view is known. */
  badge: TextRef | null
  /** R-ENC-33 (OWNER Q19): RSS at 90% of a reported limit; no limit, no tone. */
  tone: 'warning' | null
}

export interface RuntimeFigures {
  /** Null while pending. */
  cpu: RuntimeCpu | null
  memory: RuntimeMemory | null
  heap: string | null
  /** R-ENC-13 uptime with 启动于 {{time}} (R-ENC-16 anchor) as its `title` (OWNER Q9). */
  uptime: { text: Text; title: TextRef } | null
  host: string | null
  version: string | null
}

/**
 * R-MOD-41 to R-MOD-43: the six Runtime rows. Rendered by
 * overview/RuntimePanel.tsx.
 */
export function buildRuntimeFigures(
  runtime: Pick<RuntimeResponse, 'process' | 'go_runtime' | 'host'> | undefined,
  now: Pick<NowResponse, 'uptime_seconds' | 'now_unix' | 'version'> | undefined,
  args: { locale?: string; nowMs?: number } = {},
): RuntimeFigures {
  const locale = args.locale ?? 'en'
  const process = runtime?.process
  let cpu: RuntimeCpu | null = null
  if (process?.cpu.supported === false) cpu = { kind: 'unsupported', text: { key: 'overview.notSupported' } }
  else if (process?.cpu_percent !== undefined) {
    cpu = {
      kind: 'value',
      value: formatPercent(process.cpu_percent / 100, 1),
      basis: { key: 'overview.cpuBasis' },
      cores: process.cpu_cores ? { key: 'overview.cpuCores', params: { count: process.cpu_cores, value: formatCount(process.cpu_cores, locale) } } : null,
    }
  }
  let memory: RuntimeMemory | null = null
  if (runtime && process) {
    const rss = process.memory.supported && process.rss_bytes !== undefined ? process.rss_bytes : null
    const limit = process.memory_limit_bytes ?? 0
    memory = rss === null
      ? { value: formatBytes(runtime.go_runtime.sys_bytes, locale), badge: { key: 'overview.memoryRuntimeBadge' }, tone: null }
      : {
        value: limit > 0
          ? { key: 'overview.memoryWithLimit', params: { used: formatBytes(rss, locale), limit: formatBytes(limit, locale) } }
          : formatBytes(rss, locale),
        badge: process.rss_basis === 'peak' ? { key: 'overview.memoryPeakBadge' } : null,
        tone: memoryTone(rss, limit),
      }
  }
  const uptime = now
    ? {
      text: formatUptime(now.uptime_seconds),
      title: { key: 'overview.startedAt', params: { time: formatAnchor((now.now_unix - now.uptime_seconds) * 1000, args.nowMs) } },
    }
    : null
  return {
    cpu,
    memory,
    heap: runtime ? formatBytes(runtime.go_runtime.heap_alloc_bytes, locale) : null,
    uptime,
    host: runtime?.host.hostname || null,
    version: now?.version || null,
  }
}
