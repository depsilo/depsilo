import { describe, expect, it } from 'vitest'

import type { DashboardTrendPoint } from '../src/lib/adminApi.types'
import {
  activityList,
  CHART_GEOMETRY,
  columnFailure,
  columnReadout,
  columnStack,
  countAxis,
  isUnfinishedColumn,
  liveSparkSlots,
  LIVE_SPARK_SLOTS,
  maxColumnsFor,
  sparkSeries,
} from '../src/lib/overviewChart'
import type { ActivityBucket } from '../src/lib/overviewCockpit'

const HOUR = 3600
const START = Date.UTC(2026, 11, 12) / 1000

function point(index: number, overrides: Partial<DashboardTrendPoint> = {}): DashboardTrendPoint {
  return {
    bucket: START + index * HOUR, requests: 0, hits: 0, misses: 0, hit_rate: 0, bytes_served: 0, bytes_hit: 0, bytes_miss: 0,
    upstream_requests: 0, upstream_bytes: 0, sum_latency_ms: 0, avg_latency_ms: 0, errors: 0, ...overrides,
  }
}

function column(overrides: Partial<ActivityBucket> = {}): ActivityBucket {
  return {
    start: START, dataStart: START, end: START + HOUR, requests: 0, hits: 0, misses: 0,
    bytesHit: 0, bytesMiss: 0, bytesUpstream: 0, errors: 0, ...overrides,
  }
}

/** One chart column per server bucket, so the test does not depend on the viewer's time zone. */
function columnsOf(points: DashboardTrendPoint[]): ActivityBucket[] {
  return points.map(item => column({
    start: item.bucket, dataStart: item.bucket, end: item.bucket + HOUR, requests: item.requests, hits: item.hits,
    misses: item.misses, bytesHit: item.bytes_hit, bytesMiss: item.bytes_miss, errors: item.errors,
  }))
}

/** `requests` per hour index; hits are 90% of each. */
function day(requests: Record<number, number>): DashboardTrendPoint[] {
  return Array.from({ length: 24 }, (_, index) => {
    const count = requests[index] ?? 0
    const hits = Math.round(count * 0.9)
    return point(index, { requests: count, hits, misses: count - hits, bytes_hit: hits * 100, bytes_miss: (count - hits) * 100 })
  })
}

describe('countAxis (R-CHART-4)', () => {
  it('draws an empty axis as a lone 0 on a 0 to 4 scale', () => {
    expect(countAxis(0)).toEqual({ top: 4, ticks: [{ value: 0, label: '0' }] })
  })

  it('keeps integer ticks at 0, half and top for small counts', () => {
    expect(countAxis(1).ticks.map(tick => tick.value)).toEqual([0, 2, 4])
    expect(countAxis(5).ticks.map(tick => tick.value)).toEqual([0, 3, 6])
    expect(countAxis(15).ticks.map(tick => tick.value)).toEqual([0, 10, 20])
    for (const max of [1, 2, 3, 5, 7, 9, 15, 23, 150, 3317]) {
      expect(countAxis(max).ticks.every(tick => Number.isInteger(tick.value))).toBe(true)
      expect(countAxis(max).top).toBeGreaterThanOrEqual(max)
    }
  })

  it('groups labels below 10,000 and compacts them from a 10,000 top', () => {
    expect(countAxis(3317).ticks.map(tick => tick.label)).toEqual(['0', '2,000', '4,000'])
    expect(countAxis(12_000).ticks.map(tick => tick.label)).toEqual(['0', '7.5K', '15K'])
  })
})

describe('column geometry (R-CHART-3, R-MOD-8, R-MOD-13)', () => {
  it('drops the column cap below a 4px pitch', () => {
    expect(maxColumnsFor(400)).toBe(CHART_GEOMETRY.maxColumns)
    expect(maxColumnsFor(200)).toBe(50)
    expect(maxColumnsFor(2)).toBe(1)
    expect(maxColumnsFor(0)).toBe(CHART_GEOMETRY.maxColumns)
  })

  it('draws the sparse single request at a quarter of the plot on a 0 / 2 / 4 axis', () => {
    expect(columnStack({ requests: 1, hits: 0, misses: 1 }, 4, 148)).toEqual({ height: 37, hit: 0, fetched: 37, gap: 0 })
  })

  it('keeps minimum sizes so a small column and both of its parts stay visible', () => {
    expect(columnStack({ requests: 1, hits: 1, misses: 0 }, 4000, 148)).toEqual({ height: 3, hit: 3, fetched: 0, gap: 0 })
    expect(columnStack({ requests: 2, hits: 1, misses: 1 }, 4000, 148)).toEqual({ height: 4, hit: 1, fetched: 2, gap: 1 })
    const tall = columnStack({ requests: 3317, hits: 3000, misses: 317 }, 4000, 148)
    expect(tall.gap).toBe(2)
    expect(tall.hit + tall.fetched + tall.gap).toBeCloseTo(tall.height, 6)
  })

  it('draws nothing for an empty column or an empty plot', () => {
    expect(columnStack({ requests: 0, hits: 0, misses: 0 }, 4, 148)).toEqual({ height: 0, hit: 0, fetched: 0, gap: 0 })
    expect(columnStack({ requests: 5, hits: 5, misses: 0 }, 4, 0).height).toBe(0)
  })
})

describe('failure marker and unfinished bucket (R-MOD-10, R-MOD-11, R-CHART-11)', () => {
  it('marks a column from a 1% failure rate', () => {
    expect(columnFailure({ requests: 100, hits: 90, misses: 10, errors: 1 })).toBe(true)
    expect(columnFailure({ requests: 101, hits: 90, misses: 11, errors: 1 })).toBe(false)
    expect(columnFailure({ requests: 0, hits: 0, misses: 0, errors: 0 })).toBe(false)
  })

  it('calls the bucket holding now unfinished', () => {
    expect(isUnfinishedColumn({ start: 100, end: 200 }, 150)).toBe(true)
    expect(isUnfinishedColumn({ start: 100, end: 200 }, 100)).toBe(true)
    expect(isUnfinishedColumn({ start: 100, end: 200 }, 200)).toBe(false)
  })

  it('reads a column out with counts, shares and the failed line only above zero', () => {
    const busy = column({ requests: 1204, hits: 1100, misses: 104 })
    expect(columnReadout(busy, START + HOUR + 1)).toMatchObject({
      count: 1204, total: '1,204', hits: '1,100', hitShare: '91%', fetched: '104', failed: null, failureMarked: false, unfinished: false,
    })
    const failing = columnReadout(column({ requests: 1204, hits: 1093, misses: 111, errors: 111 }), START + 10)
    expect(failing).toMatchObject({ failed: { value: '111', share: '9.2%' }, failureMarked: true, unfinished: true })
  })
})

describe('sparks (R-CHART-6, R-MOD-15)', () => {
  it('draws a spark only with at least three non-zero buckets', () => {
    expect(sparkSeries([0, 5, 0, 0])).toEqual({ values: [0, 5, 0, 0], visible: false })
    expect(sparkSeries([1, 2, 3]).visible).toBe(true)
    expect(sparkSeries([Number.NaN, -1, 2]).values).toEqual([0, 0, 2])
  })

  it('lays the live spark into 30 minute slots, oldest first, zeros kept', () => {
    const now = 1_800_000_000
    const slots = liveSparkSlots([
      { t: now, requests: 4, hits: 1 },
      { t: now - 29 * 60, requests: 2, hits: 0 },
      { t: now - 30 * 60, requests: 9, hits: 0 },
    ], now + 30)
    expect(slots).toHaveLength(LIVE_SPARK_SLOTS)
    expect(slots[29]).toBe(4)
    expect(slots[0]).toBe(2)
    expect(slots.reduce((sum, value) => sum + value, 0)).toBe(6)
    expect(liveSparkSlots(undefined)).toEqual(Array.from({ length: 30 }, () => 0))
  })
})

describe('activityList (R-MOD-12)', () => {
  it('lists the busiest columns when the newest burst covers the window', () => {
    const requests = Object.fromEntries(Array.from({ length: 24 }, (_, index) => [index, 100 + index]))
    Object.assign(requests, { 10: 3317, 11: 3111, 9: 2808 })
    const points = day(requests)
    const list = activityList(points, columnsOf(points), HOUR)
    expect(list?.kind).toBe('peaks')
    expect(list?.rows.map(row => row.requests)).toEqual([3317, 3111, 2808])
    expect(list?.rows[0]).toMatchObject({ failureMarked: false, bytes: 331_700 })
    expect(list?.rows[0].hitShare).toBeCloseTo(0.9, 2)
  })

  it('otherwise lists up to three recent bursts, newest first', () => {
    const points = day({ 2: 5, 3: 6, 10: 7, 11: 8, 20: 9, 16: 4 })
    const list = activityList(points, columnsOf(points), HOUR)
    expect(list?.kind).toBe('bursts')
    expect(list?.rows).toHaveLength(3)
    expect(list?.rows.map(row => row.bucket.start)).toEqual([...list!.rows.map(row => row.bucket.start)].sort((a, b) => b - a))
  })

  it('shows no list for an idle period or a single burst equal to the period total', () => {
    expect(activityList(day({}), columnsOf(day({})), HOUR)).toBeNull()
    const sparse = day({ 14: 1 })
    expect(activityList(sparse, columnsOf(sparse), HOUR)).toBeNull()
  })
})
