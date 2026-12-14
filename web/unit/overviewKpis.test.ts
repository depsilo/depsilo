import { describe, expect, it } from 'vitest'

import type { DashboardPeriod, RuntimeResponse } from '../src/lib/adminApi.types'
import { NBSP, PLACEHOLDER } from '../src/lib/numberFormat'
import type { ActivityBucket } from '../src/lib/overviewCockpit'
import { buildKpiBand, dataScope, KPI_ORDER, type KpiBandInput, type KpiTile, type KpiTileId } from '../src/lib/overviewKpis'

const nb = (text: string) => text.replaceAll(' ', NBSP)
const KB = 1024
const GB = 1024 ** 3
const NOW = Date.UTC(2026, 11, 13, 12)
const DAY = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()

function period(overrides: Partial<DashboardPeriod> = {}): DashboardPeriod {
  return {
    total_requests: 0, hit_count: 0, miss_count: 0, hit_requests: 0, miss_requests: 0, hit_rate: 0,
    bytes_served: 0, hit_bytes: 0, miss_bytes: 0, avg_latency_ms: 0, avg_hit_latency_ms: 0, avg_miss_latency_ms: 0,
    time_saved_ms: 0, upstream_requests: 0, upstream_bytes: 0, background_upstream_requests: 0, background_upstream_bytes: 0,
    saved_bytes: 0, errors: 0, ...overrides,
  }
}

type Overview = NonNullable<KpiBandInput['overview']>

/** A 24-hour range ending now; metering since `sinceMs` (30 days back by default). */
function overview(window: DashboardPeriod, prev?: DashboardPeriod, extra: Partial<Overview> & { sinceMs?: number | null } = {}): Overview {
  const { sinceMs = NOW - 30 * DAY, ...rest } = extra
  return {
    window,
    prev,
    range: { key: '24h', start: iso(NOW - DAY), end: iso(NOW) },
    origin_coverage: { measured: sinceMs !== null, since: sinceMs === null ? null : iso(sinceMs), window_complete: sinceMs !== null },
    cache_lru_threshold_percent: 90,
    ...rest,
  } as Overview
}

function runtime(cache: Partial<RuntimeResponse['cache']> = {}): Pick<RuntimeResponse, 'cache'> {
  return {
    cache: {
      storage_type: 'local', storage_path: '/data', logical_bytes: 244 * GB, entries: 10, packages: 5,
      quota_bytes: 400 * GB, physical_bytes: null, physical_known: false, ...cache,
    },
  }
}

function band(input: KpiBandInput): Record<KpiTileId, KpiTile> {
  const tiles = buildKpiBand({ locale: 'en', nowMs: NOW, ...input } as KpiBandInput)
  expect(tiles.map(tile => tile.id)).toEqual(KPI_ORDER)
  return Object.fromEntries(tiles.map(tile => [tile.id, tile])) as Record<KpiTileId, KpiTile>
}

/** The busy 24 h fixture of R-KPI-8. */
const busyWindow = period({
  total_requests: 48_205, hit_requests: 43_958, miss_requests: 4_247, bytes_served: 43.1 * GB, saved_bytes: 38.0 * GB,
  upstream_bytes: 5.1 * GB, upstream_requests: 1_204, avg_hit_latency_ms: 5, avg_miss_latency_ms: 406,
  time_saved_ms: 17_640_000, errors: 3,
})
const busyPrev = period({
  total_requests: 50_000, hit_requests: 45_800, miss_requests: 4_200, bytes_served: 46.3 * GB, saved_bytes: 41.3 * GB,
  upstream_bytes: 5.3 * GB, upstream_requests: 1_250, avg_hit_latency_ms: 5, avg_miss_latency_ms: 420,
  time_saved_ms: 16_000_000, errors: 5,
})

/** The owner's sparse window: one request, 23 upstream fetches (22 in the background), 0 hits. */
const sparseWindow = period({
  total_requests: 1, miss_requests: 1, bytes_served: 12_902, upstream_bytes: 11_571, upstream_requests: 23,
  background_upstream_requests: 22, background_upstream_bytes: 11 * KB, saved_bytes: 1_331, avg_miss_latency_ms: 115,
})

describe('buildKpiBand: busy (R-KPI-8)', () => {
  const tiles = band({ overview: overview(busyWindow, busyPrev), runtime: runtime(), problems: [] })

  it('states the eight values in brief order', () => {
    expect(Object.values(tiles).map(tile => tile.value)).toEqual([
      nb('38.0 GB'), '91.2%', nb('43.1 GB'), nb('5.1 GB'), nb('406 ms'),
      { key: 'overview.durationHours', params: { value: '≈4.9' } }, '3', '61%',
    ])
    expect(Object.values(tiles).every(tile => tile.availability === 'measured')).toBe(true)
  })

  it('gives each tile one context line', () => {
    expect(tiles.cache.context).toEqual({ key: 'overview.shareOfDownloads', params: { percent: '88%' } })
    expect(tiles['hit-rate'].context).toEqual({ key: 'overview.hitRateCount', params: { count: 43_958, value: '43,958' } })
    expect(tiles.served.context).toEqual({ key: 'overview.servedRequests', params: { count: 48_205, value: '48,205' } })
    expect(tiles.origin.context).toEqual({ key: 'overview.originRequestsTotal', params: { count: 1_204, value: '1,204' } })
    expect(tiles.latency.context).toEqual({ key: 'overview.hitTimeContext', params: { latency: nb('5 ms') } })
    expect(tiles['time-saved'].context).toEqual({ key: 'overview.timeSavedBasis', params: { gap: nb('401 ms') } })
    expect(tiles.errors.context).toEqual({ key: 'overview.errorRate', params: { percent: '<0.1%' } })
    expect(tiles['cache-usage'].context).toBe(nb('244 GB / 400 GB'))
  })

  it('states deltas by form and intent, neutral inside the dead bands', () => {
    expect(tiles.cache.delta).toMatchObject({ text: '↓8%', tone: 'neutral', deadBand: null, yieldsFirst: true })
    expect(tiles['hit-rate'].delta).toMatchObject({ text: nb('↓0.4 pp'), tone: 'neutral', deadBand: 1 })
    expect(tiles.served.delta?.text).toBe('↓7%')
    expect(tiles.origin.delta?.text).toBe('↓4%')
    expect(tiles.latency.delta).toMatchObject({ text: '↓3%', tone: 'neutral', deadBand: 10 })
    expect(tiles['time-saved'].delta?.text).toBe('↑10%')
    expect(tiles.errors.delta).toMatchObject({ text: '↓2', tone: 'neutral', deadBand: 0.1 })
    expect(tiles['cache-usage'].delta).toBeNull()
    expect(tiles.cache.delta?.sentence).toEqual({ key: 'overview.deltaDown', params: { value: '8%', range: { key: 'overview.prevRange.24h' } } })
  })

  it('draws the hit-share bar and the cache meter, and leaves both alert tiles untoned', () => {
    expect(tiles['hit-rate'].mark).toEqual({ kind: 'share', ratio: 43_958 / 48_205 })
    expect(tiles['cache-usage'].mark).toEqual({ kind: 'meter', ratio: 0.61, tick: 0.9, warnAbove: 0.95, tone: null })
    expect(tiles.errors.tone).toBeNull()
    expect(tiles['cache-usage'].tone).toBeNull()
    expect(Object.values(tiles).map(tile => tile.notice)).toEqual(Array.from({ length: 8 }, () => null))
  })

  it('links only the tiles the popover table names', () => {
    expect(tiles['hit-rate'].link).toEqual({ route: 'accessLogs', search: '?result=miss' })
    expect(tiles.errors.link).toEqual({ route: 'accessLogs' })
    expect(tiles['cache-usage'].link).toEqual({ route: 'cache' })
    expect([tiles.cache.link, tiles.served.link, tiles['time-saved'].link]).toEqual([null, null, null])
  })
})

describe('buildKpiBand: the owner sparse window (R-KPI-5, R-KPI-8, OWNER Q2, Q5)', () => {
  // Metering started 12/12 11:40 UTC, after this 24 h range began.
  const since = Date.UTC(2026, 11, 12, 15, 40)
  const tiles = band({
    overview: overview(sparseWindow, period(), { sinceMs: since }),
    runtime: runtime({ logical_bytes: 11.6 * KB, quota_bytes: 222 * GB }),
    problems: [],
  })

  it('shows 0 B saved, never the raw byte difference, and the count form of the hit rate', () => {
    expect(tiles.cache).toMatchObject({ value: nb('0 B'), context: { key: 'overview.noHitsYet' }, notice: 'zero-hits' })
    expect(tiles['hit-rate']).toMatchObject({ value: nb('0 / 1'), context: { key: 'overview.hitRateSmall' }, mark: null, delta: null, notice: 'zero-hits' })
  })

  it('states downloads, the 23 fetches and the fetch time with their facts', () => {
    expect(tiles.served).toMatchObject({ value: nb('12.6 KB'), context: { key: 'overview.servedRequests', params: { count: 1, value: '1' } } })
    expect(tiles.origin).toMatchObject({ value: nb('11.3 KB'), context: { key: 'overview.originRequestsTotal', params: { count: 23, value: '23' } } })
    expect(tiles.latency).toMatchObject({ value: nb('115 ms'), context: { key: 'overview.noHitsYet' } })
  })

  it('keeps the one tile-specific reason visible and the rest measured', () => {
    expect(tiles['time-saved']).toMatchObject({ value: PLACEHOLDER, availability: 'unavailable', reason: null, context: { key: 'overview.timeSavedInsufficient' } })
    expect(tiles.errors).toMatchObject({ value: '0', tone: null, context: { key: 'overview.errorsSmallSample', params: { count: 1, value: '1' } } })
    expect(tiles['cache-usage']).toMatchObject({ value: '<1%', context: nb('11.6 KB / 222 GB'), tone: null })
  })

  it('marks values as measured since the data start, with no delta and no spark', () => {
    expect(tiles.served).toMatchObject({ availability: 'partial', notice: 'data-start' })
    expect(tiles.origin).toMatchObject({ availability: 'partial', notice: 'data-start', mark: null })
    expect(Object.values(tiles).every(tile => tile.delta === null)).toBe(true)
  })
})

describe('buildKpiBand: empty period and sample gates', () => {
  it('shows measured zeros in an empty period and placeholders without context', () => {
    const tiles = band({ overview: overview(period({ upstream_requests: 2, upstream_bytes: 300 }), busyPrev) })
    expect([tiles.cache.value, tiles.served.value, tiles.errors.value]).toEqual([nb('0 B'), nb('0 B'), '0'])
    expect([tiles.cache.availability, tiles.served.availability, tiles.errors.availability]).toEqual(['zero', 'zero', 'zero'])
    for (const id of ['hit-rate', 'latency', 'time-saved'] as const) {
      expect(tiles[id]).toMatchObject({ value: PLACEHOLDER, context: null, reason: { key: 'overview.emptyPeriod' }, notice: 'empty-period' })
    }
    expect([tiles.cache.context, tiles.served.context, tiles.errors.context]).toEqual([null, null, null])
    // Background fetches happen without client requests, so the fetch count stays.
    expect(tiles.origin.context).toEqual({ key: 'overview.originRequestsTotal', params: { count: 2, value: '2' } })
    expect(Object.values(tiles).every(tile => tile.delta === null)).toBe(true)
  })

  it('switches from counts to ratios at exactly 20 requests', () => {
    const at = (requests: number, hits: number) => band({ overview: overview(period({ total_requests: requests, hit_requests: hits, miss_requests: requests - hits })) })
    expect(at(19, 18)['hit-rate']).toMatchObject({ value: nb('18 / 19'), mark: null })
    expect(at(19, 18).errors.context).toMatchObject({ key: 'overview.errorsSmallSample' })
    expect(at(20, 18)['hit-rate']).toMatchObject({ value: '90.0%', mark: { kind: 'share', ratio: 0.9 } })
    expect(at(20, 18).errors.context).toEqual({ key: 'overview.errorRate', params: { percent: '0%' } })
    expect(at(20, 0)['hit-rate']).toMatchObject({ value: '0%', availability: 'zero', notice: 'zero-hits' })
  })

  it('withholds every delta without a comparable previous period', () => {
    const noDelta = (prev: DashboardPeriod | undefined, range: Overview['range'] = { key: '24h', start: iso(NOW - DAY), end: iso(NOW) }) => (
      Object.values(band({ overview: overview(busyWindow, prev, { range }) })).every(tile => tile.delta === null)
    )
    expect(noDelta(undefined)).toBe(true)
    expect(noDelta(period())).toBe(true)
    expect(noDelta(period({ total_requests: 19, hit_requests: 19, bytes_served: GB }))).toBe(true)
    expect(noDelta(busyPrev, { key: 'all', start: iso(NOW - 400 * DAY), end: iso(NOW) })).toBe(true)
    expect(noDelta(busyPrev)).toBe(false)
  })

  it('needs 20 fetch samples on both sides for the fetch-time delta', () => {
    const prev = { ...busyPrev, miss_requests: 19 }
    const tiles = band({ overview: overview(busyWindow, prev) })
    expect(tiles.latency.delta).toBeNull()
    expect(tiles['time-saved'].delta).toBeNull()
    expect(tiles.served.delta).not.toBeNull()
  })

  it('withholds origin-derived deltas when the previous period predates the data start', () => {
    const tiles = band({ overview: overview(busyWindow, { ...busyPrev, saved_bytes: null }, { sinceMs: NOW - 1.5 * DAY }) })
    expect(tiles.cache.delta).toBeNull()
    expect(tiles.origin.delta).toBeNull()
    expect(tiles.served.delta?.text).toBe('↓7%')
    expect(tiles.served.availability).toBe('measured')
  })
})

describe('buildKpiBand: availability, tones and edges', () => {
  it('uses the placeholder for unmeasured upstream traffic and a missing payload, never a zero', () => {
    const unmetered = band({ overview: overview({ ...busyWindow, saved_bytes: null }, busyPrev, { sinceMs: null }) })
    expect(unmetered.cache).toMatchObject({ value: PLACEHOLDER, availability: 'unavailable', reason: { key: 'overview.originNotCollected' }, delta: null })
    expect(unmetered.origin).toMatchObject({ value: PLACEHOLDER, reason: { key: 'overview.originNotCollected' }, delta: null, mark: null })
    expect(unmetered.served.delta?.text).toBe('↓7%')
    const missing = band({})
    for (const id of KPI_ORDER.slice(0, 7)) {
      expect(missing[id]).toMatchObject({ value: PLACEHOLDER, availability: 'unavailable', reason: { key: 'overview.statisticsUnavailable' } })
    }
    expect(missing['cache-usage']).toMatchObject({ value: PLACEHOLDER, reason: { key: 'overview.resourcesUnavailable' } })
  })

  it('colours hit-rate and fetch-time deltas only from the dead band', () => {
    const rate = (hits: number, prevHits: number) => band({
      overview: overview({ ...busyWindow, total_requests: 1000, hit_requests: hits, miss_requests: 1000 - hits },
        { ...busyPrev, total_requests: 1000, hit_requests: prevHits, miss_requests: 1000 - prevHits }),
    })['hit-rate'].delta
    expect(rate(900, 910)).toMatchObject({ text: nb('↓1.0 pp'), tone: 'bad', yieldsFirst: false })
    expect(rate(900, 909)).toMatchObject({ text: nb('↓0.9 pp'), tone: 'neutral', yieldsFirst: true })
    expect(rate(920, 910)?.tone).toBe('good')
    expect(rate(910, 910)).toMatchObject({ direction: 'flat', text: '', sentence: { key: 'overview.deltaFlatSr', params: { range: { key: 'overview.prevRange.24h' } } } })
    const latency = (ms: number) => band({ overview: overview({ ...busyWindow, avg_miss_latency_ms: ms }, { ...busyPrev, avg_miss_latency_ms: 400 }) }).latency.delta
    expect(latency(440)).toMatchObject({ text: '↑10%', tone: 'bad' })
    expect(latency(436)).toMatchObject({ text: '↑9%', tone: 'neutral' })
    expect(latency(360)?.tone).toBe('good')
  })

  it('tones failures by tier and colours their delta by the rate move', () => {
    const trouble = band({
      overview: overview({ ...busyWindow, total_requests: 47_601, errors: 1_675 }, { ...busyPrev, errors: 5 }),
    }).errors
    expect(trouble).toMatchObject({ value: '1,675', tone: 'danger', context: { key: 'overview.errorRate', params: { percent: '3.5%' } } })
    expect(trouble.delta).toMatchObject({ text: '↑1,670', tone: 'bad' })
    expect(band({ overview: overview({ ...busyWindow, errors: 49 }) }).errors.tone).toBe('warning')
  })

  it('compacts a huge failure count and keeps the full value', () => {
    const huge = band({ overview: overview({ ...busyWindow, total_requests: 90_000_000, errors: 1_308_939, bytes_served: 3 * 1024 ** 5 }) })
    expect(huge.errors).toMatchObject({ value: '1.31M', fullValue: '1,308,939' })
    expect(huge.served.value).toBe(nb('3.0 PB'))
  })

  it('mirrors the B2 cache item on tile 8 and states a quota-less cache in bytes', () => {
    const full = runtime({ logical_bytes: 384 * GB })
    expect(band({ runtime: full, problems: [{ code: 'cache' }] })['cache-usage']).toMatchObject({ value: '96%', tone: 'warning' })
    expect(band({ runtime: full, problems: [] })['cache-usage'].tone).toBeNull()
    expect(band({ runtime: full })['cache-usage'].tone).toBe('warning')
    expect(band({ runtime: runtime({ quota_bytes: null }) })['cache-usage']).toMatchObject({
      value: nb('244 GB'), context: { key: 'overview.noQuotaShort' }, mark: null, intent: 'snapshot',
    })
    expect(band({ runtime: runtime({ quota_bytes: 0, storage_type: 's3' }) })['cache-usage'].context).toEqual({ key: 'overview.s3NoQuotaShort' })
    expect(band({ runtime: runtime({ entries: null, packages: null, logical_bytes: 0 }) })['cache-usage']).toMatchObject({
      value: PLACEHOLDER, reason: { key: 'overview.cacheInventoryUnavailable' },
    })
    // A reconciled inventory knows its bytes before its package count.
    expect(band({ runtime: runtime({ packages: null }) })['cache-usage']).toMatchObject({ value: '61%', availability: 'measured' })
    expect(band({ runtime: runtime({ logical_bytes: 500 * GB }) })['cache-usage'].mark).toMatchObject({ ratio: 1 })
  })

  it('draws the saved and upstream sparks from three non-zero buckets of a metered period', () => {
    const bucket = (index: number, hits: number, upstream: number): ActivityBucket => ({
      start: index, dataStart: index, end: index + 1, requests: hits + 1, hits, misses: 1,
      bytesHit: hits * 100, bytesMiss: 50, bytesUpstream: upstream, errors: 0,
    })
    const sparkBuckets = [bucket(0, 2, 10), bucket(1, 0, 20), bucket(2, 3, 30), bucket(3, 1, 40)]
    const tiles = band({ overview: overview(busyWindow, busyPrev), sparkBuckets })
    expect(tiles.cache.mark).toEqual({ kind: 'spark', series: 'hit', values: [240, 0, 320, 110] })
    expect(tiles.origin.mark).toEqual({ kind: 'spark', series: 'fetched', values: [10, 20, 30, 40] })
    expect(tiles.served.mark).toBeNull()
    const thin = band({ overview: overview(busyWindow, busyPrev), sparkBuckets: sparkBuckets.slice(0, 2) })
    expect([thin.cache.mark, thin.origin.mark]).toEqual([null, null])
  })
})

describe('dataScope (R-ENC-19, R-ENC-22)', () => {
  const at = (sinceMs: number | null, key: Overview['range']['key'] = '24h') => dataScope(overview(period(), undefined, {
    sinceMs, range: { key, start: iso(NOW - DAY), end: iso(NOW) },
  }))

  it('names the data start only when it is later than the range start', () => {
    expect(at(NOW - 2 * DAY)).toEqual({ measured: true, dataSince: null, prevMetered: true })
    expect(at(NOW - 1.5 * DAY)).toEqual({ measured: true, dataSince: null, prevMetered: false })
    expect(at(NOW - DAY)).toEqual({ measured: true, dataSince: null, prevMetered: false })
    expect(at(NOW - 0.5 * DAY)).toEqual({ measured: true, dataSince: iso(NOW - 0.5 * DAY), prevMetered: false })
  })

  it('never names it for all time or without metering', () => {
    expect(at(NOW - 0.5 * DAY, 'all').dataSince).toBeNull()
    expect(at(null)).toEqual({ measured: false, dataSince: null, prevMetered: false })
    expect(dataScope(undefined)).toEqual({ measured: false, dataSince: null, prevMetered: false })
  })
})

describe('page-wide reasons are said once (R-STATE-3, R-KPI-5)', () => {
  const PAGE_WIDE = ['overview.emptyPeriod', 'overview.dataSince', 'overview.allTimeSince', 'overview.originPartialShort', 'overview.noSamples']
  const contextKeys = (tiles: Record<KpiTileId, KpiTile>) => Object.values(tiles)
    .map(tile => (typeof tile.context === 'object' && tile.context ? tile.context.key : null))
    .filter((key): key is string => key !== null)

  it('keeps every page-wide statement out of the visible tile context', () => {
    const sparse = band({ overview: overview(sparseWindow, period(), { sinceMs: NOW - DAY / 3 }), runtime: runtime() })
    const empty = band({ overview: overview(period(), busyPrev, { sinceMs: NOW - DAY / 3 }), runtime: runtime() })
    for (const tiles of [sparse, empty]) {
      expect(contextKeys(tiles).filter(key => PAGE_WIDE.includes(key))).toEqual([])
    }
    // The tiles still point at the notice that explains them.
    expect(Object.values(empty).filter(tile => tile.notice === 'empty-period')).toHaveLength(7)
    expect(sparse.served.notice).toBe('data-start')
  })
})
