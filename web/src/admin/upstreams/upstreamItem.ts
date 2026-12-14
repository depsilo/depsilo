import type { UpstreamItem } from '@/components/UpstreamCard'
import type { AdminUpstream } from '@/lib/adminApi.types'

/** An Admin Upstream in the shape the rows, groups and history read. */
export function toUpstreamItem(item: AdminUpstream): UpstreamItem {
  return {
    id: item.id,
    name: item.name,
    adapter: item.adapter_type,
    healthy: item.healthy,
    has_observations: item.has_observations,
    avg_latency_ms: item.avg_latency_ms,
    success_rate: item.success_rate,
    url: item.url,
    proxy: item.proxy,
    via: item.via,
    priority: item.priority,
    probeMode: item.probe_mode,
    probeInterval: item.probe_interval,
    lastCheckedAt: item.last_checked_at,
    workerRunning: item.worker_running,
    failure: item.last_failure,
    proxySource: item.proxy_source,
    inUse: item.in_use,
    builtin: item.builtin,
    official: item.official,
    forwardCredentials: item.forward_credentials,
    repos: item.repos,
  }
}
