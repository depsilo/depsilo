import { ecosystemCatalog, maliciousDatasetIds, type CatalogEcosystemId } from '@/lib/generated/ecosystemCatalog'

export type OperatorEcosystemId = CatalogEcosystemId

/**
 * Canonical Ecosystems shown to Operators in Admin filters and forms, in
 * display order.
 *
 * These are the 14 standard install surfaces plus Docker's separate OCI
 * surface. Internal adapter aliases such as `pip`, `goproxy`, and `crates`
 * intentionally do not cross this product-language seam.
 */
const operatorEcosystemLabels = {
  pypi: 'PyPI',
  apt: 'APT',
  npm: 'npm',
  go: 'Go',
  cargo: 'Cargo',
  maven: 'Maven',
  rubygems: 'RubyGems',
  composer: 'Composer',
  nuget: 'NuGet',
  conda: 'Conda',
  cran: 'CRAN',
  helm: 'Helm',
  alpine: 'Alpine',
  docker: 'Docker',
  huggingface: 'Hugging Face',
} satisfies Record<OperatorEcosystemId, string>

export const operatorEcosystems = Object.freeze(
  (Object.keys(operatorEcosystemLabels) as OperatorEcosystemId[]).map(id => ({ id, label: operatorEcosystemLabels[id] })),
)

// Internal adapter aliases the API can report, mapped to the Ecosystem an
// Operator knows them by.
const adapterAliases: Readonly<Record<string, OperatorEcosystemId>> = {
  pip: 'pypi',
  goproxy: 'go',
  crates: 'cargo',
}

/** Whether an id names a known Ecosystem or one of its adapter aliases. */
export function isKnownEcosystemId(id: string): boolean {
  return Object.hasOwn(adapterAliases, id) || operatorEcosystems.some(ecosystem => ecosystem.id === id)
}

/**
 * The product name for an adapter id ("pypi" → "PyPI", "crates" → "Cargo"),
 * falling back to the id for an adapter this build does not know. Tables and
 * cards show this instead of the uppercase adapter id.
 */
export function ecosystemLabel(adapter: string): string {
  const id = adapterAliases[adapter] ?? adapter
  return operatorEcosystems.find(ecosystem => ecosystem.id === id)?.label ?? adapter
}

export const standardUpstreamEcosystems = Object.freeze(
  operatorEcosystems.filter(ecosystem => ecosystem.id !== 'docker'),
)

const advisoryIds: ReadonlySet<string> = new Set(
  ecosystemCatalog.filter(ecosystem => ecosystem.advisories).map(ecosystem => ecosystem.id),
)

/** Ecosystems backed by the advisory scanner's OSV capability catalog. */
export const securityEcosystems = Object.freeze(
  operatorEcosystems.filter(ecosystem => advisoryIds.has(ecosystem.id)),
)

/** Ecosystems with end-to-end MAL dataset enforcement on artifact requests. */
export const maliciousBlocklistEcosystems = Object.freeze(
  maliciousDatasetIds.map(id => operatorEcosystems.find(ecosystem => ecosystem.id === id)!),
)

export type PackageRuleCapability = 'package-only' | 'exact' | 'range'

const packageRuleCapabilities: ReadonlyMap<string, PackageRuleCapability | null> = new Map(
  ecosystemCatalog.map(ecosystem => [ecosystem.id, ecosystem.ruleCapability]),
)

/** Ecosystems whose proxy request identity is safe enough for Package Rules. */
export const packageRuleEcosystems = Object.freeze(
  operatorEcosystems.filter(ecosystem => supportsPackageRules(ecosystem.id)),
)

export function packageRuleCapabilityFor(ecosystem: string): PackageRuleCapability | null {
  return packageRuleCapabilities.get(ecosystem) ?? null
}

export function supportsPackageRules(ecosystem: string): boolean {
  return packageRuleCapabilityFor(ecosystem) !== null
}

/** Whether real proxy requests expose a complete version for package rules. */
export function supportsPackageRuleVersions(ecosystem: string): boolean {
  const capability = packageRuleCapabilityFor(ecosystem)
  return capability === 'exact' || capability === 'range'
}

/** Whether package rules can safely express an ordered version comparison. */
export function supportsPackageRuleRanges(ecosystem: string): boolean {
  return packageRuleCapabilityFor(ecosystem) === 'range'
}
