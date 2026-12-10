import type { StatsResponse } from '@/lib/adminApi.types'

/**
 * The ecosystems this instance serves, by adapter name, or undefined while
 * the public stats are missing or come from a server that does not report
 * them; then nothing is labelled as not served.
 */
export function servedEcosystems(stats: Pick<StatsResponse, 'ecosystems'> | undefined): ReadonlySet<string> | undefined {
  return stats?.ecosystems ? new Set(stats.ecosystems) : undefined
}
