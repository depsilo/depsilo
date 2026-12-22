import { describe, expect, it } from 'vitest'

import type {
  AdminUpstream,
  CapabilityFact,
  DashboardTrendPoint,
  DashboardUpstream,
  PublicClientNetwork,
  PublicClientOther,
  PublicClients,
} from '../src/lib/adminApi.types'
import { buildUpstreamHealth, deriveServiceStatus } from '../src/lib/dashboardOverview'
import {
  activitySpan,
  buildAttentionItems,
  buildOverviewAttention,
  findActivityBursts,
  groupUpstreamFleet,
  httpsAttention,
  isActivityTick,
  isUtcDaySeries,
  knownTrendStep,
  niceAxisMax,
  publicClientsNeedAttention,
  rebucketActivity,
  summarizeProtections,
} from '../src/lib/overviewCockpit'

function point(bucket: number, overrides: Partial<DashboardTrendPoint> = {}): DashboardTrendPoint {
  return {
    bucket,
    requests: 0,
    hits: 0,
    misses: 0,
    hit_rate: 0,
    bytes_served: 0,
    bytes_hit: 0,
    bytes_miss: 0,
    upstream_requests: 0,
    upstream_bytes: 0,
    sum_latency_ms: 0,
    avg_latency_ms: 0,
    errors: 0,
    ...overrides,
  }
}

/** A series of `count` buckets `step` seconds apart, starting at a UTC midnight. */
function series(count: number, step: number, active: Record<number, Partial<DashboardTrendPoint>> = {}): DashboardTrendPoint[] {
  const start = Date.UTC(2026, 10, 5) / 1000
  return Array.from({ length: count }, (_, index) => point(start + index * step, active[index]))
}

function upstream(id: number, adapter: string, overrides: Partial<DashboardUpstream> = {}): DashboardUpstream {
  return { id, name: `u${id}`, adapter, healthy: true, avg_latency_ms: 100, success_rate: 1, ...overrides }
}

function listed(id: number, adapter: string, priority: number, overrides: Partial<AdminUpstream> = {}): AdminUpstream {
  return { id, adapter_type: adapter, priority, name: `u${id}`, healthy: true, ...overrides } as AdminUpstream
}

function status(upstreams: DashboardUpstream[], extra: Partial<Parameters<typeof deriveServiceStatus>[0]> = {}) {
  return deriveServiceStatus({
    nowAvailable: true,
    nowStatus: 'healthy',
    readiness: { status: 'ready', version: 'test', checks: { database: 'ready', storage: 'ready' } },
    upstreams,
    upstreamsAvailable: true,
    policyNeedsAttention: false,
    policyAvailable: true,
    ...extra,
  })
}

describe('activitySpan', () => {
  it('keeps the server bucket when the series already fits', () => {
    expect(activitySpan(series(60, 60), 72)).toBe(60)
  })

  it('widens to a clock span that divides a day and is a multiple of the step', () => {
    // 7d at 30 min: 336 buckets into at most 72 bars needs 2.5 h; the next clock span is 3 h.
    expect(activitySpan(series(336, 1800), 72)).toBe(3 * 3600)
    // 30d at 2 h: 360 buckets into at most 72 bars needs 10 h; the next clock span is 12 h.
    expect(activitySpan(series(360, 7200), 72)).toBe(12 * 3600)
  })

  it('never returns a span that splits a server bucket', () => {
    // 1h at 10 s: 360 buckets / 72 = 50 s, so the first clock span that holds whole 10 s buckets is 60 s.
    const span = activitySpan(series(360, 10), 72)
    expect(span).toBe(60)
    expect(span % 10).toBe(0)
  })
})

describe('rebucketActivity', () => {
  it('sums every field exactly into clock-aligned buckets', () => {
    const points = series(6, 1800, {
      0: { requests: 3, hits: 2, misses: 1, bytes_hit: 20, bytes_miss: 10, upstream_bytes: 9, errors: 1 },
      1: { requests: 5, hits: 5, bytes_hit: 50 },
      5: { requests: 1, misses: 1, bytes_miss: 7, upstream_bytes: 7 },
    })
    const buckets = rebucketActivity(points, 3600, 0)
    expect(buckets).toHaveLength(3)
    expect(buckets[0]).toMatchObject({ requests: 8, hits: 7, misses: 1, bytesHit: 70, bytesMiss: 10, bytesUpstream: 9, errors: 1 })
    expect(buckets[2]).toMatchObject({ requests: 1, misses: 1, bytesMiss: 7, bytesUpstream: 7 })
    expect(buckets.reduce((sum, bucket) => sum + bucket.requests, 0)).toBe(9)
    expect(buckets[0].end - buckets[0].start).toBe(3600)
  })

  it('never splits a server bucket when the offset is not a multiple of the step', () => {
    // +5:30 against 2-hour buckets: the grid shifts to the nearest whole step.
    const offset = -(5 * 3600 + 1800)
    const points = series(24, 7200, Object.fromEntries(Array.from({ length: 24 }, (_, i) => [i, { requests: 1 }])))
    const bars = rebucketActivity(points, 12 * 3600, offset)
    for (const bar of bars) {
      expect(Math.abs((bar.start - points[0].bucket) % 7200)).toBe(0)
      expect(bar.requests).toBe(points.filter(p => p.bucket >= bar.start && p.bucket < bar.end).length)
    }
    expect(bars.reduce((sum, bar) => sum + bar.requests, 0)).toBe(24)
  })

  it('takes the offset per bucket, so bars follow the local clock across a daylight-saving change', () => {
    const change = Date.UTC(2026, 10, 5, 12) / 1000
    const offsetAt = (at: number) => (at < change ? 4 : 5) * 3600 // e.g. EDT → EST
    const points = series(48, 3600)
    const bars = rebucketActivity(points, 86400, offsetAt)
    for (const bar of bars) {
      expect(Math.abs((bar.start - offsetAt(bar.start)) % 86400)).toBe(0)
    }
  })

  it('marks where data begins in a leading bar the window cuts short', () => {
    const points = series(6, 1800).map(point => ({ ...point, bucket: point.bucket + 1800 }))
    const bars = rebucketActivity(points, 7200, 0)
    expect(bars[0].start).toBe(points[0].bucket - 1800)
    expect(bars[0].dataStart).toBe(points[0].bucket)
    expect(bars[1].dataStart).toBe(bars[1].start)
  })

  it('aligns days to the viewer offset, not UTC', () => {
    // UTC+8: local midnight is 16:00 UTC the day before.
    const offset = -8 * 3600
    const points = series(48, 3600, { 15: { requests: 1 }, 16: { requests: 2 } })
    const buckets = rebucketActivity(points, 86400, offset)
    const withRequests = buckets.filter(bucket => bucket.requests > 0)
    expect(withRequests.map(bucket => bucket.requests)).toEqual([1, 2])
    expect((withRequests[1].start - offset) % 86400).toBe(0)
  })
})

describe('isActivityTick', () => {
  it('ticks the first bar of each local day even when no bar starts at midnight', () => {
    const bars = rebucketActivity(series(14 * 24, 3600), 3 * 3600, -(5 * 3600 + 1800))
    const ticks = bars.filter((bar, index) => isActivityTick(bar, '7d', bars[index - 1]))
    const days = new Set(bars.map(bar => new Date(bar.start * 1000).toDateString()))
    expect(ticks.length).toBe(days.size - 1)
  })
})

describe('all-time day-grained series', () => {
  it('groups UTC days without shifting them by the viewer offset', () => {
    const points = series(14, 86400, { 0: { requests: 2 }, 13: { requests: 3 } })
    expect(isUtcDaySeries(points)).toBe(true)
    expect(isUtcDaySeries(series(4, 7200))).toBe(false)
    // +13 hours would shift a whole day if rounded like an intra-day grid.
    const bars = rebucketActivity(points, 7 * 86400, -13 * 3600)
    for (const bar of bars) expect(bar.start % 86400).toBe(0)
    expect(bars.reduce((sum, bar) => sum + bar.requests, 0)).toBe(5)
  })

  it('treats a single all-time point as one UTC day, not a one-minute bar', () => {
    const points = series(1, 86400, { 0: { requests: 7 } })
    const step = knownTrendStep('all')
    expect(isUtcDaySeries(points, step)).toBe(true)
    expect(activitySpan(points, 72, step)).toBe(86400)
    const [bar] = rebucketActivity(points, 86400, -8 * 3600, step)
    expect(bar.start % 86400).toBe(0)
    expect(bar.end - bar.start).toBe(86400)
    expect(knownTrendStep('7d')).toBeUndefined()
  })

  it('opens a tick at each UTC month', () => {
    const points = series(90, 86400)
    const bars = rebucketActivity(points, 86400)
    const ticks = bars.filter((bar, index) => isActivityTick(bar, 'all', bars[index - 1]))
    const months = new Set(bars.map(bar => new Date(bar.start * 1000).getUTCMonth()))
    expect(ticks).toHaveLength(months.size - 1)
  })
})

describe('findActivityBursts', () => {
  it('returns runs newest first and tolerates one quiet bucket inside a run', () => {
    const points = series(12, 300, {
      1: { requests: 2, hits: 1, misses: 1 },
      2: { requests: 3, hits: 3 },
      // index 3 is a single quiet bucket: still the same burst
      4: { requests: 1, misses: 1 },
      // indexes 5 and 6 are quiet: the burst ends
      7: { requests: 4, hits: 4, errors: 1 },
    })
    const bursts = findActivityBursts(points, 10)
    expect(bursts).toHaveLength(2)
    expect(bursts[0]).toMatchObject({ requests: 4, hits: 4, errors: 1 })
    expect(bursts[1]).toMatchObject({ requests: 6, hits: 4, misses: 2 })
    expect(bursts[1].end - bursts[1].start).toBe(4 * 300)
  })

  it('honours the limit and handles an idle series', () => {
    const points = series(20, 60, { 1: { requests: 1 }, 5: { requests: 1 }, 9: { requests: 1 } })
    expect(findActivityBursts(points, 2)).toHaveLength(2)
    expect(findActivityBursts(series(20, 60), 4)).toEqual([])
  })
})

describe('niceAxisMax', () => {
  it('rounds up to a readable maximum', () => {
    expect(niceAxisMax(0)).toBe(1)
    expect(niceAxisMax(7)).toBe(8)
    expect(niceAxisMax(2002)).toBe(3000)
    expect(niceAxisMax(4743)).toBe(5000)
    expect(niceAxisMax(10000)).toBe(10000)
  })
})

describe('buildAttentionItems', () => {
  it('says whether a down upstream leaves its ecosystem without a fallback', () => {
    const health = [
      upstream(1, 'rubygems', { name: 'ruby-china', healthy: false }),
      upstream(2, 'rubygems', { name: 'tuna' }),
      upstream(3, 'npm', { name: 'only', healthy: false }),
    ]
    const items = buildAttentionItems({
      status: status(health),
      upstreams: [listed(1, 'rubygems', 1, { last_failure: { code: 'tls' } }), listed(2, 'rubygems', 2), listed(3, 'npm', 1)],
    })
    expect(items.map(item => item.kind === 'upstream' ? [item.upstream.name, item.tone, item.usableSiblings] : item.key)).toEqual([
      ['only', 'danger', 0],
      ['ruby-china', 'warning', 1],
    ])
    const ruby = items.find(item => item.kind === 'upstream' && item.upstream.name === 'ruby-china')
    expect(ruby?.kind === 'upstream' && ruby.failure).toEqual({ code: 'tls' })
  })

  it('treats a slow upstream as a warning and never attaches a failure to it', () => {
    const items = buildAttentionItems({ status: status([upstream(1, 'go', { avg_latency_ms: 1500 })]) })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'upstream', tone: 'warning', down: false, failure: null })
  })

  it('lists open security suggestions last, as information, without changing health', () => {
    const health = status([upstream(1, 'pypi')])
    const items = buildAttentionItems({
      status: health,
      suggestionsTotal: 12,
      security: { total_vulnerabilities: 30, affected_packages: 4, by_severity: { critical: 2 }, last_scan_at: null, scan_in_progress: false },
    })
    expect(health.health).toBe('healthy')
    expect(items).toEqual([{ kind: 'security', key: 'security', tone: 'info', suggestions: 12, affectedPackages: 4, critical: 2 }])
  })

  it('puts readiness failures first and drops the generic degraded signal when upstreams explain it', () => {
    const health = status([upstream(1, 'apt', { healthy: false }), upstream(2, 'apt')], {
      nowStatus: 'degraded',
      readiness: { status: 'not_ready', version: 'test', checks: { database: 'unavailable', storage: 'ready' } },
      cacheUsagePercent: 97,
      cacheLRUThresholdPercent: 90,
    })
    const items = buildAttentionItems({ status: health, suggestionsTotal: 0 })
    expect(items.map(item => item.key)).toEqual(['database', 'cache', 'upstream:1'])
    expect(items[0].tone).toBe('danger')
    expect(items.find(item => item.key === 'cache')).toMatchObject({ kind: 'problem', percent: 97 })
  })

  it('keeps the degraded signal when no upstream accounts for it', () => {
    const items = buildAttentionItems({ status: status([upstream(1, 'apt')], { nowStatus: 'degraded' }) })
    expect(items.map(item => item.key)).toEqual(['degraded'])
  })

  describe('clients from public networks', () => {
    const network: PublicClientNetwork = {
      network: '203.0.113.0/24',
      first_seen_at: '2026-12-11T08:00:01Z',
      last_seen_at: '2026-12-11T08:15:30Z',
      requests: 12,
      routes: ['package', 'portal'],
    }
    const other: PublicClientOther = { first_seen_at: '2026-12-11T09:00:00Z', last_seen_at: '2026-12-11T09:01:00Z', requests: 3, routes: ['api'] }
    const seen: PublicClients = { networks: [network], other: null, acknowledgement: null }

    it('lists them as a warning after availability problems and before security suggestions, without changing health', () => {
      const health = status([upstream(1, 'apt', { healthy: false }), upstream(2, 'go', { avg_latency_ms: 1500 })])
      const items = buildAttentionItems({ status: health, suggestionsTotal: 2, publicClients: seen })
      expect(items.map(item => [item.key, item.tone])).toEqual([
        ['upstream:1', 'danger'], ['upstream:2', 'warning'], ['public-clients', 'warning'], ['security', 'info'],
      ])
      expect(items.find(item => item.kind === 'public-clients')).toEqual({
        kind: 'public-clients', key: 'public-clients', tone: 'warning', networks: [network], other: null,
      })
      expect(status([upstream(1, 'apt')]).health).toBe('healthy')
      expect(buildAttentionItems({ status: status([upstream(1, 'apt')]), publicClients: seen }).map(item => item.key)).toEqual(['public-clients'])
    })

    it('counts requests beyond the listed networks', () => {
      const overflowOnly: PublicClients = { networks: [], other, acknowledgement: null }
      expect(publicClientsNeedAttention(overflowOnly)).toBe(true)
      expect(buildAttentionItems({ status: status([]), publicClients: overflowOnly })).toMatchObject([{ kind: 'public-clients', networks: [], other }])
    })

    it('leaves them out once acknowledged, when none were seen, and for a server that does not report them', () => {
      const acknowledged: PublicClients = { ...seen, acknowledgement: { by: 'ops', at: '2026-12-11T08:20:00Z' } }
      for (const publicClients of [acknowledged, { networks: [], other: null, acknowledgement: null }, undefined]) {
        expect(publicClientsNeedAttention(publicClients)).toBe(false)
        expect(buildAttentionItems({ status: status([]), publicClients })).toEqual([])
      }
    })
  })
})

describe('summarizeProtections', () => {
  const fact = (name: string, ecosystem: string, overrides: Partial<CapabilityFact> = {}): CapabilityFact => ({
    name, ecosystem, support: 'supported', mode: 'block', data_status: 'fresh', ...overrides,
  })

  it('counts armed ecosystems, shares or mixes the mode, and surfaces data problems', () => {
    const rows = summarizeProtections([
      fact('malicious_blocklist', 'npm'),
      fact('malicious_blocklist', 'pypi'),
      fact('malicious_blocklist', 'apt', { support: 'unsupported', mode: 'off' }),
      fact('vulnerability_scanning', 'npm', { mode: 'alert_only', data_status: 'never_synced' }),
      fact('vulnerability_scanning', 'pypi', { mode: 'alert_only', data_status: 'stale' }),
      fact('manual_rules', 'npm', { mode: 'block' }),
      fact('manual_rules', 'pypi', { mode: 'warn', data_status: 'error' }),
      fact('minimum_release_age', 'npm', { mode: 'off' }),
      fact('policy_snapshot', ''),
    ])
    const byKey = Object.fromEntries(rows.map(row => [row.key, row]))
    expect(rows.map(row => row.key)).toEqual(['malicious_blocklist', 'manual_rules', 'vulnerability_scanning', 'minimum_release_age', 'tamper_alerts'])
    expect(byKey.malicious_blocklist).toMatchObject({ armed: 2, mode: 'block', dataIssue: null, neverSynced: 0 })
    expect(byKey.manual_rules).toMatchObject({ armed: 2, mode: 'mixed', dataIssue: 'error' })
    expect(byKey.vulnerability_scanning).toMatchObject({ armed: 2, mode: 'alert_only', dataIssue: 'stale', neverSynced: 1 })
    expect(byKey.minimum_release_age).toMatchObject({ armed: 0, mode: null })
    expect(byKey.tamper_alerts).toMatchObject({ armed: 0, mode: null })
  })

  it('returns nothing before capabilities load', () => {
    expect(summarizeProtections(undefined)).toEqual([])
  })
})

describe('groupUpstreamFleet', () => {
  it('groups by ecosystem in product order and orders each group by selection priority', () => {
    const health = buildUpstreamHealth([
      upstream(5, 'npm', { name: 'official', avg_latency_ms: 210 }),
      upstream(4, 'npm', { name: 'mirror', healthy: false, avg_latency_ms: 2000 }),
      upstream(1, 'pypi', { name: 'tuna', avg_latency_ms: 300 }),
      upstream(9, 'custom', { name: 'x' }),
    ])
    const fleet = groupUpstreamFleet(health, ['pypi', 'npm'], [listed(4, 'npm', 1), listed(5, 'npm', 2)])
    expect(fleet.map(group => group.ecosystem)).toEqual(['pypi', 'npm', 'custom'])
    const npm = fleet[1]
    expect(npm.upstreams.map(item => [item.name, item.state])).toEqual([['mirror', 'unavailable'], ['official', 'healthy']])
    // The preferred mirror is down, so the latency shown is the first usable one's.
    expect(npm.primaryLatencyMs).toBe(210)
  })

  it('names no preferred upstream before the selection order is known', () => {
    const health = buildUpstreamHealth([upstream(2, 'npm', { avg_latency_ms: 80 }), upstream(1, 'npm', { avg_latency_ms: 300 })])
    expect(groupUpstreamFleet(health, ['npm'])[0].primaryLatencyMs).toBeNull()
    expect(groupUpstreamFleet(health, ['npm'], [listed(2, 'npm', 1), listed(1, 'npm', 2)])[0].primaryLatencyMs).toBe(80)
  })

  it('reports no latency when an ecosystem has no usable upstream', () => {
    const health = buildUpstreamHealth([upstream(1, 'go', { healthy: false })])
    expect(groupUpstreamFleet(health, ['go'], [listed(1, 'go', 1)])[0].primaryLatencyMs).toBeNull()
  })
})

describe('usable siblings (R-ENC-29)', () => {
  it('never counts an unreachable standby as a fallback, but counts a reachable one', () => {
    const unreachable = buildAttentionItems({
      status: status([upstream(1, 'pypi', { name: 'tuna', healthy: false }), upstream(2, 'pypi', { name: 'official', in_use: false, healthy: false })]),
    })
    expect(unreachable.map(item => item.kind === 'upstream' ? [item.upstream.name, item.tone, item.usableSiblings] : item.key)).toEqual([
      ['tuna', 'danger', 0],
    ])
    const reachable = buildAttentionItems({
      status: status([upstream(1, 'pypi', { name: 'tuna', healthy: false }), upstream(2, 'pypi', { name: 'official', in_use: false })]),
    })
    expect(reachable[0]).toMatchObject({ kind: 'upstream', tone: 'warning', usableSiblings: 1 })
  })
})

describe('buildOverviewAttention (R-STATE-4, R-IA-12, R-ENC-32)', () => {
  const publicClients = { networks: [{ network: '203.0.113.0/24', requests: 3 }], other: null, acknowledgement: null } as unknown as PublicClients

  it('orders by tone, then problems, disk, upstreams, public clients, protection and security', () => {
    const items = buildOverviewAttention({
      status: status([upstream(1, 'nuget', { name: 'nuget-only', healthy: false }), upstream(2, 'pypi', { name: 'tuna', avg_latency_ms: 1840 })], {
        policyNeedsAttention: true, cacheUsagePercent: 96, cacheLRUThresholdPercent: 90,
      }),
      suggestionsTotal: 3,
      publicClients,
      disk: { tone: 'warning', usedRatio: 0.925, percent: '93', freeBytes: 71, totalBytes: 954 },
      https: { active: true, names: ['depsilo.example'], not_after: '2026-12-30T00:00:00Z', problem: 'expiring', detail: '' },
      protection: [{ capability: 'malicious_blocklist', issue: 'error', ecosystems: ['npm', 'pypi'], lastSuccessAt: null, warnOnly: false }],
    })
    expect(items.map(item => [item.kind, item.tone])).toEqual([
      ['upstream', 'danger'],
      ['problem', 'warning'],
      ['problem', 'warning'],
      ['disk', 'warning'],
      ['https', 'warning'],
      ['upstream', 'warning'],
      ['public-clients', 'warning'],
      ['protection', 'warning'],
      ['security', 'info'],
    ])
    expect(items.find(item => item.kind === 'protection')?.key).toBe('protection:malicious_blocklist:error')
  })

  it('raises HTTPS only with a problem, and as danger only when clients are refused', () => {
    const https = { active: true, names: ['depsilo.example'], not_after: '2026-12-30T00:00:00Z', problem: null, detail: '' }
    expect(httpsAttention(undefined)).toBeNull()
    expect(httpsAttention(https)).toBeNull()
    expect(httpsAttention({ ...https, problem: 'expired' })?.tone).toBe('danger')
    expect(httpsAttention({ ...https, problem: 'unusable' })?.tone).toBe('warning')
  })

  it('raises a danger disk item ahead of warnings and adds nothing without inputs', () => {
    const items = buildOverviewAttention({ status: status([upstream(1, 'go', { avg_latency_ms: 1500 })]), disk: { tone: 'danger', usedRatio: 0.96, percent: '96', freeBytes: 4, totalBytes: 100 } })
    expect(items.map(item => item.kind)).toEqual(['disk', 'upstream'])
    // The B2 disk title reads the disk line's percent, so the two never differ.
    expect(items[0]).toMatchObject({ kind: 'disk', percent: '96' })
    const plain = { status: status([upstream(1, 'go', { avg_latency_ms: 1500 })]) }
    expect(buildOverviewAttention(plain)).toEqual(buildAttentionItems(plain))
  })
})

describe('groupUpstreamFleet member facts (R-MOD-22, R-MOD-25)', () => {
  it('carries health, success rate and observations, and names the usable member', () => {
    const health = buildUpstreamHealth([
      upstream(1, 'npm', { name: 'mirror', healthy: false }),
      upstream(2, 'npm', { name: 'official', in_use: false, healthy: false, success_rate: 0.5 }),
      upstream(3, 'npm', { name: 'backup', in_use: false, avg_latency_ms: 240, success_rate: 0.987 }),
    ])
    const [npm] = groupUpstreamFleet(health, ['npm'], [listed(1, 'npm', 1), listed(2, 'npm', 2), listed(3, 'npm', 3, { has_observations: true })])
    expect(npm.upstreams.map(item => [item.name, item.healthy, item.successRate, item.hasObservations])).toEqual([
      ['mirror', false, 1, false], ['official', false, 0.5, false], ['backup', true, 0.987, true],
    ])
    // The unreachable standby comes first in order but cannot answer for the group.
    expect([npm.primaryName, npm.primaryLatencyMs]).toEqual(['backup', 240])
    expect(groupUpstreamFleet(health, ['npm'])[0].primaryName).toBeNull()
  })
})
