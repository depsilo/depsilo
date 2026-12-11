import type { StatsResponse } from '@/lib/adminApi.types'
import { languageAdapters, type Language } from './ecosystemData'

/**
 * The ecosystems this instance serves, by adapter name, or undefined while
 * the public stats are missing or come from a server that does not report
 * them; then nothing is labelled as not served.
 */
export function servedEcosystems(stats: Pick<StatsResponse, 'ecosystems'> | undefined): ReadonlySet<string> | undefined {
  return stats?.ecosystems ? new Set(stats.ecosystems) : undefined
}

/**
 * Why a guide says how to enable its ecosystem instead of showing commands:
 * the instance runs in isolated mode, or the ecosystem is Docker, Hugging
 * Face or Helm, which each have their own way to be enabled, or another one.
 */
export type NotServedReason = 'isolated' | 'docker' | 'huggingface' | 'helm' | 'other'

/** Why this instance does not serve the adapter; null when it does or the stats do not say. */
export function notServedReason(
  adapter: string,
  served: ReadonlySet<string> | undefined,
  isolated: boolean,
): NotServedReason | null {
  if (served === undefined || served.has(adapter)) return null
  if (isolated) return 'isolated'
  return adapter === 'docker' || adapter === 'huggingface' || adapter === 'helm' ? adapter : 'other'
}

/**
 * Whether this instance serves at least one of the language's managers; true
 * while the stats do not say. The catalog labels any other language as not
 * enabled.
 */
export function servesLanguage(language: Language, served: ReadonlySet<string> | undefined): boolean {
  return served === undefined || languageAdapters(language).some(adapter => served.has(adapter))
}

/**
 * Why this instance serves none of the language's managers; null when it
 * serves at least one or the stats do not say. The language's AI setup then
 * has nothing to hand to an agent: every route the agent would configure
 * answers 404 ECOSYSTEM_NOT_SERVED, or 503 in isolated mode.
 */
export function languageNotServedReason(
  language: Language,
  served: ReadonlySet<string> | undefined,
  isolated: boolean,
): NotServedReason | null {
  return servesLanguage(language, served) ? null : notServedReason(language.iconAdapter, served, isolated)
}
