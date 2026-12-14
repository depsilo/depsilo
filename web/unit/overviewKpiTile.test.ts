import { describe, expect, it } from 'vitest'

import { fitTile, MARK_WIDTH } from '@/admin/components/overview/kpi/fit'
import { shareWidth, sparkBars } from '@/admin/components/overview/kpi/geometry'
import { kpiSparkBuckets, SPARK_BUCKETS } from '@/admin/components/overview/kpi/useKpiTiles'
import type { DashboardTrendPoint } from '@/lib/adminApi.types'

const base = { row1: 132.5, label: 48, delta: 30, row2: 132.5, value: 70, hasMark: true }

describe('KPI tile fit rule (spec §6)', () => {
  it('keeps everything when both rows fit', () => {
    expect(fitTile(base)).toEqual({ markYields: false, deltaYields: false })
  })

  it('yields the mark when the value and mark overflow row 2; the value never shrinks', () => {
    expect(fitTile({ ...base, row2: 110.5, value: 70 })).toEqual({ markYields: true, deltaYields: false })
    expect(fitTile({ ...base, row2: 70 + 6 + MARK_WIDTH })).toEqual({ markYields: false, deltaYields: false })
  })

  it('yields the delta when label and delta overflow row 1 (trouble failures at 1440)', () => {
    // 14px glyph + 4 + 48 label = 66; ↑1,670 needs 45; 37 are free in 110.5.
    expect(fitTile({ ...base, row1: 110.5, label: 66, delta: 45 })).toEqual({ markYields: false, deltaYields: true })
  })

  it('tolerates half a pixel of layout noise', () => {
    expect(fitTile({ ...base, row1: 48 + 8 + 30 - 0.4 }).deltaYields).toBe(false)
    expect(fitTile({ ...base, row1: 48 + 8 + 30 - 0.6 }).deltaYields).toBe(true)
  })

  it('never yields what the tile does not have', () => {
    expect(fitTile({ ...base, delta: 0, row1: 10, hasMark: false, row2: 10 })).toEqual({ markYields: false, deltaYields: false })
  })
})

describe('KPI marks geometry', () => {
  it('draws one bar per non-zero bucket inside 44x20, the newest flagged', () => {
    const bars = sparkBars([0, 2, 4, 0, 8])
    expect(bars).toHaveLength(3)
    expect(bars.at(-1)).toMatchObject({ latest: true, height: 20, y: 0 })
    expect(bars[0]).toMatchObject({ latest: false, height: 5 })
    for (const bar of bars) {
      expect(bar.x).toBeGreaterThanOrEqual(0)
      expect(bar.x + bar.width).toBeLessThanOrEqual(44.01)
      expect(bar.width).toBeGreaterThanOrEqual(2)
    }
  })

  it('keeps tiny buckets visible at 1px and draws nothing for an empty series', () => {
    expect(sparkBars([1000, 1, 500]).find(bar => bar.x > 0 && bar.height < 2)?.height).toBe(1)
    expect(sparkBars([])).toEqual([])
    expect(sparkBars([0, 0, 0])).toEqual([])
  })

  it('sizes the hit share on the 44px track', () => {
    expect(shareWidth(0.912)).toBeCloseTo(40.13, 2)
    expect(shareWidth(1)).toBe(44)
    expect(shareWidth(0.001)).toBe(1)
    expect(shareWidth(0)).toBe(0)
    expect(shareWidth(Number.NaN)).toBe(0)
  })
})

describe('kpiSparkBuckets', () => {
  const points: DashboardTrendPoint[] = Array.from({ length: 48 }, (_, index) => ({
    bucket: 1_765_000_000 + index * 1800,
    requests: index,
  }) as unknown as DashboardTrendPoint)

  it('builds at most 13 buckets for the payload range only', () => {
    const buckets = kpiSparkBuckets(points, '24h', '24h')
    expect(buckets).toBeDefined()
    expect(buckets!.length).toBeGreaterThan(0)
    expect(buckets!.length).toBeLessThanOrEqual(SPARK_BUCKETS + 1)
  })

  it('draws no spark from another range or no points', () => {
    expect(kpiSparkBuckets(points, '7d', '24h')).toBeUndefined()
    expect(kpiSparkBuckets(points, undefined, '24h')).toBeUndefined()
    expect(kpiSparkBuckets([], '24h', '24h')).toBeUndefined()
  })
})
