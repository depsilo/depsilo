import { describe, expect, it } from 'vitest'

import {
  CACHE_ATTENTION_MARGIN,
  DELTA_DEADBAND,
  DISK_DANGER_RATIO,
  DISK_WARN_RATIO,
  FAILURE_DANGER_MIN_COUNT,
  FAILURE_DANGER_RATE,
  FAILURE_WARN_RATE,
  MEMORY_WARN_RATIO,
  MIN_RATE_SAMPLES,
  SLOW_UPSTREAM_MS,
} from '../src/lib/dashboardOverview'
import {
  cacheCapacityTone,
  columnFailureMarked,
  diskTone,
  diskUsage,
  failureTier,
  fleetState,
  isSlowProbe,
  memoryTone,
  SEVERITY_ORDER,
  upstreamIssueTone,
  usableSiblingCount,
  vulnerabilityTone,
} from '../src/lib/overviewThresholds'

describe('the threshold block (R-ENC-25)', () => {
  it('holds the brief values in one place', () => {
    expect({
      MIN_RATE_SAMPLES, FAILURE_WARN_RATE, FAILURE_DANGER_RATE, FAILURE_DANGER_MIN_COUNT, SLOW_UPSTREAM_MS,
      CACHE_ATTENTION_MARGIN, DISK_WARN_RATIO, DISK_DANGER_RATIO, MEMORY_WARN_RATIO,
    }).toEqual({
      MIN_RATE_SAMPLES: 20, FAILURE_WARN_RATE: 0.001, FAILURE_DANGER_RATE: 0.01, FAILURE_DANGER_MIN_COUNT: 5,
      SLOW_UPSTREAM_MS: 1000, CACHE_ATTENTION_MARGIN: 5, DISK_WARN_RATIO: 0.9, DISK_DANGER_RATIO: 0.95, MEMORY_WARN_RATIO: 0.9,
    })
    expect(DELTA_DEADBAND).toEqual({ hitRatePoints: 1, latencyPercent: 10, failureRatePoints: 0.1 })
  })
})

describe('failureTier (R-ENC-28, OWNER Q7)', () => {
  it('matches the brief fixtures', () => {
    expect(failureTier(3, 48_205)).toBeNull()
    expect(failureTier(141, 1_308_939)).toBeNull()
    expect(failureTier(2, 1_200)).toBe('warning')
    expect(failureTier(1_675, 47_601)).toBe('danger')
    expect(failureTier(3, 3)).toBe('warning')
  })

  it('pins the count and rate boundaries', () => {
    expect(failureTier(1, 1_000)).toBe('warning')
    expect(failureTier(1, 1_001)).toBeNull()
    expect(failureTier(5, 500)).toBe('danger')
    expect(failureTier(5, 501)).toBe('warning')
    expect(failureTier(4, 4)).toBe('warning')
  })

  it('has no tier without failures or requests', () => {
    expect(failureTier(0, 100)).toBeNull()
    expect(failureTier(2, 0)).toBeNull()
    expect(failureTier(null, 100)).toBeNull()
    expect(failureTier(1, undefined)).toBeNull()
  })

  it('marks a chart column from a 1% rate (R-MOD-10)', () => {
    expect(columnFailureMarked(1, 100)).toBe(true)
    expect(columnFailureMarked(1, 101)).toBe(false)
    expect(columnFailureMarked(0, 0)).toBe(false)
  })
})

describe('capacity and memory tones', () => {
  it('warns about the cache strictly above LRU + 5, never danger (R-ENC-26)', () => {
    expect(cacheCapacityTone(88, 90)).toBeNull()
    expect(cacheCapacityTone(95, 90)).toBeNull()
    expect(cacheCapacityTone(95.1, 90)).toBe('warning')
    expect(cacheCapacityTone(85.1, 80)).toBe('warning')
    expect(cacheCapacityTone(99, undefined)).toBe('warning')
    expect(cacheCapacityTone(null, 90)).toBeNull()
  })

  it('tones the disk at 90% and 95% (R-ENC-27, OWNER Q14)', () => {
    expect(diskTone(0.8999)).toBeNull()
    expect(diskTone(0.9)).toBe('warning')
    expect(diskTone(0.925)).toBe('warning')
    expect(diskTone(0.95)).toBe('danger')
    expect(diskTone(0.313)).toBeNull()
    expect(diskTone(undefined)).toBeNull()
  })

  it('derives disk usage only from a supported disk with known totals', () => {
    const usage = diskUsage({ supported: true, total_bytes: 954, free_bytes: 71.4 } as never)
    expect(usage).toMatchObject({ usedBytes: 882.6, freeBytes: 71.4, totalBytes: 954, tone: 'warning' })
    expect(usage?.usedRatio).toBeCloseTo(0.925, 3)
    expect(diskUsage({ supported: false } as never)).toBeNull()
    expect(diskUsage({ supported: true, total_bytes: 0, free_bytes: 0 } as never)).toBeNull()
    expect(diskUsage(undefined)).toBeNull()
    expect(diskUsage({ supported: true, total_bytes: 100, free_bytes: 140 } as never)).toMatchObject({ usedBytes: 0, usedRatio: 0 })
  })

  it('warns about memory at 90% of a reported limit only (R-ENC-33, OWNER Q19)', () => {
    expect(memoryTone(899, 1_000)).toBeNull()
    expect(memoryTone(900, 1_000)).toBe('warning')
    expect(memoryTone(2_000, 0)).toBeNull()
    expect(memoryTone(2_000, undefined)).toBeNull()
  })
})

describe('upstream rules (R-ENC-29, R-MOD-23)', () => {
  const member = (key: string, adapter: string, healthy: boolean) => ({ key, adapter, healthy })

  it('counts only healthy siblings of the same ecosystem, whatever their role', () => {
    const all = [member('a', 'pypi', false), member('b', 'pypi', false), member('c', 'pypi', true), member('d', 'npm', true)]
    expect(usableSiblingCount(all[0], all)).toBe(1)
    expect(usableSiblingCount(member('x', 'npm', false), [member('x', 'npm', false)])).toBe(0)
  })

  it('makes a down upstream danger only without a usable sibling', () => {
    expect(upstreamIssueTone(true, 0)).toBe('danger')
    expect(upstreamIssueTone(true, 1)).toBe('warning')
    expect(upstreamIssueTone(false, 0)).toBe('warning')
  })

  it('draws an unreachable standby as its own neutral state', () => {
    expect(fleetState({ state: 'standby', healthy: false })).toBe('standby-unreachable')
    expect(fleetState({ state: 'standby', healthy: true })).toBe('standby')
    expect(fleetState({ state: 'unavailable', healthy: false })).toBe('unavailable')
    expect(fleetState({ state: 'slow', healthy: true })).toBe('slow')
  })

  it('calls a probe slow from 1,000 ms', () => {
    expect(isSlowProbe(999)).toBe(false)
    expect(isSlowProbe(1_000)).toBe(true)
    expect(isSlowProbe(null)).toBe(false)
  })
})

describe('vulnerabilityTone (R-ENC-31)', () => {
  it('is danger with a critical, warning with a high, else neutral', () => {
    expect(vulnerabilityTone({ critical: 1, high: 0, medium: 0, low: 0, unknown: 0 })).toBe('danger')
    expect(vulnerabilityTone({ critical: 0, high: 2, medium: 5, low: 0, unknown: 0 })).toBe('warning')
    expect(vulnerabilityTone({ critical: 0, high: 0, medium: 5, low: 9, unknown: 1 })).toBeNull()
    expect(vulnerabilityTone(undefined)).toBeNull()
    expect(SEVERITY_ORDER).toEqual(['critical', 'high', 'medium', 'low', 'unknown'])
  })
})
