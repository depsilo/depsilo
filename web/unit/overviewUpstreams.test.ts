import { describe, expect, it } from 'vitest'

import type { AdminUpstream, DashboardBreakdownUpstream, DashboardUpstream } from '../src/lib/adminApi.types'
import { buildUpstreamHealth } from '../src/lib/dashboardOverview'
import { NBSP, PLACEHOLDER } from '../src/lib/numberFormat'
import { groupUpstreamFleet } from '../src/lib/overviewCockpit'
import { buildFetchesByUpstream, buildFleetRows, fleetColumns, fleetCounts, fleetLegend } from '../src/lib/overviewUpstreams'

const nb = (text: string) => text.replaceAll(' ', NBSP)

function upstream(id: number, adapter: string, overrides: Partial<DashboardUpstream> = {}): DashboardUpstream {
  return { id, name: `u${id}`, adapter, healthy: true, avg_latency_ms: 100, success_rate: 1, in_use: true, ...overrides }
}

function listed(id: number, adapter: string, priority: number, overrides: Partial<AdminUpstream> = {}): AdminUpstream {
  return { id, adapter_type: adapter, priority, name: `u${id}`, healthy: true, has_observations: true, ...overrides } as AdminUpstream
}

function fetches(upstreamName: string, bytes: number, requests: number, overrides: Partial<DashboardBreakdownUpstream> = {}): DashboardBreakdownUpstream {
  return {
    ecosystem: 'pypi', upstream: upstreamName, upstream_requests: requests, upstream_bytes: bytes, miss_requests: requests,
    miss_bytes: bytes, avg_miss_latency_ms: 115, ...overrides,
  }
}

describe('fleetCounts (R-MOD-26)', () => {
  it('counts usable in-use members, down ones only when any, and standbys', () => {
    const health = buildUpstreamHealth([
      upstream(1, 'pypi'), upstream(2, 'pypi', { avg_latency_ms: 1840 }), upstream(3, 'npm', { healthy: false }),
      upstream(4, 'npm', { in_use: false }), upstream(5, 'npm', { in_use: false, healthy: false }),
    ])
    expect(fleetCounts(health)).toEqual({
      inUse: 2, down: 1, standby: 2,
      label: { key: 'overview.usableCountDown', params: { inUse: 2, down: 1, standby: 2 } },
    })
    expect(fleetCounts(buildUpstreamHealth([upstream(1, 'go')])).label).toEqual({ key: 'overview.usableCount', params: { inUse: 1, standby: 0 } })
    expect(fleetCounts([])).toEqual({ inUse: 0, down: 0, standby: 0, label: null })
  })
})

describe('buildFleetRows (R-MOD-22 to R-MOD-25)', () => {
  it('names the in-use member, marks all five states and emphasises a slow probe', () => {
    const health = buildUpstreamHealth([
      upstream(1, 'pypi', { name: 'tuna', avg_latency_ms: 1840, success_rate: 0.9876 }),
      upstream(2, 'pypi', { name: 'official', in_use: false, healthy: false, avg_latency_ms: 0 }),
      upstream(3, 'pypi', { name: 'aliyun', in_use: false, avg_latency_ms: 90 }),
      upstream(4, 'pypi', { name: 'ustc', healthy: false }),
    ])
    const list = [listed(1, 'pypi', 1), listed(2, 'pypi', 2, { has_observations: false }), listed(3, 'pypi', 3), listed(4, 'pypi', 4)]
    const [row] = buildFleetRows(groupUpstreamFleet(health, ['pypi'], list))
    expect(row.primaryName).toBe('tuna')
    expect(row.marks.map(mark => mark.state)).toEqual(['slow', 'standby-unreachable', 'standby', 'unavailable'])
    expect(row).toMatchObject({ probe: '1,840', probeSlow: true, counts: { healthy: 0, slow: 1, unavailable: 1, standby: 2 } })
    expect(row.marks[0].line).toEqual(['tuna', { key: 'overview.upstreamState.slow' }, nb('1,840 ms'), '98.8%'])
    // No probe yet and no observations: neither segment is claimed.
    expect(row.marks[1].line).toEqual(['official', { key: 'overview.upstreamState.standbyDown' }])
  })

  it('falls back to a reachable standby and shows a muted placeholder without a usable member', () => {
    const standby = buildUpstreamHealth([upstream(1, 'go', { healthy: false }), upstream(2, 'go', { in_use: false, avg_latency_ms: 1500 })])
    const [fallback] = buildFleetRows(groupUpstreamFleet(standby, ['go'], [listed(1, 'go', 1), listed(2, 'go', 2)]))
    expect(fallback).toMatchObject({ primaryName: 'u2', probe: '1,500', probeSlow: false })
    const none = buildUpstreamHealth([upstream(1, 'go', { healthy: false }), upstream(2, 'go', { in_use: false, healthy: false })])
    const [empty] = buildFleetRows(groupUpstreamFleet(none, ['go'], [listed(1, 'go', 1), listed(2, 'go', 2)]))
    expect(empty).toMatchObject({ primaryName: null, probe: PLACEHOLDER, probeSlow: false })
  })

  it('adds the unreachable standby to the legend only while one exists', () => {
    const rows = buildFleetRows(groupUpstreamFleet(buildUpstreamHealth([upstream(1, 'npm')]), ['npm'], [listed(1, 'npm', 1)]))
    expect(fleetLegend(rows)).toEqual(['healthy', 'slow', 'unavailable', 'standby'])
    const unreachable = buildFleetRows(groupUpstreamFleet(
      buildUpstreamHealth([upstream(1, 'npm'), upstream(2, 'npm', { in_use: false, healthy: false })]), ['npm'],
    ))
    expect(fleetLegend(unreachable)).toContain('standby-unreachable')
  })

  it('lays the fleet out in columns by its own width', () => {
    expect([0, 359, 360, 639, 640, 959, 960, 1600].map(fleetColumns)).toEqual([1, 1, 2, 2, 3, 3, 4, 4])
  })
})

describe('buildFetchesByUpstream (R-MOD-27 to R-MOD-29)', () => {
  it('shows the owner sparse row and the background line, with no rank bar for one row', () => {
    const table = buildFetchesByUpstream({
      rows: [fetches('tuna', 11_571, 23, { miss_requests: 1, ecosystem: 'pypi' })],
      period: { background_upstream_requests: 22, background_upstream_bytes: 11 * 1024 },
      measured: true,
    })
    expect(table.state).toBe('rows')
    expect(table.rows).toEqual([{
      key: 'pypi:tuna', name: 'tuna', ecosystem: 'pypi', aggregate: null, bytes: nb('11.3 KB'), requests: '23', latency: '115', rank: null,
    }])
    expect(table.background).toEqual({ key: 'overview.backgroundLine', params: { count: 22, value: '22', bytes: nb('11.0 KB') } })
  })

  it('caps at four rows including the aggregate and ranks only real rows', () => {
    const rows = [fetches('a', 4000, 40), fetches('b', 2000, 20), fetches('c', 1000, 10), fetches('d', 500, 5), fetches('e', 300, 3)]
    const table = buildFetchesByUpstream({ rows, measured: true })
    expect(table.rows.map(row => row.name)).toEqual(['a', 'b', 'c', null])
    expect(table.rows.map(row => row.rank)).toEqual([1, 0.5, 0.25, null])
    expect(table.rows[3]).toMatchObject({
      aggregate: { key: 'overview.moreUpstreams', params: { count: 2, value: '2' } }, bytes: nb('800 B'), requests: '8', latency: PLACEHOLDER,
    })
    expect(table.background).toBeNull()
  })

  it('keeps a muted latency without fetch samples and drops rows without upstream requests', () => {
    const table = buildFetchesByUpstream({ rows: [fetches('bg', 900, 3, { miss_requests: 0 }), fetches('idle', 0, 0)], measured: true })
    expect(table.rows.map(row => [row.name, row.latency])).toEqual([['bg', PLACEHOLDER]])
  })

  it('separates unmeasured metering from a period without fetches', () => {
    expect(buildFetchesByUpstream({ rows: [fetches('a', 1, 1)], measured: false })).toEqual({ state: 'not-collected', rows: [], background: null })
    expect(buildFetchesByUpstream({ rows: [], measured: true })).toEqual({ state: 'empty', rows: [], background: null })
    expect(buildFetchesByUpstream({ measured: true }).state).toBe('empty')
  })
})
