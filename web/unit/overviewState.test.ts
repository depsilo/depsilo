import { describe, expect, it } from 'vitest'

import type { DashboardPeriod, DashboardResponse, DashboardUpstream } from '../src/lib/adminApi.types'
import { deriveServiceStatus } from '../src/lib/dashboardOverview'
import {
  attentionCap,
  buildNoticeLine,
  buildStatusCapsule,
  buildStatusChecks,
  deriveOverviewState,
  layoutAttention,
  planBlocks,
  shouldShowConnectionGuide,
} from '../src/lib/overviewState'

const NOW = new Date(2026, 11, 13, 12, 0).getTime()
const DAY = 86_400_000

function window(total: number, hits = 0): DashboardPeriod {
  return { total_requests: total, hit_requests: hits, miss_requests: total - hits } as DashboardPeriod
}

type Overview = Pick<DashboardResponse, 'range' | 'window' | 'origin_coverage'>

function overview(total: number, hits = 0, { key = '24h', sinceMs = NOW - 30 * DAY }: { key?: DashboardResponse['range']['key']; sinceMs?: number } = {}): Overview {
  return {
    range: { key, start: new Date(NOW - DAY).toISOString(), end: new Date(NOW).toISOString() },
    window: window(total, hits),
    origin_coverage: { measured: true, since: new Date(sinceMs).toISOString(), window_complete: true },
  }
}

const notice = (args: Partial<Parameters<typeof buildNoticeLine>[0]>) => buildNoticeLine({
  range: '24h', layout: 'busy', switching: false, stale: false, locale: 'zh-CN', nowMs: NOW, ...args,
})

describe('shouldShowConnectionGuide (R-STATE-1)', () => {
  it('shows the guide without evidence, and never while switching, stale or pending', () => {
    const base = { usage: 'no-recent-evidence' as const, switching: false, stale: false, nowPending: false, recentPending: false }
    expect(shouldShowConnectionGuide(base)).toBe(true)
    expect(shouldShowConnectionGuide({ ...base, usage: 'waiting-first-request' })).toBe(true)
    expect(shouldShowConnectionGuide({ ...base, usage: 'empty-period' })).toBe(false)
    expect(shouldShowConnectionGuide({ ...base, usage: 'active' })).toBe(false)
    for (const flag of ['switching', 'stale', 'nowPending', 'recentPending'] as const) {
      expect(shouldShowConnectionGuide({ ...base, [flag]: true })).toBe(false)
    }
  })
})

describe('deriveOverviewState and planBlocks (R-STATE-1, R-STATE-2)', () => {
  /** Every query settled, no switch, no stale payload. */
  const settled = { usage: 'active' as const, switching: false, stale: false, nowPending: false, recentPending: false }

  it('derives the layout from the request evidence and the period requests', () => {
    expect(deriveOverviewState({ ...settled, usage: 'waiting-first-request', period: window(0) }).layout).toBe('fresh')
    expect(deriveOverviewState({ ...settled, usage: 'no-recent-evidence', period: window(0) }).layout).toBe('fresh')
    expect(deriveOverviewState({ ...settled, usage: 'unknown' }).layout).toBe('loading')
    expect(deriveOverviewState({ ...settled, usage: 'empty-period', period: window(0) }).layout).toBe('empty-period')
    expect(deriveOverviewState({ ...settled, period: window(1) }).layout).toBe('sparse')
    expect(deriveOverviewState({ ...settled, period: window(19) }).layout).toBe('sparse')
    expect(deriveOverviewState({ ...settled, period: window(20) }).layout).toBe('busy')
  })

  it('waits for the evidence queries instead of laying out a page the guide then replaces', () => {
    for (const usage of ['waiting-first-request', 'no-recent-evidence'] as const) {
      expect(deriveOverviewState({ ...settled, usage, period: window(0), nowPending: true }).layout).toBe('loading')
      expect(deriveOverviewState({ ...settled, usage, period: window(0), recentPending: true }).layout).toBe('loading')
    }
    // Metadata requests without a successful download still wait for the guide.
    expect(deriveOverviewState({ ...settled, usage: 'waiting-first-request', period: window(3), nowPending: true }).layout).toBe('loading')
    // A stale payload never shows the guide (B3): it is laid out by its count under the stale notice.
    expect(deriveOverviewState({ ...settled, usage: 'no-recent-evidence', period: window(0), stale: true }).layout).toBe('empty-period')
  })

  it('keeps the layout shown before a range switch until the new range arrives (R-STATE-6)', () => {
    const switching = { ...settled, usage: 'waiting-first-request' as const, period: window(0), switching: true }
    expect(deriveOverviewState({ ...switching, previous: 'fresh' }).layout).toBe('fresh')
    expect(deriveOverviewState({ ...settled, usage: 'empty-period', period: window(0), switching: true, previous: 'busy' }).layout).toBe('busy')
    // Without a settled layout to keep, a switch on a page without evidence waits.
    expect(deriveOverviewState({ ...switching, previous: 'loading' }).layout).toBe('loading')
    expect(deriveOverviewState(switching).layout).toBe('loading')
    expect(deriveOverviewState({ ...settled, period: window(48_205), switching: true }).layout).toBe('busy')
  })

  it('adds trouble for an unhealthy status or a danger or warning item, not for info alone', () => {
    const busy = { ...settled, period: window(48_205) }
    expect(deriveOverviewState({ ...busy, health: 'healthy', items: [{ tone: 'info' }] }).trouble).toBe(false)
    expect(deriveOverviewState({ ...busy, health: 'healthy', items: [{ tone: 'warning' }] }).trouble).toBe(true)
    expect(deriveOverviewState({ ...busy, health: 'partial' }).trouble).toBe(true)
    expect(deriveOverviewState({ ...busy, health: 'unknown' }).trouble).toBe(true)
    expect(deriveOverviewState({ ...busy, health: 'unavailable', statusPending: true }).trouble).toBe(false)
  })

  it('lets the guide replace the KPI band, traffic and breakdowns only when fresh', () => {
    expect(planBlocks('fresh')).toEqual({
      guide: true, kpis: false, traffic: false, fetchesByUpstream: false, upstreamHealthFullWidth: true, breakdowns: false,
    })
    for (const layout of ['loading', 'empty-period', 'sparse', 'busy'] as const) {
      expect(planBlocks(layout)).toMatchObject({ guide: false, kpis: true, traffic: true, fetchesByUpstream: true, breakdowns: true })
    }
  })
})

describe('buildNoticeLine (B1, R-STATE-3, R-STATE-6)', () => {
  it('states the owner sparse line: data start plus the zero-hit guidance', () => {
    const line = notice({ overview: overview(1, 0, { sinceMs: new Date(2026, 11, 12, 11, 40).getTime() + DAY / 2 }), layout: 'sparse' })
    expect(line.scope).toEqual({ key: 'overview.dataSince', params: { time: '12/12 23:40' } })
    expect(line.notice).toEqual({
      kind: 'verify-cache', tone: 'info', text: { key: 'overview.verifyCacheHint', params: { count: 1, value: '1' } },
      action: { labelKey: 'overview.verifyCacheAction', target: { kind: 'route', route: 'verifyClient' } },
    })
  })

  it('warns about zero hits from 20 requests and points at the fetched requests', () => {
    expect(notice({ overview: overview(20) }).notice).toMatchObject({
      kind: 'zero-hits', tone: 'warning', text: { key: 'overview.zeroHitWarning', params: { count: 20, value: '20' } },
      action: { labelKey: 'overview.zeroHitAction', target: { kind: 'route', route: 'accessLogs', search: '?result=miss' } },
    })
    expect(notice({ overview: overview(20, 1) }).notice).toBeNull()
  })

  it('offers 30 days for an empty period unless the range is already 30 days or all time', () => {
    expect(notice({ overview: overview(0), layout: 'empty-period' }).notice).toEqual({
      kind: 'empty-period', tone: 'info', text: { key: 'overview.emptyPeriod' },
      action: { labelKey: 'overview.expandRange', target: { kind: 'range', range: '30d' } },
    })
    expect(notice({ overview: overview(0, 0, { key: '30d' }), range: '30d', layout: 'empty-period' }).notice?.action).toBeNull()
  })

  it('ranks stale over switching over the period notices, with one action at most', () => {
    const stale = notice({ overview: overview(0), stale: true, switching: true })
    expect(stale.notice).toMatchObject({ kind: 'stale', tone: 'warning', text: { key: 'overview.overviewStale', params: { range: { key: 'dashboard.range24h' } } } })
    expect(stale.notice?.action).toEqual({ labelKey: 'common.retry', target: { kind: 'retry' } })
    expect(notice({ overview: overview(0, 0, { key: 'all' }), stale: true }).notice?.text).toEqual({ key: 'overview.overviewStaleAll' })
    const switching = notice({ overview: overview(0, 0, { sinceMs: NOW - DAY / 2 }), switching: true })
    expect(switching).toEqual({ scope: null, notice: { kind: 'switching', tone: 'info', text: { key: 'overview.switchingRange' }, action: null } })
  })

  it('states the all-time start in UTC only with requests, and nothing on a fresh page', () => {
    const all = (total: number) => notice({ overview: { ...overview(total, total, { key: 'all' }), range: { key: 'all', start: '2025-07-01T00:00:00Z', end: new Date(NOW).toISOString() } }, range: 'all' })
    expect(all(5).scope).toEqual({ key: 'overview.allTimeSince', params: { date: '2025/7/1' } })
    expect(all(0).scope).toBeNull()
    expect(notice({ overview: overview(0, 0, { sinceMs: NOW - DAY / 2 }), layout: 'fresh', stale: true })).toEqual({ scope: null, notice: null })
  })
})

describe('buildStatusCapsule (R-HDR-3, R-STATE-4, R-STATE-7)', () => {
  it('says healthy for info items alone and counts every open item', () => {
    expect(buildStatusCapsule({ health: 'healthy', pending: false, items: [] })).toEqual({
      tone: 'ok', label: { key: 'overview.statusHealthy' }, count: 0, isolated: null,
    })
    expect(buildStatusCapsule({ health: 'healthy', pending: false, items: [{ tone: 'info' }] })).toEqual({
      tone: 'ok', count: 1, isolated: null,
      label: { key: 'overview.statusWithItems', params: { status: { key: 'overview.statusHealthy' }, items: { key: 'overview.openItems', params: { count: 1 } } } },
    })
  })

  it('takes the worst of health and items', () => {
    const nine = Array.from({ length: 9 }, (_, index) => ({ tone: index === 0 ? 'danger' as const : 'warning' as const }))
    expect(buildStatusCapsule({ health: 'partial', pending: false, items: nine })).toMatchObject({ tone: 'danger', count: 9 })
    expect(buildStatusCapsule({ health: 'partial', pending: false, items: nine }).label.params?.status).toEqual({ key: 'overview.serviceAttention' })
    expect(buildStatusCapsule({ health: 'unavailable', pending: false, items: [] }).tone).toBe('danger')
    expect(buildStatusCapsule({ health: 'unknown', pending: false, items: [] }).tone).toBe('warning')
    expect(buildStatusCapsule({ health: 'healthy', pending: false, items: [{ tone: 'warning' }, { tone: 'info' }] }).tone).toBe('warning')
  })

  it('checks while pending and names isolated mode without changing the tone', () => {
    expect(buildStatusCapsule({ pending: true, items: [{ tone: 'danger' }], offline: true })).toEqual({
      tone: 'neutral', label: { key: 'overview.checkingHealth' }, count: 0, isolated: { key: 'overview.isolatedMode' },
    })
    expect(buildStatusCapsule({ health: 'healthy', pending: false, items: [], offline: true })).toMatchObject({ tone: 'ok', isolated: { key: 'overview.isolatedMode' } })
  })
})

describe('layoutAttention (B2)', () => {
  const item = (key: string, tone: 'danger' | 'warning' | 'info') => ({ key, tone })
  /** Health healthy and the suggestion count loaded: an empty list is an all-clear. */
  const confirmed = { health: 'healthy' as const, suggestionsKnown: true }

  it('hides the block without items and uses one compact line for info items', () => {
    expect(layoutAttention([], 3, confirmed)).toMatchObject({ form: 'hidden', count: 0, note: null })
    const compact = layoutAttention([item('security', 'info'), item('other', 'info')], 3, confirmed)
    expect(compact).toMatchObject({ form: 'compact', shown: [item('security', 'info')], hidden: [item('other', 'info')], tone: 'info', note: null })
  })

  it('renders an unconfirmed line instead of an all-clear it cannot confirm (§3.2, §3.4)', () => {
    expect(layoutAttention([], 3, { health: 'healthy', suggestionsKnown: false })).toEqual({
      form: 'unconfirmed', shown: [], hidden: [], line: null, tone: null, count: 0, note: { key: 'overview.attentionSuggestionsUnknown' },
    })
    for (const health of ['unknown', 'partial', 'unavailable', undefined] as const) {
      expect(layoutAttention([], 2, { health, suggestionsKnown: true })).toMatchObject({ form: 'unconfirmed', note: { key: 'overview.attentionUnknown' } })
    }
    // Items say more than the note; while the status loads nothing is reserved (R-STATE-5).
    expect(layoutAttention([item('cache', 'warning')], 3, { health: 'partial', suggestionsKnown: false }).form).toBe('panel')
    expect(layoutAttention([item('cache', 'warning')], 3, { ...confirmed, pending: true })).toMatchObject({ form: 'hidden', count: 0, note: null })
    expect(layoutAttention([], 3, { suggestionsKnown: false, pending: true }).form).toBe('hidden')
  })

  it('caps the trouble grid at two rows and names every hidden item, warnings first', () => {
    const trouble = [
      item('nuget', 'danger'), item('policy', 'warning'), item('cache', 'warning'), item('disk', 'warning'),
      item('tuna', 'warning'), item('official', 'warning'), item('public-clients', 'warning'), item('protection', 'warning'),
      item('security', 'info'),
    ]
    const panel = layoutAttention(trouble, 3, confirmed)
    expect(panel.form).toBe('panel')
    expect(panel.tone).toBe('danger')
    expect(panel.shown.map(entry => entry.key)).toEqual(['nuget', 'policy', 'cache', 'disk', 'tuna', 'official'])
    expect(panel.hidden.map(entry => entry.key)).toEqual(['public-clients', 'protection', 'security'])
    expect(panel.line).toBeNull()
    expect(layoutAttention(trouble, 2, confirmed).shown).toHaveLength(4)
    // S's one column holds three items (spec §7), the rest go to the overflow line.
    const phone = layoutAttention(trouble, 1, confirmed)
    expect(phone.shown.map(entry => entry.key)).toEqual(['nuget', 'policy', 'cache'])
    expect(phone.hidden.map(entry => entry.key)).toEqual(['disk', 'tuna', 'official', 'public-clients', 'protection', 'security'])
    expect([attentionCap(3), attentionCap(2), attentionCap(1)]).toEqual([6, 4, 3])
  })

  it('puts the single info item on the line when nothing else is hidden', () => {
    const panel = layoutAttention([item('cache', 'warning'), item('security', 'info')], 2, confirmed)
    expect(panel).toMatchObject({ form: 'panel', tone: 'warning', hidden: [], line: item('security', 'info'), count: 2 })
  })
})

describe('buildStatusChecks (R-HDR-3, OWNER Q11)', () => {
  const ready = { status: 'ready', version: 'test', checks: { database: 'ready', storage: 'ready' } } as const
  const member = (id: number, overrides: Partial<DashboardUpstream> = {}): DashboardUpstream => ({
    id, name: `u${id}`, adapter: 'pypi', healthy: true, avg_latency_ms: 100, success_rate: 1, in_use: true, ...overrides,
  })
  const status = (extra: Partial<Parameters<typeof deriveServiceStatus>[0]> = {}) => deriveServiceStatus({
    nowAvailable: true, readiness: ready, upstreams: [member(1), member(2, { in_use: false })], upstreamsAvailable: true,
    policyNeedsAttention: false, policyAvailable: true, ...extra,
  })
  const view = (checks: ReturnType<typeof buildStatusChecks>) => checks.map(check => [check.key, check.tone, check.state.key, check.previous])

  it('lists database, storage, upstreams with the fleet counts, and package rules when all is well', () => {
    const checks = buildStatusChecks({ status: status(), readiness: ready, upstreamsAvailable: true })
    expect(view(checks)).toEqual([
      ['database', 'ok', 'overview.checkReady', false],
      ['storage', 'ok', 'overview.checkReady', false],
      ['upstreams', 'ok', 'overview.checkReady', false],
      ['policy', 'ok', 'overview.checkReady', false],
    ])
    expect(checks.map(check => check.labelKey)).toEqual(['overview.healthChecks.database', 'overview.healthChecks.storage', 'overview.checkUpstreams', 'overview.checkPolicy'])
    expect(checks[2].value).toEqual({ key: 'overview.usableCount', params: { inUse: 1, standby: 1 } })
    expect(checks.filter(check => check.key !== 'upstreams').every(check => check.value === null)).toBe(true)
  })

  it('puts the worst check first (R-STATE-4 (1)) and marks readings older than a failed refresh', () => {
    const down = { status: 'not_ready', version: 'test', checks: { database: 'ready', storage: 'unavailable' } } as const
    const trouble = status({
      readiness: down, upstreams: [member(1, { healthy: false }), member(2, { in_use: false })], policyNeedsAttention: true, policyStale: true,
    })
    expect(view(buildStatusChecks({ status: trouble, readiness: down, upstreamsAvailable: true }))).toEqual([
      ['storage', 'danger', 'overview.checkUnavailable', false],
      ['upstreams', 'warning', 'overview.checkAttention', false],
      ['policy', 'warning', 'overview.checkAttention', true],
      ['database', 'ok', 'overview.checkReady', false],
    ])
    expect(buildStatusChecks({ status: trouble, readiness: down, upstreamsAvailable: true })[1].value).toEqual({
      key: 'overview.usableCountDown', params: { inUse: 0, down: 1, standby: 1 },
    })
  })

  it('gives the upstream check the tone of its B2 items (R-ENC-29)', () => {
    const tone = (upstreams: DashboardUpstream[]) => buildStatusChecks({ status: status({ upstreams }), readiness: ready, upstreamsAvailable: true })
      .find(check => check.key === 'upstreams')?.tone
    // Down with a healthy standby to fall back to: warning, as its B2 item.
    expect(tone([member(1, { healthy: false }), member(2, { in_use: false })])).toBe('warning')
    // Down with no usable sibling: danger, as its B2 item.
    expect(tone([member(1, { healthy: false }), member(2, { in_use: false, healthy: false })])).toBe('danger')
  })

  it('says unknown for a signal never read, and keeps the last reading of a stale one', () => {
    const unread = status({ readiness: undefined, upstreams: [], upstreamsAvailable: false, policyAvailable: false })
    expect(view(buildStatusChecks({ status: unread, upstreamsAvailable: false }))).toEqual([
      ['database', 'unknown', 'overview.checkUnknown', false],
      ['storage', 'unknown', 'overview.checkUnknown', false],
      ['upstreams', 'unknown', 'overview.checkUnknown', false],
      ['policy', 'unknown', 'overview.checkUnknown', false],
    ])
    expect(buildStatusChecks({ status: unread, upstreamsAvailable: false })[2].value).toBeNull()
    const stale = status({ readinessStale: true, upstreamsStale: true, policyStale: true })
    expect(view(buildStatusChecks({ status: stale, readiness: ready, upstreamsAvailable: true })).map(([key, tone, , previous]) => [key, tone, previous])).toEqual([
      ['database', 'ok', true], ['storage', 'ok', true], ['upstreams', 'ok', true], ['policy', 'ok', true],
    ])
  })
})
