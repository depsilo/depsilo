import { describe, expect, it } from 'vitest'

import type { AccessLog, NowResponse } from '../src/lib/adminApi.types'
import { NBSP } from '../src/lib/numberFormat'
import { buildLiveRow, buildRecentRows, RECENT_SLOTS, recentSlots } from '../src/lib/overviewLive'

const nb = (text: string) => text.replaceAll(' ', NBSP)
const NOW_UNIX = 1_800_000_000

function now(rate: Partial<NowResponse['rate']> = {}, extra: Partial<NowResponse> = {}): NowResponse {
  return {
    status: 'healthy', uptime_seconds: 3600, now_unix: NOW_UNIX, version: '0.16.0',
    rate: {
      requests_per_min: 0, has_data: false, measured: true, window_seconds: 60, service_requests_per_sec: 0,
      service_bytes_per_sec: 0, origin_requests_per_sec: 0, origin_bytes_per_sec: 0, ...rate,
    },
    upstreams: {} as NowResponse['upstreams'],
    sparkline: [{ t: NOW_UNIX - 120, requests: 3, hits: 1 }],
    ...extra,
  } as NowResponse
}

function log(id: number, overrides: Partial<AccessLog> = {}): AccessLog {
  return {
    id, adapter_type: 'pypi', package_name: 'six', version: '1.16.0', cache_result: 'miss', upstream: 'tuna',
    latency_ms: 115, status_code: 200, bytes_sent: 12_902, created_at: '2026-12-13T03:40:00Z', ...overrides,
  } as AccessLog
}

describe('buildLiveRow (R-MOD-15)', () => {
  it('separates loading, unavailable and not collected', () => {
    expect(buildLiveRow({ pending: true, failed: false })).toEqual({ kind: 'loading' })
    expect(buildLiveRow({ pending: false, failed: true })).toEqual({ kind: 'unavailable', text: { key: 'overview.flowRateUnavailable' } })
    expect(buildLiveRow({ pending: false, failed: false })).toEqual({ kind: 'not-collected', text: { key: 'overview.notCollected' } })
    expect(buildLiveRow({ now: now({ measured: false }), pending: false, failed: false }).kind).toBe('not-collected')
  })

  it('states the idle row with the last activity as an age', () => {
    const idle = buildLiveRow({
      now: now({}, { last_activity: { seconds_ago: 420, adapter_type: 'pypi', hit: false, package_name: 'six' } }),
      pending: false, failed: false, nowMs: NOW_UNIX * 1000,
    })
    expect(idle).toMatchObject({
      kind: 'idle', ago: { key: 'now.minutesAgo', params: { count: 7 } }, ecosystem: 'pypi', packageName: 'six', outcome: 'miss',
    })
    expect(idle.kind === 'idle' && idle.spark).toHaveLength(30)
  })

  it('states rates per R-ENC-4 and R-ENC-9, keeping measured zeros and the empty spark slots', () => {
    const busy = buildLiveRow({
      now: now({ has_data: true, requests_per_min: 61, service_bytes_per_sec: 412 * 1024, origin_bytes_per_sec: 0 }),
      pending: false, failed: false,
    })
    expect(busy).toMatchObject({ kind: 'rates', requests: '61', downloads: nb('412 KB/s'), upstream: nb('0 B/s'), stale: false })
    expect(busy.kind === 'rates' && busy.spark[27]).toBe(3)
    const quiet = buildLiveRow({ now: now(), pending: false, failed: false })
    expect(quiet).toMatchObject({ kind: 'rates', requests: '0', downloads: nb('0 B/s') })
  })

  it('marks the last sample stale when its refresh failed (R-IA-10, today 上次采样)', () => {
    const rates = buildLiveRow({ now: now({ has_data: true, requests_per_min: 3 }), pending: false, failed: true })
    expect(rates).toMatchObject({ kind: 'rates', requests: '3.0', stale: true })
    const idle = buildLiveRow({
      now: now({}, { last_activity: { seconds_ago: 420, adapter_type: 'pypi', hit: true, package_name: 'six' } }),
      pending: false, failed: true, nowMs: NOW_UNIX * 1000,
    })
    expect(idle).toMatchObject({ kind: 'idle', outcome: 'hit', stale: true })
    // Without a sample there is nothing to call stale: the row says unavailable instead.
    expect(buildLiveRow({ pending: false, failed: true })).toEqual({ kind: 'unavailable', text: { key: 'overview.flowRateUnavailable' } })
  })
})

describe('recent rows (R-MOD-16, R-MOD-17, R-IA-11)', () => {
  const nowMs = Date.parse('2026-12-13T12:00:00Z')

  it('adds the status code to failed rows and the upstream to fetched rows only', () => {
    const rows = buildRecentRows([
      log(1),
      log(2, { cache_result: 'hit', upstream: 'tuna', latency_ms: 5 }),
      log(3, { status_code: 503 }),
      log(4, { status_code: 403 }),
      log(5, { package_name: '', version: '' }),
    ], { nowMs })
    expect(rows.map(row => [row.outcome, row.statusCode, row.upstream])).toEqual([
      ['miss', null, 'tuna'], ['hit', null, null], ['failed', 503, null], ['blocked', null, null], ['miss', null, 'tuna'],
    ])
    expect(rows[0]).toMatchObject({ name: 'six', version: '1.16.0', latency: nb('115 ms'), size: nb('12.6 KB'), dateTime: '2026-12-13T03:40:00Z' })
    expect(rows[4]).toMatchObject({ name: null, version: null })
    expect(rows[0].time).toMatch(/^\d{2}:\d{2}:\d{2}$|^\d{1,2}\/\d{1,2} \d{2}:\d{2}$/)
  })

  it('keeps eight slots, blank after the rows', () => {
    const rows = buildRecentRows(Array.from({ length: 12 }, (_, index) => log(index + 1)))
    expect(rows).toHaveLength(RECENT_SLOTS)
    expect(recentSlots(['only'])).toEqual(['only', null, null, null, null, null, null, null])
    expect(recentSlots([])).toHaveLength(8)
    expect(buildRecentRows(undefined)).toEqual([])
  })
})
