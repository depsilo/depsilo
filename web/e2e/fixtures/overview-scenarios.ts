import type {
  AccessLog, DashboardBreakdownResponse, DashboardResponse, DashboardTrendPoint, NowResponse, RuntimeResponse,
} from '../../src/lib/adminApi.types'
import { adminApiDefaults, type AdminApiOverrides } from './admin-api'
import { overviewFleet, type FleetFaults } from './overview-fleet'

/** The page clock of every scenario (the end of the default 30-day range, minus 16 hours). */
export const OVERVIEW_NOW = Date.parse('2026-10-02T08:00:00Z')
const nowSec = OVERVIEW_NOW / 1000
const MB = 1024 ** 2
const dashboard = adminApiDefaults['GET /api/v1/admin/dashboard'] as DashboardResponse
const runtime = adminApiDefaults['GET /api/v1/admin/runtime'] as RuntimeResponse
const used = { state: 'used' as const, first_successful_request_at: '2026-09-01T00:00:00Z' }

/** 30 days in 2-hour buckets with an office-hours rhythm: 1,200 requests, 8% fetched. */
function busyPoints(errorsEvery = 0): DashboardTrendPoint[] {
  const last = Math.floor(nowSec / 7200) * 7200
  return Array.from({ length: 360 }, (_, index) => {
    const bucket = last - (359 - index) * 7200
    const hour = new Date(bucket * 1000).getUTCHours()
    const requests = hour >= 1 && hour <= 10 ? 5 + (index % 4) : index % 3 === 0 ? 1 : 0
    const misses = requests > 3 ? 1 : 0
    const errors = errorsEvery > 0 && requests > 0 && index % errorsEvery === 0 ? 1 : 0
    return {
      bucket, requests, hits: requests - misses, misses, hit_rate: requests ? (requests - misses) / requests : 0,
      bytes_served: requests * 600_000, bytes_hit: (requests - misses) * 600_000, bytes_miss: misses * 600_000,
      upstream_requests: misses, upstream_bytes: misses * 640_000, sum_latency_ms: requests * 30, avg_latency_ms: requests ? 30 : 0, errors,
    }
  })
}

function log(id: number, secondsAgo: number, patch: Partial<AccessLog>): AccessLog {
  return {
    id, adapter_type: 'npm', method: 'GET', cache_key: `npm/pkg-${id}`, package_name: `pkg-${id}`, version: '1.0.0',
    hit: true, cache_result: 'hit', upstream: '', latency_ms: 4, status_code: 200, client_ip: '10.0.0.8',
    bytes_sent: 2 * MB, upstream_requests: 0, upstream_bytes: 0, created_at: new Date((nowSec - secondsAgo) * 1000).toISOString(),
    ...patch,
  }
}

const ECOS: [string, string, number, number][] = [
  ['npm', 'npmmirror', 380, 24], ['pypi', 'tuna', 300, 30], ['apt', 'aliyun', 190, 14], ['go', 'goproxy-cn', 120, 10],
  ['maven', 'aliyun', 90, 8], ['cargo', 'rsproxy', 60, 6], ['huggingface', 'hf-mirror', 40, 8], ['conda', 'tuna', 20, 4],
]

function breakdown(rows = ECOS): DashboardBreakdownResponse {
  return {
    range: dashboard.range!,
    by_ecosystem: rows.map(([ecosystem, , requests, misses]) => ({
      ecosystem, hit_requests: requests - misses, miss_requests: misses, hit_bytes: (requests - misses) * MB, miss_bytes: misses * MB,
      avg_hit_latency_ms: 5, avg_miss_latency_ms: 300,
    })),
    by_upstream: rows.map(([ecosystem, upstream, , misses]) => ({
      ecosystem, upstream, upstream_requests: misses, upstream_bytes: misses * 1.1 * MB, miss_requests: misses, miss_bytes: misses * MB, avg_miss_latency_ms: 300,
    })),
    top_packages: rows.map(([ecosystem], index) => ({
      ecosystem, package_name: `${ecosystem}-package-${index + 1}`, requests: 40 - index * 3, total_bytes: (90 - index * 9) * MB, hit_bytes: (80 - index * 9) * MB,
    })),
    top_packages_grain: 'utc_day',
  }
}

function now(patch: Partial<NowResponse> = {}): NowResponse {
  const minute = Math.floor(nowSec / 60) * 60
  return {
    status: 'healthy', uptime_seconds: 12 * 86_400, now_unix: nowSec, version: 'dev',
    rate: {
      requests_per_min: 42, has_data: true, measured: true, window_seconds: 60, service_requests_per_sec: 0.7,
      service_bytes_per_sec: 2.9 * MB, origin_requests_per_sec: 0.1, origin_bytes_per_sec: 412 * 1024,
    },
    upstreams: { healthy: 28, total: 28 },
    sparkline: Array.from({ length: 30 }, (_, index) => ({ t: minute - index * 60, requests: 20 + (index % 7) * 6, hits: 18 })),
    last_activity: { seconds_ago: 1, adapter_type: 'npm', hit: true, package_name: 'typescript' },
    ...patch,
  }
}

function scenario(faults: FleetFaults, patch: { window?: Partial<DashboardResponse['window']>; dashboard?: Partial<DashboardResponse> } = {}) {
  const { health, list } = overviewFleet(faults)
  return {
    'GET /api/v1/admin/dashboard': { ...dashboard, usage: used, upstreams: health, window: { ...dashboard.window, ...patch.window }, ...patch.dashboard },
    'GET /api/v1/admin/upstreams': { items: list, total: list.length },
    'GET /api/v1/now': now({ upstreams: { healthy: health.filter(row => row.healthy).length, total: health.length } }),
    'GET /api/v1/admin/dashboard/breakdown': breakdown(),
    'GET /api/v1/admin/logs': {
      items: Array.from({ length: 8 }, (_, index) => log(index + 1, index * 7 + 1, index === 2 ? { cache_result: 'miss', hit: false, upstream: 'npmmirror', latency_ms: 212 } : {})),
      total: 1200, page: 1, page_size: 8, ecosystems: null,
    },
  } satisfies AdminApiOverrides
}

function troubleDistribution(total: number) {
  const base = adminApiDefaults['GET /api/v1/admin/cache/distribution'] as { total_size: number; by_type: { type: string; size: number; file_count: number }[] }
  const scale = total / base.total_size
  const byType = base.by_type.map(row => ({ ...row, size: Math.round(row.size * scale) }))
  byType[0].size += total - byType.reduce((sum, row) => sum + row.size, 0)
  return { ...base, total_size: total, usage_percent: 96, by_type: byType }
}

export type OverviewScenario = 'busy' | 'sparse' | 'trouble' | 'crowded'

/** Mock overrides for one Overview state of spec §8 (light on data, deterministic). */
export function overviewScenario(name: OverviewScenario): AdminApiOverrides {
  // Busy is healthy: no failure in the period, so nothing on the page is toned.
  if (name === 'busy') return { ...scenario({}, { window: { errors: 0 } }), 'GET /api/v1/admin/dashboard/trends': { points: busyPoints() } }
  if (name === 'crowded') return crowded()
  if (name === 'trouble') {
    const base = scenario({ 'npm/npmmirror': { healthy: false }, 'npm/official': { healthy: false }, 'pypi/tuna': { latencyMs: 2_400 } }, {
      window: { errors: 60 }, dashboard: { cache_usage_percent: 96, cache_lru_threshold_percent: 90 },
    })
    return {
      ...base,
      'GET /api/v1/admin/dashboard/trends': { points: busyPoints(5) },
      'GET /api/v1/admin/runtime': { ...runtime, cache: { ...runtime.cache, logical_bytes: Math.round(0.96 * (runtime.cache.quota_bytes ?? 0)) } },
      // The composition agrees with that inventory: the same objects, 96% of the quota.
      'GET /api/v1/admin/cache/distribution': troubleDistribution(Math.round(0.96 * (runtime.cache.quota_bytes ?? 0))),
    }
  }
  const one = { total_requests: 1, hit_count: 0, miss_count: 1, hit_requests: 0, miss_requests: 1, hit_rate: 0, bytes_served: 2 * MB, hit_bytes: 0, miss_bytes: 2 * MB }
  const base = scenario({}, { window: { ...one, upstream_requests: 1, upstream_bytes: 2 * MB, saved_bytes: 0, errors: 0, time_saved_ms: 0, avg_hit_latency_ms: 0 } })
  return {
    ...base,
    'GET /api/v1/admin/dashboard/breakdown': breakdown(ECOS.slice(1, 2).map(([e, u]) => [e, u, 1, 1])),
    // One fetched request four buckets ago; every other bucket is empty.
    'GET /api/v1/admin/dashboard/trends': {
      points: busyPoints().map((point, index) => ({
        ...point, requests: index === 355 ? 1 : 0, hits: 0, misses: index === 355 ? 1 : 0, hit_rate: 0,
        bytes_served: index === 355 ? 2 * MB : 0, bytes_hit: 0, bytes_miss: index === 355 ? 2 * MB : 0,
        upstream_requests: index === 355 ? 1 : 0, upstream_bytes: index === 355 ? 2 * MB : 0, sum_latency_ms: 0, avg_latency_ms: 0, errors: 0,
      })),
    },
    'GET /api/v1/now': now({ rate: { ...now().rate, requests_per_min: 0, has_data: false }, sparkline: [], last_activity: { seconds_ago: 7_000, adapter_type: 'pypi', hit: false, package_name: 'numpy' } }),
    'GET /api/v1/admin/logs': { items: [log(1, 7_000, { adapter_type: 'pypi', package_name: 'numpy', cache_result: 'miss', hit: false, upstream: 'tuna', latency_ms: 388 })], total: 1, page: 1, page_size: 8, ecosystems: null },
  }
}

const WARN_ECOSYSTEMS = ['npm', 'pypi', 'go', 'maven', 'nuget']

/**
 * Trouble plus every other kind of open problem, so B2 hides items at every
 * width: a stale rule snapshot, a nearly full disk, two public networks, open
 * suggestions, and a warn-mode malicious-package list failing for five
 * ecosystems (its ecosystem list is bounded: three names, then the count).
 */
function crowded(): AdminApiOverrides {
  const base = overviewScenario('trouble')
  const troubleDashboard = base['GET /api/v1/admin/dashboard'] as DashboardResponse
  const troubleRuntime = base['GET /api/v1/admin/runtime'] as RuntimeResponse
  const seen = new Date(OVERVIEW_NOW - 600_000).toISOString()
  return {
    ...base,
    'GET /api/v1/admin/dashboard': {
      ...troubleDashboard,
      public_clients: {
        networks: [
          { network: '203.0.113.0/24', first_seen_at: seen, last_seen_at: seen, requests: 1_284, routes: ['package'] },
          { network: '2001:db8:aa::/48', first_seen_at: seen, last_seen_at: seen, requests: 37, routes: ['package'] },
        ],
        other: null, acknowledgement: null,
      },
    },
    'GET /api/v1/admin/runtime': { ...troubleRuntime, disk: { ...troubleRuntime.disk, total_bytes: 100 * 1024 ** 3, free_bytes: 6 * 1024 ** 3 } },
    'GET /api/v1/admin/policy/status': {
      status: 'degraded', degraded: true, using_stale_snapshot: true, snapshot_loaded_at: new Date(OVERVIEW_NOW - 3 * 3_600_000).toISOString(),
      snapshot_age_seconds: 3 * 3_600, refresh_failures: 12, on_load_error: 'use_stale_then_allow',
    },
    'GET /api/v1/admin/security/suggestions': { items: [], total: 7, page: 1 },
    'GET /api/v1/admin/capabilities/summary': {
      version: 'dev', commit: 'unknown', build_date: 'unknown',
      capabilities: WARN_ECOSYSTEMS.map(ecosystem => ({
        name: 'malicious_blocklist', ecosystem, support: 'supported', mode: 'warn', data_status: 'error', last_success_at: seen,
      })),
    },
  }
}
