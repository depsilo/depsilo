import { upstreamStatus } from './upstreamStatus'

/**
 * Upstreams of equal priority form a measured group: Depsilo keeps the
 * first-listed member unless another answers at least twice as fast.
 * Distinct priorities are tried strictly in ascending order.
 */
export interface PriorityTier<T> {
  priority: number
  members: T[]
}

interface Prioritized {
  priority?: number
  id?: number
}

/** Splits one ecosystem's Upstreams into priority tiers, lowest number first. */
export function priorityTiers<T extends Prioritized>(items: readonly T[]): PriorityTier<T>[] {
  const tiers = new Map<number, T[]>()
  for (const item of items) {
    const priority = item.priority ?? 1
    const members = tiers.get(priority) ?? []
    members.push(item)
    tiers.set(priority, members)
  }
  return [...tiers.entries()]
    .sort(([left], [right]) => left - right)
    .map(([priority, members]) => ({ priority, members }))
}

/** Whether an Upstream carries traffic now; undefined when the server did not say. */
export type UpstreamRole = 'in_use' | 'standby'

export function upstreamRole(upstream: { inUse?: boolean }): UpstreamRole | undefined {
  if (upstream.inUse === undefined) return undefined
  return upstream.inUse ? 'in_use' : 'standby'
}

export type UpstreamBadge = 'in_use' | 'standby' | 'builtin' | 'official' | 'forwards_credentials'

interface BadgeInput {
  inUse?: boolean
  builtin?: boolean
  official?: boolean
  forwardCredentials?: boolean
}

/** The badges an Admin Upstream row shows, in display order. */
export function upstreamBadges(upstream: BadgeInput): UpstreamBadge[] {
  const badges: UpstreamBadge[] = []
  const role = upstreamRole(upstream)
  if (role) badges.push(role)
  if (upstream.builtin) badges.push('builtin')
  if (upstream.official) badges.push('official')
  if (upstream.forwardCredentials) badges.push('forwards_credentials')
  return badges
}

/**
 * A failed or slow Upstream needs attention only while it carries traffic: a
 * standby, such as an official source a mainland instance does not use, is
 * information.
 */
export function needsAttention(upstream: Parameters<typeof upstreamStatus>[0] & { inUse?: boolean }): boolean {
  const status = upstreamStatus(upstream)
  return (status === 'failed' || status === 'degraded') && upstream.inUse !== false
}

/**
 * The unreachable Upstreams of an API list, by role. One in use is a fault.
 * A standby carries no traffic, so its failure is information that a page
 * shows apart from the faults and without a warning. A row whose role the
 * server did not report counts as in use.
 */
export function unreachableByRole<T extends { healthy: boolean; in_use?: boolean }>(
  upstreams: readonly T[],
): { inUse: T[]; standby: T[] } {
  const unreachable = upstreams.filter(upstream => !upstream.healthy)
  return {
    inUse: unreachable.filter(upstream => upstream.in_use !== false),
    standby: unreachable.filter(upstream => upstream.in_use === false),
  }
}

/** The official Hugging Face Hub, the only host that receives client tokens unless an operator trusts another. */
const OFFICIAL_CREDENTIAL_ORIGIN = 'https://huggingface.co'

function normalizedOrigin(url: string): string {
  try {
    const parsed = new URL(url.trim())
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * Whether an Upstream that receives client credentials is a host other than
 * the official Hugging Face Hub: whoever runs it sees every client's token.
 */
export function forwardsCredentialsToThirdParty(url: string, forwardCredentials: boolean): boolean {
  return forwardCredentials && normalizedOrigin(url) !== OFFICIAL_CREDENTIAL_ORIGIN
}

/** The default trust of an Upstream URL: true only for https://huggingface.co. */
export function defaultForwardCredentials(url: string): boolean {
  return normalizedOrigin(url) === OFFICIAL_CREDENTIAL_ORIGIN
}

/**
 * The names of an ecosystem's built-ins that no row holds: the ones Restore
 * can add back. A built-in an operator changed keeps its name and is not
 * missing, as on the server.
 */
export function missingBuiltins(
  builtInNames: readonly string[],
  rows: readonly { name: string }[],
): string[] {
  const present = new Set(rows.map(row => row.name))
  return builtInNames.filter(name => !present.has(name))
}

/** Parses a comma- or space-separated repository list. */
export function parseRepos(value: string): string[] {
  return [...new Set(value.split(/[\s,]+/).map(repo => repo.trim()).filter(Boolean))]
}

const repoName = /^[a-z0-9][a-z0-9._-]{0,63}$/

/** Mirrors the server's rule for repository names (config.NormalizeUpstreamRepos). */
export function validRepos(repos: readonly string[]): boolean {
  return repos.length <= 32 && repos.every(repo => repoName.test(repo))
}

/**
 * Mirrors the server's rule for an Upstream URL (config.ValidateUpstreamURL),
 * which setup, the start after it and Admin edits all apply: an http or https
 * URL with a host and no query or fragment, not even a bare "?" or "#",
 * because Depsilo appends request paths to it.
 */
export function validUpstreamURL(value: string): boolean {
  // The browser's parser forgives a missing "//" and drops an empty query
  // or fragment, which the server refuses.
  if (!/^https?:\/\/[^/]/i.test(value) || /[?#]/.test(value)) return false
  try {
    return Boolean(new URL(value).hostname)
  } catch {
    return false
  }
}

/**
 * The rule for a proxy URL, an Upstream's own or the outbound one: any http or
 * https URL with a host. An Upstream's URL has the stricter validUpstreamURL.
 */
export function isHTTPURL(value: string): boolean {
  try {
    const parsed = new URL(value)
    return Boolean(parsed.host) && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
  } catch {
    return false
  }
}
