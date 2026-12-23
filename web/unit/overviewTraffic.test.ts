import type { TFunction } from 'i18next'
import { describe, expect, it } from 'vitest'

import {
  activityLayout, columnAt, columnPath, LANE_HEIGHT, X_AXIS_HEIGHT,
} from '@/admin/components/overview/traffic/activityGeometry'
import { readoutLines } from '@/admin/components/overview/traffic/activityReadout'
import { spanFormat, spanLabel } from '@/admin/components/overview/traffic/spanFormat'
import { CHART_GEOMETRY } from '@/lib/overviewChart'
import type { ActivityBucket } from '@/lib/overviewCockpit'

const HALF_HOUR = 1800
/** The box height in activity.css. */
const BOX_MIN_HEIGHT = 178
const t = ((key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key)) as unknown as TFunction

function bucket(index: number, hits: number, misses: number, errors = 0, origin = Date.UTC(2026, 11, 12, 0) / 1000): ActivityBucket {
  const start = origin + index * HALF_HOUR
  return {
    start, dataStart: start, end: start + HALF_HOUR,
    requests: hits + misses, hits, misses, bytesHit: hits * 10, bytesMiss: misses * 10, bytesUpstream: 0, errors,
  }
}

const layout = (buckets: ActivityBucket[], width = 440, extra: Partial<Parameters<typeof activityLayout>[0]> = {}) => activityLayout({
  buckets, width, height: BOX_MIN_HEIGHT, range: '24h', nowSeconds: 0, locale: 'en', ...extra,
})

describe('activity chart layout', () => {
  it('keeps a 178px box: 148 plot, 12 lane, 18 axis', () => {
    expect(CHART_GEOMETRY.plotMinHeight + LANE_HEIGHT + X_AXIS_HEIGHT).toBe(BOX_MIN_HEIGHT)
    expect(layout([bucket(0, 1, 0)]).plotHeight).toBe(148)
  })

  it('draws one request at a quarter height on a 0 / 2 / 4 axis (R-MOD-13)', () => {
    const result = layout([bucket(0, 0, 1), bucket(1, 0, 0)])
    expect(result.axis.ticks.map(tick => tick.label)).toEqual(['0', '2', '4'])
    expect(result.columns[0].stack.height).toBe(37)
    expect(result.columns[0].stack.hit).toBe(0)
    expect(result.columns[1].stack.height).toBe(0)
    expect(result.empty).toBe(false)
  })

  it('shows only the 0 label for an empty range', () => {
    const result = layout([bucket(0, 0, 0), bucket(1, 0, 0)])
    expect(result.empty).toBe(true)
    expect(result.axis.ticks).toEqual([{ value: 0, label: '0' }])
    expect(result.gridY).toEqual([148.5])
  })

  it('places columns at 64% of the pitch, at most 20px wide, after the 40px gutter', () => {
    const wide = layout(Array.from({ length: 10 }, (_, index) => bucket(index, 5, 5)))
    expect(wide.pitch).toBe(40)
    expect(wide.columns[0].width).toBe(20)
    expect(wide.columns[2].x).toBe(40 + 80 + 10)
    const narrow = layout(Array.from({ length: 100 }, (_, index) => bucket(index, 5, 5)))
    expect(narrow.columns[0].width).toBeCloseTo(4 * 0.64)
  })

  it('marks the failure lane only at a 1% failure rate', () => {
    const result = layout([bucket(0, 50, 50, 1), bucket(1, 150, 50, 1)])
    expect(result.columns.map(column => column.failure)).toEqual([true, false])
  })

  it('marks the unfinished column', () => {
    const buckets = [bucket(0, 5, 5), bucket(1, 5, 5)]
    const result = layout(buckets, 440, { nowSeconds: buckets[1].start + 60 })
    expect(result.columns.map(column => column.unfinished)).toEqual([false, true])
  })

  it('ranks the peaks only while columns are at least 12px apart', () => {
    const buckets = Array.from({ length: 10 }, (_, index) => bucket(index, index + 1, 1))
    expect(layout(buckets, 440, { peaks: [9, 8, 7] }).ranks.map(rank => [rank.index, rank.rank])).toEqual([[9, 1], [8, 2], [7, 3]])
    expect(layout(buckets, 140, { peaks: [9, 8, 7] }).ranks).toEqual([])
    expect(layout(buckets, 440).ranks).toEqual([])
  })

  it('leaves the last 6% of the width without an x label', () => {
    const origin = new Date(2026, 11, 12, 0, 0, 0).getTime() / 1000
    const buckets = Array.from({ length: 48 }, (_, index) => bucket(index, 1, 1, 0, origin))
    const result = layout(buckets, 1000)
    expect(result.xTicks.map(tick => tick.index)).toEqual([0, 8, 16, 24, 32, 40])
    expect(result.xTicks.every(tick => tick.x <= 940)).toBe(true)
  })

  it('finds the column under a pointer, clamped to the plot', () => {
    const result = layout(Array.from({ length: 10 }, (_, index) => bucket(index, 5, 5)))
    expect(columnAt(result, 0)).toBe(0)
    expect(columnAt(result, 125)).toBe(2)
    expect(columnAt(result, 9999)).toBe(9)
    expect(columnAt({ x0: 40, pitch: 0, columns: [] }, 50)).toBeNull()
  })

  it('rounds the data end of a column and keeps the baseline square', () => {
    expect(columnPath(0, 0, 10, 20)).toBe('M0,20V3Q0,0 3,0H7Q10,0 10,3V20Z')
    expect(columnPath(0, 0, 2, 1)).toBe('M0,1V1Q0,0 1,0H1Q2,0 2,1V1Z')
  })
})

describe('activity readout', () => {
  it('lists span, total, hits with share, fetched, failures and 进行中 (R-MOD-11)', () => {
    const column = bucket(0, 90, 10, 2)
    const lines = readoutLines({ bucket: column, span: '10:00–10:30', nowSeconds: column.start + 1, locale: 'en', t })
    expect(lines.map(line => line.kind)).toEqual(['span', 'total', 'hit', 'fetched', 'failed', 'progress'])
    expect(lines[1].text).toBe('overview.servedRequests {"count":100,"value":"100"}')
    expect(lines[2].text).toBe('overview.seriesHit 90 · 90%')
    expect(lines[4].text).toBe('overview.outcomeShort.failed 2 · 2.0%')
  })

  it('omits failures at zero and the progress line for a finished column', () => {
    const lines = readoutLines({ bucket: bucket(0, 3, 1), span: 's', nowSeconds: 0, locale: 'en', t })
    expect(lines.map(line => line.kind)).toEqual(['span', 'total', 'hit', 'fetched'])
  })
})

describe('activity span labels', () => {
  const format = spanFormat('en', true)
  const start = Date.UTC(2026, 11, 12, 10) / 1000

  it('names a span within one day by its clock times', () => {
    expect(format.short({ start, end: start + HALF_HOUR })).toBe('10:00–10:30')
    expect(format.span({ start, end: start + HALF_HOUR })).toBe('12/12 10:00–10:30')
  })

  it('names a whole UTC day by its date', () => {
    const day = Date.UTC(2026, 11, 12) / 1000
    expect(format.short({ start: day, end: day + 86400 })).toBe('12/12')
  })

  it('states the column width in minutes, hours or days', () => {
    expect(spanLabel(1800, t)).toBe('overview.spanMinutes {"count":30}')
    expect(spanLabel(7200, t)).toBe('overview.spanHours {"count":2}')
    expect(spanLabel(86400, t)).toBe('overview.spanDays {"count":1}')
  })
})
