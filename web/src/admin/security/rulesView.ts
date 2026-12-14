import type { EcosystemCount, RuleRecord, RuleTestCandidate, RuleTestMatchLevels, RuleTestSpecificity } from '@/lib/adminApi.types'

const MATCH_LEVEL_TRANSLATION_KEYS: Record<keyof RuleTestMatchLevels, Record<string, string>> = {
  ecosystem: { exact: 'rules.levelEcosystemExact', wildcard: 'rules.levelWildcard' },
  package: { exact: 'rules.levelPackageExact', prefix: 'rules.levelPackagePrefix', wildcard: 'rules.levelWildcard' },
  version: { exact: 'rules.levelVersionExact', range: 'rules.levelVersionRange', wildcard: 'rules.levelWildcard' },
}

export const PRECEDENCE_TRANSLATION_KEYS: Record<string, string> = {
  default_allow: 'rules.precedenceDefaultAllow',
  only_matching_rule: 'rules.precedenceOnlyMatching',
  priority: 'rules.precedencePriority',
  ecosystem_specificity: 'rules.precedenceEcosystem',
  package_specificity: 'rules.precedencePackage',
  version_specificity: 'rules.precedenceVersion',
  deny_tie_break: 'rules.precedenceDeny',
  id_tie_break: 'rules.precedenceID',
  policy_fallback_deny: 'rules.precedenceFallbackDeny',
  stable_order: 'rules.precedenceStableOrder',
}

/** A rule's selector as the API spells it: `ecosystem/package@version`. */
export function ruleSelector(rule: Pick<RuleRecord, 'ecosystem' | 'package_name' | 'version'> | null | undefined): string {
  if (!rule) return ''
  return `${rule.ecosystem}/${rule.package_name}@${rule.version}`
}

export function matchLevelLabel(translate: (key: string) => string, dimension: keyof RuleTestMatchLevels, value: string | undefined): string {
  if (!value) return '—'
  return translate(MATCH_LEVEL_TRANSLATION_KEYS[dimension][value] ?? value)
}

/** The ranking tuple as short tokens (P0 · E1 · K2 · V1 · A1 · #7). */
export function specificityParts(specificity: RuleTestSpecificity | number | undefined): string[] {
  if (typeof specificity === 'number') return [`${specificity}`]
  if (!specificity) return []
  return [
    `P${specificity.priority}`,
    `E${specificity.ecosystem}`,
    `K${specificity.package}`,
    `V${specificity.version}`,
    `A${specificity.action}`,
    `#${specificity.id}`,
  ]
}

export function candidateAction(candidate: RuleTestCandidate): 'allow' | 'deny' {
  return candidate.rule.action === 'allow' ? 'allow' : 'deny'
}

/** `ecosystem` is the URL's comma list (`pypi,*`); empty keeps every ecosystem. */
export interface RuleFilters { search: string; ecosystem: string; action: string }

type FilterableRule = Pick<RuleRecord, 'ecosystem' | 'action' | 'package_name' | 'reason' | 'version'>

/** The selected ecosystems of a filter set (`*` is the wildcard rules' own value). */
export function ruleEcosystems(filters: RuleFilters): string[] {
  return filters.ecosystem ? filters.ecosystem.split(',').filter(Boolean) : []
}

function matchesSearchAndAction(rule: FilterableRule, filters: RuleFilters): boolean {
  const needle = filters.search.trim().toLowerCase()
  return (!filters.action || rule.action === filters.action)
    && (!needle || [rule.package_name, rule.reason, rule.version].some(value => value.toLowerCase().includes(needle)))
}

/** The rules a filter set keeps: any chosen ecosystem, exact action, search over package, reason and version. */
export function filterRules<R extends FilterableRule>(rules: readonly R[], filters: RuleFilters): R[] {
  const ecosystems = ruleEcosystems(filters)
  return rules.filter(rule => (ecosystems.length === 0 || ecosystems.includes(rule.ecosystem)) && matchesSearchAndAction(rule, filters))
}

/** Per-ecosystem counts under the search and action filters, most rules first (the ecosystem chips). */
export function ruleEcosystemCounts(rules: readonly FilterableRule[], filters: RuleFilters): EcosystemCount[] {
  const counts = new Map<string, number>()
  for (const rule of rules) {
    if (matchesSearchAndAction(rule, filters)) counts.set(rule.ecosystem, (counts.get(rule.ecosystem) ?? 0) + 1)
  }
  return [...counts].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
}
