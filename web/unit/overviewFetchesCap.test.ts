import { describe, expect, it } from 'vitest'

import type { DashboardBreakdownUpstream } from '../src/lib/adminApi.types'
import { buildFetchesByUpstream } from '../src/lib/overviewUpstreams'

function fetches(name: string, bytes: number, requests: number): DashboardBreakdownUpstream {
  return {
    ecosystem: 'pypi', upstream: name, upstream_requests: requests, upstream_bytes: bytes, miss_requests: requests,
    miss_bytes: bytes, avg_miss_latency_ms: 115,
  }
}

const many = Array.from({ length: 9 }, (_, index) => fetches(`u${index}`, 9000 - index * 100, 10))

describe('buildFetchesByUpstream cap (balance.fetchesCap)', () => {
  it('defaults to four rows including the aggregate', () => {
    const table = buildFetchesByUpstream({ rows: many, measured: true })
    expect(table.rows).toHaveLength(4)
    expect(table.rows[3]?.aggregate).toEqual({ key: 'overview.moreUpstreams', params: { count: 6, value: '6' } })
  })

  it('takes the cap the page computes, the aggregate in the last slot', () => {
    const table = buildFetchesByUpstream({ rows: many, measured: true, cap: 6 })
    expect(table.rows.map(row => row.name)).toEqual(['u0', 'u1', 'u2', 'u3', 'u4', null])
    expect(table.rows[5]?.aggregate?.params).toEqual({ count: 4, value: '4' })
  })

  it('shows every row without an aggregate when they fit the cap', () => {
    const table = buildFetchesByUpstream({ rows: many.slice(0, 6), measured: true, cap: 6 })
    expect(table.rows.map(row => row.name)).toEqual(['u0', 'u1', 'u2', 'u3', 'u4', 'u5'])
    expect(table.rest).toBeUndefined()
  })
})

describe('buildFetchesByUpstream rest line (spec §6)', () => {
  it('says how many configured upstreams fetched nothing when rows end early', () => {
    const table = buildFetchesByUpstream({ rows: [fetches('tuna', 100, 1)], measured: true, cap: 4, configured: 28 })
    expect(table.rest).toEqual({ key: 'overview.fetchesRest', params: { count: 27, value: '27' } })
  })

  it('omits the line when the rows fill the cap, when every upstream fetched, or without rows', () => {
    expect(buildFetchesByUpstream({ rows: many, measured: true, cap: 4, configured: 28 }).rest).toBeUndefined()
    expect(buildFetchesByUpstream({ rows: many.slice(0, 2), measured: true, configured: 2 }).rest).toBeUndefined()
    expect(buildFetchesByUpstream({ rows: [], measured: true, configured: 28 }).rest).toBeUndefined()
    expect(buildFetchesByUpstream({ rows: [fetches('a', 1, 1)], measured: true }).rest).toBeUndefined()
  })
})
