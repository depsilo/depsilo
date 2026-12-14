import { describe, expect, it } from 'vitest'

import type { BlocklistStatusResponse, CapabilityFact, RuntimeResponse, SecurityDashboard } from '../src/lib/adminApi.types'
import { NBSP, PLACEHOLDER } from '../src/lib/numberFormat'
import {
  buildDiskLine,
  buildProtectionRows,
  buildRuntimeFigures,
  diskAttention,
  lastScan,
  protectionIssues,
  protectionNoteKey,
  reconcileCacheInventory,
  securityLead,
  severityBar,
  storageInventory,
} from '../src/lib/overviewResources'

const nb = (text: string) => text.replaceAll(' ', NBSP)
const GB = 1024 ** 3
const NOW = Date.UTC(2026, 11, 13, 12)

function security(overrides: Partial<SecurityDashboard> = {}): SecurityDashboard {
  return {
    total_vulnerabilities: 0, affected_packages: 0, by_severity: { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 },
    last_scan_at: null, scan_in_progress: false, ...overrides,
  } as SecurityDashboard
}

function fact(name: string, ecosystem: string, overrides: Partial<CapabilityFact> = {}): CapabilityFact {
  return { name, ecosystem, support: 'supported', mode: 'block', data_status: 'fresh', ...overrides } as CapabilityFact
}

function blocklist(entries: Array<{ ecosystem: string; activated: boolean; imported: boolean; state?: string }>): BlocklistStatusResponse {
  return {
    enabled: true,
    ecosystems: entries.map(entry => ({
      ecosystem: entry.ecosystem, state: entry.state ?? (entry.imported ? 'current' : 'waiting'),
      activated_at: entry.activated ? '2026-12-12T00:00:00Z' : null, imported_at: entry.imported ? '2026-12-12T01:00:00Z' : null,
    })),
  } as BlocklistStatusResponse
}

describe('security panel (R-MOD-37 to R-MOD-39, R-ENC-31)', () => {
  it('states zero as one sentence and tones the lead by the worst severity', () => {
    expect(securityLead(security())).toEqual({ tone: null, text: { key: 'overview.securityLeadNone' } })
    expect(securityLead(security({ total_vulnerabilities: 1_204, affected_packages: 1, by_severity: { critical: 1, high: 0, medium: 0, low: 0, unknown: 1_203 } }))).toEqual({
      tone: 'danger', text: { key: 'overview.securityLead', params: { vulnerabilities: '1,204', packages: '1' } },
    })
    expect(securityLead(undefined)).toBeNull()
  })

  it('draws non-zero segments in fixed order and lists unknown only above zero', () => {
    const bar = severityBar({ critical: 0, high: 2, medium: 6, low: 0, unknown: 0 })
    expect(bar.segments).toEqual([{ severity: 'high', count: 2, share: 0.25 }, { severity: 'medium', count: 6, share: 0.75 }])
    expect(bar.legend.map(entry => entry.severity)).toEqual(['critical', 'high', 'medium', 'low'])
    expect(severityBar({ critical: 0, high: 0, medium: 0, low: 0, unknown: 3 }).legend.map(entry => entry.severity)).toContain('unknown')
    expect(severityBar(undefined)).toEqual({ segments: [], legend: ['critical', 'high', 'medium', 'low'].map(severity => ({ severity, count: '0' })) })
  })

  it('states the last scan as an age with the absolute time as title', () => {
    expect(lastScan(security({ scan_in_progress: true, last_scan_at: '2026-12-13T09:00:00Z' }))).toEqual({ text: { key: 'overview.scanRunning' }, title: null })
    expect(lastScan(security())).toEqual({ text: { key: 'overview.neverScanned' }, title: null })
    expect(lastScan(security({ last_scan_at: '2026-12-13T09:00:00Z' }), NOW)?.text).toEqual({ key: 'now.hoursAgo', params: { count: 3 } })
    expect(lastScan(undefined)).toBeNull()
  })
})

describe('buildProtectionRows (R-MOD-40, R-ENC-32)', () => {
  const ecosystems = ['npm', 'pypi', 'go']

  it('starts a new instance neutral: lists waiting for first use, not a warning', () => {
    const facts = ecosystems.map(ecosystem => fact('malicious_blocklist', ecosystem, { data_status: 'never_synced' }))
    const [row] = buildProtectionRows(facts, blocklist(ecosystems.map(ecosystem => ({ ecosystem, activated: false, imported: false }))))
    expect(row).toMatchObject({
      key: 'malicious_blocklist', mark: 'waiting', issue: null,
      coverage: { key: 'overview.protectionBlocklistReady', params: { count: 0, value: '0' } },
    })
  })

  it('warns where an ecosystem served traffic and its first download failed', () => {
    const facts = [fact('malicious_blocklist', 'npm'), fact('malicious_blocklist', 'pypi', { data_status: 'never_synced' })]
    const rows = buildProtectionRows(facts, blocklist([
      { ecosystem: 'npm', activated: true, imported: true },
      { ecosystem: 'pypi', activated: true, imported: false, state: 'failing' },
      { ecosystem: 'go', activated: true, imported: false, state: 'not_served' },
    ]))
    expect(rows[0]).toMatchObject({
      mark: 'warning', issue: { capability: 'malicious_blocklist', issue: 'missing', ecosystems: ['pypi'], lastSuccessAt: null },
      coverage: { key: 'overview.protectionBlocklistReady', params: { count: 1, value: '1' } },
    })
    expect(protectionIssues(rows)).toHaveLength(1)
  })

  it('keeps a first download in progress or queued neutral, as the blocklist page does (下载中, 已排队)', () => {
    const facts = ['npm', 'pypi', 'go'].map(ecosystem => fact('malicious_blocklist', ecosystem, { data_status: 'never_synced' }))
    const rows = buildProtectionRows(facts, blocklist([
      { ecosystem: 'npm', activated: true, imported: false, state: 'importing' },
      { ecosystem: 'pypi', activated: true, imported: false, state: 'waiting' },
      { ecosystem: 'go', activated: false, imported: false },
    ]))
    expect(rows[0]).toMatchObject({ mark: 'waiting', issue: null })
    expect(protectionIssues(rows)).toEqual([])
    const partly = buildProtectionRows([fact('malicious_blocklist', 'npm'), facts[1]], blocklist([
      { ecosystem: 'npm', activated: true, imported: true },
      { ecosystem: 'pypi', activated: true, imported: false, state: 'importing' },
    ]))
    expect(partly[0]).toMatchObject({ mark: 'ok', issue: null })
  })

  it('states the blocklist mode in its coverage, so warn mode never reads as blocking', () => {
    const warn = [fact('malicious_blocklist', 'pypi', { mode: 'warn' }), fact('malicious_blocklist', 'npm', { mode: 'warn', data_status: 'never_synced' })]
    expect(buildProtectionRows(warn)[0].coverage).toEqual({
      key: 'overview.protectionBlocklistReady', params: { mode: { key: 'security.capabilityWarn' }, count: 1, value: '1' },
    })
    const block = buildProtectionRows([fact('malicious_blocklist', 'npm', { data_status: 'never_synced' })])[0]
    expect(block.coverage.params?.mode).toEqual({ key: 'security.capabilityBlock' })
  })

  it('marks an issue warn-only when every affected ecosystem warns (open point 19)', () => {
    const traffic = blocklist([{ ecosystem: 'npm', activated: true, imported: true }, { ecosystem: 'pypi', activated: true, imported: false, state: 'failing' }])
    const missing = (mode: string) => buildProtectionRows([
      fact('malicious_blocklist', 'npm', { mode }), fact('malicious_blocklist', 'pypi', { mode, data_status: 'never_synced' }),
    ], traffic)[0].issue
    expect(missing('warn')).toMatchObject({ issue: 'missing', ecosystems: ['pypi'], warnOnly: true })
    expect(missing('block')).toMatchObject({ issue: 'missing', ecosystems: ['pypi'], warnOnly: false })
    // The blocklist status names its own mode: warn there is warn-only even
    // when the facts hold no row for the missing ecosystem.
    const warnStatus = { ...traffic, mode: 'warn' } as BlocklistStatusResponse
    expect(buildProtectionRows([fact('malicious_blocklist', 'npm', { mode: 'block' })], warnStatus)[0].issue)
      .toMatchObject({ issue: 'missing', ecosystems: ['pypi'], warnOnly: true })
    expect(buildProtectionRows([fact('malicious_blocklist', 'npm', { mode: 'block' })], { ...traffic, mode: 'block' } as BlocklistStatusResponse)[0].issue)
      .toMatchObject({ issue: 'missing', warnOnly: false })
    const failed = (npm: string, pypi: string) => buildProtectionRows([
      fact('malicious_blocklist', 'npm', { mode: npm, data_status: 'error' }), fact('malicious_blocklist', 'pypi', { mode: pypi, data_status: 'error' }),
    ])[0].issue
    expect(failed('warn', 'warn')).toMatchObject({ issue: 'error', warnOnly: true })
    // One affected ecosystem still blocks, so the blocking text stays true for it.
    expect(failed('warn', 'block')).toMatchObject({ issue: 'error', warnOnly: false })
  })

  it('names failed ecosystems with the newest last success, and ignores data notes on manual rules', () => {
    const facts = [
      fact('malicious_blocklist', 'npm', { data_status: 'error', last_success_at: '2026-12-13T09:00:00Z' }),
      fact('malicious_blocklist', 'pypi', { data_status: 'error', last_success_at: '2026-12-13T10:00:00Z' }),
      fact('malicious_blocklist', 'go'),
      fact('manual_rules', 'npm', { data_status: 'error' }),
      fact('vulnerability_scanning', 'npm', { mode: 'alert_only' }),
      fact('vulnerability_scanning', 'pypi', { mode: 'alert_only', data_status: 'stale' }),
    ]
    const rows = buildProtectionRows(facts, undefined, { nowMs: NOW })
    expect(rows[0]).toMatchObject({
      mark: 'warning', issue: { issue: 'error', ecosystems: ['npm', 'pypi'], lastSuccessAt: '2026-12-13T10:00:00Z' },
      noteTitle: { key: 'overview.protectionLastSuccess', params: { time: { key: 'now.hoursAgo', params: { count: 2 } } } },
      coverage: { key: 'overview.protectionArmed', params: { mode: { key: 'security.capabilityBlock' }, count: 3 } },
    })
    expect(rows[1]).toMatchObject({ key: 'manual_rules', mark: 'ok', issue: null })
    expect(rows[2]).toMatchObject({
      key: 'vulnerability_scanning', mark: 'warning', issue: { issue: 'stale', ecosystems: ['pypi'] },
      coverage: { key: 'overview.protectionScanned', params: { count: 2, value: '2' } },
    })
    expect(rows[3]).toMatchObject({ key: 'minimum_release_age', mark: 'off', coverage: { key: 'security.capabilityOff' } })
    expect(protectionIssues(rows).map(issue => issue.capability)).toEqual(['malicious_blocklist', 'vulnerability_scanning'])
    expect(buildProtectionRows(undefined)).toEqual([])
  })
})

describe('storage and disk (R-MOD-34, R-MOD-35, R-IA-12)', () => {
  it('shows inventory counts or a muted placeholder while unknown', () => {
    const cache = { logical_bytes: 1, entries: 12_345, packages: 678 } as RuntimeResponse['cache']
    expect(storageInventory(cache)).toEqual({ packages: '678', objects: '12,345', known: true })
    expect(storageInventory({ ...cache, packages: null })).toEqual({ packages: PLACEHOLDER, objects: '12,345', known: false })
    expect(storageInventory({ ...cache, packages: null, entries: null })).toEqual({ packages: PLACEHOLDER, objects: PLACEHOLDER, known: false })
    expect(storageInventory(undefined).known).toBe(false)
  })

  it('reconciles the memoized inventory to the composition only when they disagree on emptiness', () => {
    const sample = (cache: Partial<RuntimeResponse['cache']>) => ({
      cache: { logical_bytes: 386 * GB, entries: 184_203, packages: 21_877, ...cache } as RuntimeResponse['cache'],
    })
    const rows = [{ size: 3 * GB, file_count: 900 }, { size: 1 * GB, file_count: 87 }]
    const busy = sample({})
    // Agreeing reads stand as sampled, even when their totals differ.
    expect(reconcileCacheInventory(busy, rows)).toBe(busy)
    const empty = sample({ logical_bytes: 0, entries: 0, packages: 0 })
    expect(reconcileCacheInventory(empty, [])).toBe(empty)
    // Unknown on either side: nothing to reconcile.
    expect(reconcileCacheInventory(busy, undefined)).toBe(busy)
    const unsampled = sample({ entries: null, packages: null, logical_bytes: 0 })
    expect(reconcileCacheInventory(unsampled, rows)).toBe(unsampled)
    expect(reconcileCacheInventory(undefined, rows)).toBeUndefined()
    // Just emptied: the composition has no rows, so nothing is cached.
    expect(reconcileCacheInventory(busy, [])?.cache).toMatchObject({ logical_bytes: 0, entries: 0, packages: 0 })
    // Just filled from empty: the composition's totals, and packages unknown until the sample catches up.
    expect(reconcileCacheInventory(empty, rows)?.cache).toMatchObject({ logical_bytes: 4 * GB, entries: 987, packages: null })
  })

  it('states used over total, free muted, and the tone of the B2 item', () => {
    const trouble = buildDiskLine({ supported: true, total_bytes: 954 * GB, free_bytes: 71.4 * GB } as RuntimeResponse['disk'])
    expect(trouble).toMatchObject({
      used: { key: 'overview.diskUsed', params: { used: nb('883 GB'), total: nb('954 GB') } },
      free: { key: 'overview.diskFreeShort', params: { free: nb('71.4 GB') } },
      tone: 'warning', percent: '93', meterText: { key: 'overview.problemDisk', params: { percent: '93' } },
    })
    expect(diskAttention(trouble)).toMatchObject({ tone: 'warning', percent: '93', totalBytes: 954 * GB })
    const busy = buildDiskLine({ supported: true, total_bytes: 954 * GB, free_bytes: 655 * GB } as RuntimeResponse['disk'])
    expect([busy?.tone, busy?.percent]).toEqual([null, '31'])
    expect(diskAttention(busy)).toBeNull()
    expect(buildDiskLine({ supported: false } as RuntimeResponse['disk'])).toBeNull()
    const full = buildDiskLine({ supported: true, total_bytes: 100, free_bytes: 5 } as RuntimeResponse['disk'])
    expect([full?.tone, full?.meterText.params?.percent]).toEqual(['danger', '95'])
  })

  it('states the disk percent as R-ENC-5 does, never a false zero, never past a threshold its tone has not reached', () => {
    const used = (ratio: number) => buildDiskLine({ supported: true, total_bytes: 10_000, free_bytes: 10_000 - ratio * 10_000 } as RuntimeResponse['disk'])
    // 3.8 GB of 954 GB is 0.4%: not an empty disk.
    expect(buildDiskLine({ supported: true, total_bytes: 954 * GB, free_bytes: 950.2 * GB } as RuntimeResponse['disk'])?.meterText).toEqual({
      key: 'overview.problemDisk', params: { percent: '<1' },
    })
    expect(used(0)?.percent).toBe('0')
    expect(used(0.319)?.percent).toBe('32')
    // 89.6% would round to 90 beside a neutral meter, 94.6% to 95 beside a warning one.
    expect([used(0.896)?.tone, used(0.896)?.percent]).toEqual([null, '89'])
    expect([used(0.9)?.tone, used(0.9)?.percent]).toEqual(['warning', '90'])
    expect([used(0.946)?.tone, used(0.946)?.percent]).toEqual(['warning', '94'])
    expect([used(0.996)?.tone, used(0.996)?.percent]).toEqual(['danger', '>99'])
    expect(used(1)?.percent).toBe('100')
  })
})

describe('buildRuntimeFigures (R-MOD-41 to R-MOD-43, OWNER Q9, Q19)', () => {
  const process = (overrides: Partial<RuntimeResponse['process']> = {}): RuntimeResponse['process'] => ({
    cpu: { supported: true }, cpu_percent: 6.1, cpu_cores: 12, memory: { supported: true }, rss_bytes: 35.3 * 1024 ** 2,
    rss_basis: 'process', ...overrides,
  })
  const runtime = (overrides: Partial<RuntimeResponse['process']> = {}) => ({
    process: process(overrides), go_runtime: { heap_alloc_bytes: 12 * 1024 ** 2, sys_bytes: 40 * 1024 ** 2 }, host: { hostname: 'cache-01' },
  })
  const now = { uptime_seconds: 3 * 3600 + 12 * 60, now_unix: NOW / 1000, version: '0.16.0' }

  it('states CPU on a single-core basis with its basis and cores visible', () => {
    expect(buildRuntimeFigures(runtime(), now).cpu).toEqual({
      kind: 'value', value: '6.1%', basis: { key: 'overview.cpuBasis' }, cores: { key: 'overview.cpuCores', params: { count: 12, value: '12' } },
    })
    expect(buildRuntimeFigures(runtime({ cpu_percent: 240.5 }), now).cpu).toMatchObject({ value: '240.5%' })
    expect(buildRuntimeFigures(runtime({ cpu: { supported: false }, cpu_percent: undefined }), now).cpu).toEqual({ kind: 'unsupported', text: { key: 'overview.notSupported' } })
    expect(buildRuntimeFigures(undefined, now).cpu).toBeNull()
  })

  it('states memory with its basis, its limit and a warning at 90% of the limit', () => {
    expect(buildRuntimeFigures(runtime(), now).memory).toEqual({ value: nb('35.3 MB'), badge: null, tone: null })
    expect(buildRuntimeFigures(runtime({ rss_basis: 'peak' }), now).memory?.badge).toEqual({ key: 'overview.memoryPeakBadge' })
    expect(buildRuntimeFigures(runtime({ memory_limit_bytes: 512 * 1024 ** 2 }), now).memory).toEqual({
      value: { key: 'overview.memoryWithLimit', params: { used: nb('35.3 MB'), limit: nb('512 MB') } }, badge: null, tone: null,
    })
    expect(buildRuntimeFigures(runtime({ rss_bytes: 461 * 1024 ** 2, memory_limit_bytes: 512 * 1024 ** 2 }), now).memory?.tone).toBe('warning')
    expect(buildRuntimeFigures(runtime({ memory: { supported: false }, rss_bytes: undefined }), now).memory).toEqual({
      value: nb('40.0 MB'), badge: { key: 'overview.memoryRuntimeBadge' }, tone: null,
    })
  })

  it('keeps uptime visible with the process start as its title, plus heap, host and version', () => {
    const figures = buildRuntimeFigures(runtime(), now, { nowMs: NOW })
    expect(figures.uptime?.text).toEqual({ key: 'now.uptimeHM', params: { hours: 3, minutes: 12 } })
    expect(figures.uptime?.title.key).toBe('overview.startedAt')
    expect(figures.uptime?.title.params?.time).toMatch(/^\d{1,2}\/\d{1,2} \d{2}:\d{2}$/)
    expect([figures.heap, figures.host, figures.version]).toEqual([nb('12.0 MB'), 'cache-01', '0.16.0'])
    expect(buildRuntimeFigures(undefined, undefined)).toEqual({ cpu: null, memory: null, heap: null, uptime: null, host: null, version: null })
  })
})

describe('protectionNoteKey', () => {
  it('names one note key per protection issue, and a missing list alerts in warn mode instead of blocking', () => {
    expect(protectionNoteKey({ issue: 'error', warnOnly: false })).toBe('overview.protectionUpdateFailed')
    expect(protectionNoteKey({ issue: 'stale', warnOnly: true })).toBe('security.capabilityStale')
    expect(protectionNoteKey({ issue: 'missing', warnOnly: false })).toBe('overview.protectionBlocklistMissing')
    expect(protectionNoteKey({ issue: 'missing', warnOnly: true })).toBe('overview.protectionBlocklistMissingWarn')
  })
})
