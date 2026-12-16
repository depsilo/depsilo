import type { UpstreamItem } from '@/components/UpstreamCard'
import type { StatsLatencyPoint, StatsUpstream } from '@/lib/adminApi.types'
import { LANGUAGES } from '@/lib/ecosystemData'

/**
 * One public upstream with its probe history as heartbeat beats: a bucket
 * that served no request is left out, a failed one is -1 (drawn as down).
 */
export function toUpstreamItem(upstream: StatsUpstream, series: StatsLatencyPoint[] | undefined, locale: string): UpstreamItem {
  const answered = (series ?? []).filter(point => point.requests > 0)
  return {
    id: upstream.id,
    name: upstream.name,
    adapter: upstream.adapter,
    url: upstream.url,
    healthy: upstream.healthy,
    avg_latency_ms: upstream.avg_latency_ms,
    success_rate: upstream.success_rate,
    // Nothing has measured an unobserved upstream: it reads "not yet
    // observed", not healthy with a zero latency.
    has_observations: upstream.has_observations,
    // The member an ecosystem uses now, or a standby beside it.
    inUse: upstream.in_use,
    beats: answered.length > 0 ? answered.map(point => (point.healthy ? point.latency_ms : -1)) : undefined,
    beatLabels: answered.map(point => new Date(point.time).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })),
  }
}

// adapter → searchable aliases (ecosystem id and display name), so "python"
// finds the pypi group and "node" finds npm; from the Quick Start catalog.
const ADAPTER_ALIASES: Record<string, string> = {}
for (const language of LANGUAGES) {
  ADAPTER_ALIASES[language.iconAdapter] = `${ADAPTER_ALIASES[language.iconAdapter] ?? ''} ${language.id} ${language.name}`.toLowerCase()
}

/** Whether a lower-cased query names the upstream's ecosystem, name or address. */
export function matchesUpstreamQuery(upstream: UpstreamItem, query: string): boolean {
  return (
    upstream.adapter.toLowerCase().includes(query)
    || (ADAPTER_ALIASES[upstream.adapter] ?? '').includes(query)
    || upstream.name.toLowerCase().includes(query)
    || (upstream.url ?? '').toLowerCase().includes(query)
  )
}

/** A long query cut to 48 characters for the no-match sentence. */
export function summarizeQuery(value: string, maxLength = 48): string {
  const characters = Array.from(value)
  return characters.length <= maxLength ? value : `${characters.slice(0, maxLength - 1).join('')}…`
}
