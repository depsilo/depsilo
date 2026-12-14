import type { AdminUpstream, DashboardUpstream } from '../../src/lib/adminApi.types'

/**
 * The built-in Upstreams of a default install (13 ecosystems, 28 sources) for
 * Overview scenarios: `adapter/name`, preferred source first in each pair.
 */
const BUILTIN = [
  'pypi/tuna', 'pypi/official', 'apt/tuna', 'apt/aliyun', 'apt/debian', 'apt/ubuntu', 'apt/ubuntu-ports',
  'npm/npmmirror', 'npm/official', 'go/goproxy-cn', 'go/official', 'cargo/rsproxy', 'cargo/crates-io',
  'maven/aliyun', 'maven/central', 'rubygems/tuna', 'rubygems/rubygems', 'composer/aliyun', 'composer/packagist',
  'nuget/nuget', 'conda/tuna', 'conda/official', 'cran/tuna', 'cran/cloud-r', 'alpine/tuna', 'alpine/official',
  'huggingface/hf-mirror', 'huggingface/official',
]

/** The source each ecosystem uses (in_use); every other one is a healthy standby. */
const IN_USE = new Set([
  'pypi/tuna', 'apt/aliyun', 'npm/npmmirror', 'go/goproxy-cn', 'cargo/rsproxy', 'maven/aliyun', 'rubygems/tuna',
  'composer/aliyun', 'nuget/nuget', 'conda/tuna', 'cran/tuna', 'alpine/tuna', 'huggingface/hf-mirror',
])

/** Per-source overrides, keyed `adapter/name`. */
export type FleetFaults = Record<string, { healthy?: boolean; latencyMs?: number }>

/** The health snapshot (dashboard `upstreams`) and the Upstream list, from one table. */
export function overviewFleet(faults: FleetFaults = {}, checkedAt = '2026-10-02T07:59:50Z') {
  const health: DashboardUpstream[] = []
  const list: AdminUpstream[] = []
  BUILTIN.forEach((key, index) => {
    const id = index + 1
    const [adapter, name] = key.split('/')
    const fault = faults[key] ?? {}
    const healthy = fault.healthy ?? true
    const latency = fault.latencyMs ?? 40 + ((id * 137) % 380)
    const inUse = IN_USE.has(key)
    const successRate = healthy ? 1 : 0
    health.push({ id, name, adapter, healthy, avg_latency_ms: latency, success_rate: successRate, in_use: inUse })
    list.push({
      id, adapter_type: adapter, name, url: `https://${name}.example.test/${adapter}`, proxy: '', priority: 10,
      probe_mode: 'active', probe_interval: '30s', via: '', healthy, avg_latency_ms: latency, success_rate: successRate,
      repos: [], forward_credentials: false, builtin: true, official: name === 'official',
      in_use: inUse, last_checked_at: checkedAt, has_observations: true, runtime_sample_count: 40 + id,
      worker_running: true, proxy_source: '', last_failure: null,
      created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z',
    } as AdminUpstream)
  })
  return { health, list }
}
