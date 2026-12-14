import type { CapabilityFact } from '@/lib/adminApi.types'

/** Severities in their fixed reading order; anything the API adds later sorts after these. */
export const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'unknown'] as const

export function severityRank(severity: string): number {
  const index = (SEVERITY_ORDER as readonly string[]).indexOf(severity)
  return index === -1 ? SEVERITY_ORDER.length : index
}

export interface SeverityCount {
  severity: string
  count: number
}

/** Non-zero severities, most severe first (the severity readout's rows). */
export function severityRows(bySeverity: Record<string, number> | undefined): SeverityCount[] {
  return Object.entries(bySeverity ?? {})
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => ({ severity, count }))
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
}

/** The severity word's swatch token; an unknown severity reads as `unknown`. */
export function severityTone(severity: string): (typeof SEVERITY_ORDER)[number] {
  return (SEVERITY_ORDER as readonly string[]).includes(severity) ? severity as (typeof SEVERITY_ORDER)[number] : 'unknown'
}

const CAPABILITY_VALUE_KEYS: Record<string, string> = {
  safety_disabled: 'security.capabilitySafetyDisabled',
  supported: 'security.capabilitySupported',
  unsupported: 'security.capabilityUnsupported',
  off: 'security.capabilityOff',
  on: 'security.enabled',
  warn: 'security.capabilityWarn',
  block: 'security.capabilityBlock',
  source_bound: 'security.capabilitySourceBound',
  approximate: 'security.capabilityApproximate',
  observed: 'security.capabilityObserved',
  never_synced: 'security.capabilityNeverSynced',
  fresh: 'security.capabilityFresh',
  stale: 'security.capabilityStale',
  error: 'security.capabilityError',
  unknown: 'security.capabilityUnknown',
  alert_only: 'security.capabilityAlertOnly',
}

/** The i18n key of a capability fact's support, mode or data value; null for a raw value shown as is. */
export function capabilityValueKey(raw: string | undefined): string | null {
  return raw ? CAPABILITY_VALUE_KEYS[raw] ?? null : null
}

export const CAPABILITY_LABEL_KEYS: Record<string, string> = {
  proxy_cache: 'security.capability_proxy_cache',
  manual_rules: 'security.capability_manual_rules',
  malicious_blocklist: 'security.capability_malicious_blocklist',
  vulnerability_scanning: 'security.capability_vulnerability_scanning',
  minimum_release_age: 'security.capability_minimum_release_age',
  tamper_alerts: 'security.capability_tamper_alerts',
  policy_snapshot: 'security.capability_policy_snapshot',
}

/** How a fact's row is marked: on (supported and not off), a data problem, or off / unsupported. */
export type CapabilityState = 'on' | 'review' | 'off'

export function capabilityState(fact: CapabilityFact): CapabilityState {
  if (fact.data_status === 'error' || fact.data_status === 'stale') return 'review'
  if (fact.support !== 'supported' || fact.mode === 'off') return 'off'
  return 'on'
}

export interface CapabilityGroup {
  name: string
  facts: CapabilityFact[]
  /** Facts whose data failed or went stale: the panel's warning chip. */
  review: number
  /** Facts that are supported and switched on. */
  on: number
}

/** Facts grouped by capability in the order the API lists them, each with its counts. */
export function groupCapabilities(facts: readonly CapabilityFact[]): CapabilityGroup[] {
  const groups = new Map<string, CapabilityGroup>()
  for (const fact of facts) {
    const group = groups.get(fact.name) ?? { name: fact.name, facts: [], review: 0, on: 0 }
    group.facts.push(fact)
    const state = capabilityState(fact)
    if (state === 'review') group.review += 1
    else if (state === 'on') group.on += 1
    groups.set(fact.name, group)
  }
  return [...groups.values()]
}

/** The short word of a matrix cell: support first (不支持, 安全暂停), then the mode (未启用, 拦截, 仅提醒 …). */
export function capabilityCellWordKey(fact: CapabilityFact): string | null {
  if (fact.support === 'unsupported') return 'security.capabilityUnsupported'
  if (fact.support === 'safety_disabled') return 'security.capabilitySafetyDisabled'
  return capabilityValueKey(fact.mode)
}

/** The data status worth a second line in a cell; a fresh or unknown one says nothing new. */
export function capabilityDataNoteKey(fact: CapabilityFact): string | null {
  if (!fact.data_status || fact.data_status === 'fresh' || fact.data_status === 'unknown') return null
  return capabilityValueKey(fact.data_status)
}

export interface CapabilityColumn extends CapabilityGroup {
  /** Facts by ecosystem ('' for the capability's overall fact). */
  byEcosystem: Map<string, CapabilityFact>
}

export interface CapabilityMatrix {
  /** Capabilities in API order, each a column; the policy snapshot is left out. */
  columns: CapabilityColumn[]
  /** Ecosystems in first-seen order, each a row ('' is the overall row, first when present). */
  rows: string[]
  /** The policy snapshot's overall fact, shown in the scan panel instead. */
  snapshot: CapabilityFact | undefined
}

/** Facts as one matrix: rows = ecosystems, columns = capabilities (运行时能力状态). */
export function capabilityMatrix(facts: readonly CapabilityFact[]): CapabilityMatrix {
  const snapshot = facts.find(fact => fact.name === 'policy_snapshot')
  const columns = groupCapabilities(facts.filter(fact => fact.name !== 'policy_snapshot')).map(group => ({
    ...group,
    byEcosystem: new Map(group.facts.map(fact => [fact.ecosystem ?? '', fact] as const)),
  }))
  const seen = new Set<string>()
  for (const column of columns) for (const fact of column.facts) seen.add(fact.ecosystem ?? '')
  const rows = [...seen].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : 0))
  return { columns, rows, snapshot }
}
