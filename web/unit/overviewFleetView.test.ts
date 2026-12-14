import { describe, expect, it } from 'vitest'

import { fleetColumnsOf, fleetIssueTones, fleetMarkKind, fleetRowTone, visibleMarks } from '../src/admin/components/overview/fleet/fleetView'
import type { DashboardUpstream } from '../src/lib/adminApi.types'
import { buildUpstreamHealth, type UpstreamHealthStatus } from '../src/lib/dashboardOverview'
import { groupUpstreamFleet } from '../src/lib/overviewCockpit'
import { buildFleetRows } from '../src/lib/overviewUpstreams'

function upstream(id: number, adapter: string, overrides: Partial<DashboardUpstream> = {}): DashboardUpstream {
  return { id, name: `u${id}`, adapter, healthy: true, avg_latency_ms: 100, success_rate: 1, in_use: true, ...overrides }
}

function statusOf(list: DashboardUpstream[]) {
  const upstreams = buildUpstreamHealth(list)
  const upstreamIssues = upstreams.filter((member: UpstreamHealthStatus) => member.checks.length > 0)
  return { upstreams, upstreamIssues }
}

describe('fleet tones mirror the B2 Upstream items (R-ENC-29)', () => {
  it('draws no tone on a healthy fleet', () => {
    const status = statusOf([upstream(1, 'pypi'), upstream(2, 'pypi', { in_use: false }), upstream(3, 'npm', { in_use: false, healthy: false })])
    const tones = fleetIssueTones(status)
    expect(tones.size).toBe(0)
    const rows = buildFleetRows(groupUpstreamFleet(status.upstreams, ['pypi', 'npm']))
    expect(rows.map(row => fleetRowTone(row, tones))).toEqual([null, null])
    expect(rows[1]?.marks.map(mark => fleetMarkKind(mark, tones))).toEqual(['standby-down'])
  })

  it('is danger for a down member without a usable sibling, warning with one or when slow', () => {
    const status = statusOf([
      upstream(1, 'pypi', { healthy: false }), upstream(2, 'pypi', { in_use: false }),
      upstream(3, 'npm', { healthy: false }), upstream(4, 'npm', { in_use: false, healthy: false }),
      upstream(5, 'go', { avg_latency_ms: 1840 }),
    ])
    const tones = fleetIssueTones(status)
    const rows = buildFleetRows(groupUpstreamFleet(status.upstreams, ['pypi', 'npm', 'go']))
    expect(rows.map(row => [row.ecosystem, fleetRowTone(row, tones)])).toEqual([['pypi', 'warning'], ['npm', 'danger'], ['go', 'warning']])
    expect(rows.map(row => row.marks.map(mark => fleetMarkKind(mark, tones)))).toEqual([
      ['down-warning', 'standby'], ['down', 'standby-down'], ['slow'],
    ])
  })
})

describe('visibleMarks (spec §12.1 owner 6)', () => {
  it('shows up to six marks, then five and +n', () => {
    expect(visibleMarks([1, 2, 3, 4, 5, 6])).toEqual({ shown: [1, 2, 3, 4, 5, 6], more: 0 })
    expect(visibleMarks([1, 2, 3, 4, 5, 6, 7, 8])).toEqual({ shown: [1, 2, 3, 4, 5], more: 3 })
  })
})

describe('fleetColumnsOf (R-MOD-22)', () => {
  it('balances rows column-major and drops empty columns', () => {
    const rows = Array.from({ length: 13 }, (_, index) => index)
    expect(fleetColumnsOf(rows, 3).map(column => column.length)).toEqual([5, 4, 4])
    expect(fleetColumnsOf(rows, 4).map(column => column.length)).toEqual([4, 3, 3, 3])
    expect(fleetColumnsOf(rows, 3)[1]?.[0]).toBe(5)
    expect(fleetColumnsOf([1, 2], 4)).toEqual([[1], [2]])
  })
})
