/**
 * Page states of the Overview (design brief R-STATE-1 to R-STATE-7, blocks B0
 * to B3): which layout state the page is in, what each block renders, the one
 * notice line, the status capsule and its dialog's checks row, and the form
 * of the Attention block. Like the other overview modules it returns facts
 * and i18n references, no copy.
 */
import type { DashboardPeriod, DashboardRange, DashboardResponse, ReadinessResponse } from './adminApi.types'
import {
  MIN_RATE_SAMPLES,
  type DashboardActivityState,
  type ServiceHealth,
  type ServiceProblemCode,
  type ServiceStatusModel,
} from './dashboardOverview'
import { formatAnchor, formatCount, formatUtcDate } from './numberFormat'
import type { AttentionTone } from './overviewCockpit'
import { dataScope } from './overviewKpis'
import { upstreamIssueTone, usableSiblingCount } from './overviewThresholds'
import { fleetCounts } from './overviewUpstreams'
import type { TextRef } from './textRef'

/**
 * R-STATE-1 fresh trigger, the existing Dashboard.tsx rule: no request
 * evidence, and never during a range switch, with a stale payload, or while
 * the live and recent queries that could supply evidence are pending.
 */
export function shouldShowConnectionGuide(args: {
  usage: DashboardActivityState
  switching: boolean
  stale: boolean
  nowPending: boolean
  recentPending: boolean
}): boolean {
  return (args.usage === 'no-recent-evidence' || args.usage === 'waiting-first-request')
    && !args.switching && !args.stale && !args.nowPending && !args.recentPending
}

/** R-STATE-1: four layout states plus the empty period; loading until the period arrives. */
export type OverviewLayoutState = 'loading' | 'fresh' | 'empty-period' | 'sparse' | 'busy'

export interface OverviewState {
  layout: OverviewLayoutState
  /** Trouble combines with sparse or busy: health partial, unavailable or unknown, or a danger or warning item. */
  trouble: boolean
}

export interface OverviewStateArgs {
  /** deriveUsageState(): the request evidence. */
  usage: DashboardActivityState
  period?: Pick<DashboardPeriod, 'total_requests'>
  /** The selected range differs from the payload's (Dashboard.tsx `swapped`). */
  switching: boolean
  /** The latest overview refresh failed while an older payload is shown. */
  stale: boolean
  /** The live (`/now`) and recent-request queries that can supply evidence are pending. */
  nowPending: boolean
  recentPending: boolean
  /** The layout of the previous render; the view keeps it so a range switch holds the page's shape. */
  previous?: OverviewLayoutState
  health?: ServiceHealth
  /** While the status loads, nothing is called trouble. */
  statusPending?: boolean
  items?: readonly { tone: AttentionTone }[]
}

/**
 * R-STATE-1 layout, decided in this order: fresh when the guide shows
 * (shouldShowConnectionGuide); during a range switch, the layout shown
 * before it (R-STATE-6), so the page keeps its shape under 正在切换; loading
 * until the period arrives, and while a page without request evidence waits
 * for the queries that decide the guide, so 这段时间没有请求 never flashes
 * before the guide replaces it; then empty-period, sparse (1-19 requests) or
 * busy from the period's requests. A stale payload never shows the guide
 * (B3) and is laid out by its count. Trouble is independent of the layout.
 */
export function deriveOverviewState(args: OverviewStateArgs): OverviewState {
  const unhealthy = args.health === 'partial' || args.health === 'unavailable' || args.health === 'unknown'
  const alerting = (args.items ?? []).some(item => item.tone === 'danger' || item.tone === 'warning')
  return { layout: layoutState(args), trouble: !args.statusPending && (unhealthy || alerting) }
}

function layoutState(args: OverviewStateArgs): OverviewLayoutState {
  if (shouldShowConnectionGuide(args)) return 'fresh'
  if (args.switching && args.previous && args.previous !== 'loading') return args.previous
  const requests = args.period?.total_requests
  if (requests === undefined || args.usage === 'unknown') return 'loading'
  const noEvidence = args.usage === 'no-recent-evidence' || args.usage === 'waiting-first-request'
  if (noEvidence && !args.stale) return 'loading'
  if (requests <= 0) return 'empty-period'
  return requests < MIN_RATE_SAMPLES ? 'sparse' : 'busy'
}

/** R-STATE-2: which blocks exist. B0, B1, B2 and B8 always have a slot; B1 and B2 may be empty. */
export interface OverviewBlocks {
  /** B3 Connection guide, fresh only; it replaces B4 and B5. */
  guide: boolean
  /** B4 KPI band. */
  kpis: boolean
  /** B5 Activity and Live. */
  traffic: boolean
  /** B6 Fetches by upstream; Upstream health is always rendered. */
  fetchesByUpstream: boolean
  /** Upstream health spans the full 24 columns (fresh), else it shares B6. */
  upstreamHealthFullWidth: boolean
  /** B7 Top packages and Ecosystems. */
  breakdowns: boolean
}

export function planBlocks(layout: OverviewLayoutState): OverviewBlocks {
  const fresh = layout === 'fresh'
  return {
    guide: fresh,
    kpis: !fresh,
    traffic: !fresh,
    fetchesByUpstream: !fresh,
    upstreamHealthFullWidth: fresh,
    breakdowns: !fresh,
  }
}

/** Where a notice action leads: retry the overview, switch the range, or open a page (Quick Start's client check, access logs). */
export type NoticeTarget =
  | { kind: 'retry' }
  | { kind: 'range'; range: DashboardRange }
  | { kind: 'route'; route: 'verifyClient' | 'accessLogs'; search?: string }

export interface NoticeAction {
  labelKey: string
  target: NoticeTarget
}

export type NoticeKind = 'stale' | 'switching' | 'empty-period' | 'verify-cache' | 'zero-hits'

export interface OverviewNotice {
  kind: NoticeKind
  tone: 'warning' | 'info'
  text: TextRef
  action: NoticeAction | null
}

/** B1: a muted scope segment and at most one state notice with at most one action. */
export interface NoticeLine {
  scope: TextRef | null
  notice: OverviewNotice | null
}

/** The range names the stale notice uses today (`overviewStale` {{range}}). */
const STALE_RANGE_KEYS: Record<DashboardRange, string> = {
  '1h': 'dashboard.range1h',
  '24h': 'dashboard.range24h',
  '7d': 'dashboard.range7d',
  '30d': 'dashboard.range30d',
  all: 'dashboard.rangeAll',
}

/**
 * B1 (R-STATE-2, R-STATE-3, R-STATE-6). Scope: 数据自 {{time}} 起 when the
 * data start is later than the range start, or 全部统计自 {{date}}（UTC）起 for
 * 全部时间 with requests; hidden while switching (the payload is the previous
 * range's). Notice by priority: stale refresh (warning, retry) > range
 * switching (info) > empty period (info, 查看最近 30 天 unless the range is
 * already 30 天 or 全部时间) > zero hits with 1-19 requests (info, 如何验证)
 * > zero hits with 20 or more (warning, 查看访问日志). Fresh renders nothing.
 * Replaces the notice paragraphs of Dashboard.tsx and `coverageDetail`.
 */
export function buildNoticeLine(args: {
  overview?: Pick<DashboardResponse, 'range' | 'window' | 'origin_coverage'>
  /** The range the operator selected; the payload can still be the previous one while switching. */
  range: DashboardRange
  layout: OverviewLayoutState
  switching: boolean
  /** The latest overview refresh failed while an older payload is shown. */
  stale: boolean
  locale?: string
  nowMs?: number
}): NoticeLine {
  const { overview, switching } = args
  if (args.layout === 'fresh') return { scope: null, notice: null }
  const period = overview?.window
  let scope: TextRef | null = null
  if (overview && !switching) {
    if (overview.range.key === 'all') {
      if ((period?.total_requests ?? 0) > 0) {
        scope = { key: 'overview.allTimeSince', params: { date: formatUtcDate(overview.range.start, args.locale) } }
      }
    } else {
      const since = dataScope(overview).dataSince
      if (since) scope = { key: 'overview.dataSince', params: { time: formatAnchor(since, args.nowMs) } }
    }
  }
  return { scope, notice: stateNotice(args, period) }
}

function stateNotice(
  args: { overview?: Pick<DashboardResponse, 'range'>; range: DashboardRange; switching: boolean; stale: boolean; locale?: string },
  period: DashboardPeriod | undefined,
): OverviewNotice | null {
  if (args.stale) {
    const shown = args.overview?.range.key ?? args.range
    return {
      kind: 'stale',
      tone: 'warning',
      text: shown === 'all' ? { key: 'overview.overviewStaleAll' } : { key: 'overview.overviewStale', params: { range: { key: STALE_RANGE_KEYS[shown] } } },
      action: { labelKey: 'common.retry', target: { kind: 'retry' } },
    }
  }
  if (args.switching) return { kind: 'switching', tone: 'info', text: { key: 'overview.switchingRange' }, action: null }
  if (!period) return null
  const requests = period.total_requests
  if (requests <= 0) {
    return {
      kind: 'empty-period',
      tone: 'info',
      text: { key: 'overview.emptyPeriod' },
      action: args.range === '30d' || args.range === 'all' ? null
        : { labelKey: 'overview.expandRange', target: { kind: 'range', range: '30d' } },
    }
  }
  if (period.hit_requests > 0) return null
  const params = { count: requests, value: formatCount(requests, args.locale) }
  return requests < MIN_RATE_SAMPLES
    ? {
      kind: 'verify-cache',
      tone: 'info',
      text: { key: 'overview.verifyCacheHint', params },
      action: { labelKey: 'overview.verifyCacheAction', target: { kind: 'route', route: 'verifyClient' } },
    }
    : {
      kind: 'zero-hits',
      tone: 'warning',
      text: { key: 'overview.zeroHitWarning', params },
      action: { labelKey: 'overview.zeroHitAction', target: { kind: 'route', route: 'accessLogs', search: '?result=miss' } },
    }
}

export type CapsuleTone = 'ok' | 'warning' | 'danger' | 'neutral'

/** B0 status capsule (R-HDR-3, R-STATE-4 (3), R-STATE-7). */
export interface StatusCapsule {
  tone: CapsuleTone
  /** Visible text and accessible name: 服务正常, 服务需关注 · 9 项待处理, or 正在检查服务状态. */
  label: TextRef
  /** B0's count, equal to B2's. */
  count: number
  /** Appended as · 隔离模式 in isolated mode: a mode, not a problem (no item, no tone change). */
  isolated: TextRef | null
}

/**
 * Tone = the worst of health and items: danger if health is unavailable or an
 * item is danger; warning if health is partial or unknown or an item is
 * warning; info items alone keep the ok tone. Rendered by
 * overview/StatusCapsule.tsx (B0).
 */
export function buildStatusCapsule(args: {
  health?: ServiceHealth
  pending: boolean
  items: readonly { tone: AttentionTone }[]
  /** `overview.offline` (isolated mode). */
  offline?: boolean
}): StatusCapsule {
  const isolated: TextRef | null = args.offline ? { key: 'overview.isolatedMode' } : null
  if (args.pending) return { tone: 'neutral', label: { key: 'overview.checkingHealth' }, count: 0, isolated }
  const tones = new Set(args.items.map(item => item.tone))
  const tone: CapsuleTone = args.health === 'unavailable' || tones.has('danger') ? 'danger'
    : args.health === 'partial' || args.health === 'unknown' || tones.has('warning') ? 'warning'
    : 'ok'
  const status: TextRef = { key: tone === 'ok' ? 'overview.statusHealthy' : 'overview.serviceAttention' }
  const count = args.items.length
  return {
    tone,
    label: count > 0 ? { key: 'overview.statusWithItems', params: { status, items: { key: 'overview.openItems', params: { count } } } } : status,
    count,
    isolated,
  }
}

export type StatusCheckKey = 'database' | 'storage' | 'upstreams' | 'policy'
export type StatusCheckTone = 'ok' | 'warning' | 'danger' | 'unknown'

/** One entry of the status dialog's checks row: 数据库, 缓存存储, 上游 13 在用 · 15 备用, 包规则. */
export interface StatusCheck {
  key: StatusCheckKey
  labelKey: string
  tone: StatusCheckTone
  /** 就绪, 需关注, 不可用 or 未知 (`checkReady`, `checkAttention`, `checkUnavailable`, `checkUnknown`). */
  state: TextRef
  /** Upstreams only: the fleet counts (`usableCount`, `usableCountDown`); null without a payload or an Upstream. */
  value: TextRef | null
  /** The reading predates a failed refresh: prefix 上次状态 · (`previousState`), as the dialog does today. */
  previous: boolean
}

const CHECK_STATE_KEYS: Record<StatusCheckTone, string> = {
  ok: 'overview.checkReady',
  warning: 'overview.checkAttention',
  danger: 'overview.checkUnavailable',
  unknown: 'overview.checkUnknown',
}

const CHECK_RANK: Record<StatusCheckTone, number> = { danger: 0, warning: 1, unknown: 2, ok: 3 }

/** The upstream check mirrors the B2 upstream items: their worst tone, ok without one. */
function upstreamsTone(status: ServiceStatusModel): StatusCheckTone {
  if (status.upstreamIssues.length === 0) return 'ok'
  const danger = status.upstreamIssues.some(issue => upstreamIssueTone(
    issue.checks.includes('unavailable'), usableSiblingCount(issue, status.upstreams),
  ) === 'danger')
  return danger ? 'danger' : 'warning'
}

/**
 * R-HDR-3, OWNER Q11: the four basic checks move from the Attention card
 * into the status dialog. Database and storage read the readiness checks;
 * upstreams take the worst tone of their B2 items (R-ENC-29: danger for an
 * unavailable member with no usable sibling, else warning) and carry the
 * fleet counts (fleetCounts); package rules warn when the snapshot needs
 * attention. A signal never read is unknown; a stale one keeps its last
 * reading, marked `previous`. Ordered worst first (R-STATE-4 (1)), then
 * database, storage, upstreams, package rules. Rendered by
 * overview/StatusDialog.tsx.
 */
export function buildStatusChecks(args: {
  status: ServiceStatusModel
  readiness?: Pick<ReadinessResponse, 'checks'>
  /** An upstream payload exists, stale or not. */
  upstreamsAvailable: boolean
}): StatusCheck[] {
  const { status } = args
  const has = (code: ServiceProblemCode) => status.problems.some(problem => problem.code === code)
  const check = (key: StatusCheckKey, labelKey: string, tone: StatusCheckTone, previous: boolean, value: TextRef | null = null): StatusCheck => (
    { key, labelKey, tone, state: { key: CHECK_STATE_KEYS[tone] }, value, previous }
  )
  const readinessTone = (value: 'ready' | 'unavailable' | undefined): StatusCheckTone => (
    value === 'ready' ? 'ok' : value === 'unavailable' ? 'danger' : 'unknown'
  )
  const checks = [
    check('database', 'overview.healthChecks.database', readinessTone(args.readiness?.checks.database), has('readiness-stale')),
    check('storage', 'overview.healthChecks.storage', readinessTone(args.readiness?.checks.storage), has('readiness-stale')),
    check(
      'upstreams', 'overview.checkUpstreams',
      !args.upstreamsAvailable ? 'unknown' : upstreamsTone(status),
      has('upstream-status-stale'),
      args.upstreamsAvailable ? fleetCounts(status.upstreams).label : null,
    ),
    check(
      'policy', 'overview.checkPolicy',
      has('policy') ? 'warning' : has('policy-status-unavailable') ? 'unknown' : 'ok',
      has('policy-status-stale'),
    ),
  ]
  return checks
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => CHECK_RANK[a.entry.tone] - CHECK_RANK[b.entry.tone] || a.index - b.index)
    .map(({ entry }) => entry)
}

/**
 * B2: hidden with no item once the all-clear is confirmed (or while the
 * status loads); unconfirmed with no item when it is not; compact with only
 * info items; a panel with any danger or warning item.
 */
export type AttentionForm = 'hidden' | 'unconfirmed' | 'compact' | 'panel'

export interface AttentionLayout<T> {
  form: AttentionForm
  /** Compact: the first info item. Panel: the danger and warning grid, at most two rows. */
  shown: T[]
  /**
   * Every item not shown, warnings first and info last: compact 另有 {{count}} 项,
   * panel 另有 {{count}} 项：{{titles}} (`attentionMore`). Empty when nothing is hidden.
   */
  hidden: T[]
  /** Panel only: the one info item on the full-width line when nothing else is hidden. */
  line: T | null
  /** The chip's tone: the worst item tone. */
  tone: AttentionTone | null
  /** B2's count, equal to the capsule's. */
  count: number
  /**
   * Unconfirmed only: the one muted line in place of an all-clear,
   * `attentionSuggestionsUnknown` when health is healthy and only the
   * suggestion count is unknown, else `attentionUnknown`. Null otherwise.
   */
  note: TextRef | null
}

/** What the page knows about the items; an empty list is an all-clear only when health and suggestions are known. */
export interface AttentionCertainty {
  /** The service status is loading: nothing is reserved (R-STATE-5), whatever the items. */
  pending?: boolean
  health?: ServiceHealth
  /** The security suggestion count loaded; pending or failed is unknown. */
  suggestionsKnown: boolean
}

/**
 * Items B2's grid shows: two rows at L and M, three in S's one column (spec
 * §7, §3.4). Titles and details wrap instead of being cut and their lists are
 * bounded (boundedList). A full English grid of long titles can still run
 * about two lines past the 256px budget of R-IA-14 (298px at 1280 wide in the
 * `crowded` e2e scenario); that is accepted, since a cut problem costs more
 * than a lower fold, and the page is then in trouble anyway.
 */
export function attentionCap(columns: 1 | 2 | 3): number {
  return columns === 1 ? 3 : columns * 2
}

/**
 * B2 forms (§3.2, §3.4, R-STATE-4 (1)): items arrive sorted danger, warning,
 * info (buildOverviewAttention). Without items the block is not rendered
 * only when health is healthy and the suggestion count is known (B0's 服务正常
 * is then the page's only all-clear); otherwise one unconfirmed line says the
 * page cannot tell. The panel grid holds danger and warning items, capped at
 * two rows of `columns` at L (3 x 2) and M (2 x 2) and at three items in S's
 * one column (spec §7); one full-width line follows: the overflow line
 * (attentionOverflowText: the count, up to LIST_BOUND hidden titles, then how
 * many more), or, when nothing is hidden, the single info item.
 */
export function layoutAttention<T extends { tone: AttentionTone }>(
  items: readonly T[],
  columns: 1 | 2 | 3,
  certainty: AttentionCertainty,
): AttentionLayout<T> {
  const empty = (form: AttentionForm, note: TextRef | null): AttentionLayout<T> => (
    { form, shown: [], hidden: [], line: null, tone: null, count: 0, note }
  )
  if (certainty.pending) return empty('hidden', null)
  const count = items.length
  const urgent = items.filter(item => item.tone !== 'info')
  const info = items.filter(item => item.tone === 'info')
  if (count === 0) {
    if (certainty.health === 'healthy' && certainty.suggestionsKnown) return empty('hidden', null)
    return empty('unconfirmed', { key: certainty.health === 'healthy' ? 'overview.attentionSuggestionsUnknown' : 'overview.attentionUnknown' })
  }
  if (urgent.length === 0) {
    return { form: 'compact', shown: info.slice(0, 1), hidden: info.slice(1), line: null, tone: 'info', count, note: null }
  }
  const cap = attentionCap(columns)
  const overflow = urgent.slice(cap)
  const tone: AttentionTone = urgent.some(item => item.tone === 'danger') ? 'danger' : 'warning'
  if (overflow.length === 0 && info.length <= 1) {
    return { form: 'panel', shown: urgent, hidden: [], line: info[0] ?? null, tone, count, note: null }
  }
  return { form: 'panel', shown: urgent.slice(0, cap), hidden: [...overflow, ...info], line: null, tone, count, note: null }
}
