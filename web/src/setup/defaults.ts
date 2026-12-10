import { setupUpstreamDefaults } from '../lib/generated/setupUpstreamDefaults'

export interface UpstreamDefault {
  name: string
  url: string
  priority: number
  proxy?: string
  /** APT only: the repositories the upstream serves; empty serves all. */
  repos?: string[]
  /** Hugging Face only: the upstream receives the tokens clients send. */
  forward_credentials?: boolean
  /** Display only: the official source of a built-in. */
  official?: boolean
}

export interface EcosystemDefault {
  key: string
  label: string
  /** The built-in Upstreams; empty when the ecosystem ships none (Helm). */
  upstreams: UpstreamDefault[]
}

/** One upstream as POST /api/v1/setup/complete accepts it. */
export interface SetupUpstreamPayload {
  name: string
  url: string
  priority: number
  proxy?: string
  repos?: string[]
  forward_credentials?: boolean
}

export interface SetupEcosystemPayload {
  builtin_upstreams: boolean
  upstreams: SetupUpstreamPayload[]
}

/** The priority of every built-in Upstream; a row added beside them joins their group. */
export const BUILTIN_PRIORITY = 10

// The Upstreams come from internal/ecosystem/defaults.go, which an instance
// without a config file also serves from; only the labels live here.
const labels: Record<(typeof setupUpstreamDefaults)[number]['key'], string> = {
  pypi: 'PyPI (pip)',
  apt: 'APT (Debian/Ubuntu)',
  npm: 'npm (Node.js)',
  go: 'Go Modules',
  cargo: 'Cargo (Rust)',
  maven: 'Maven (Java)',
  rubygems: 'RubyGems',
  composer: 'Composer (PHP)',
  nuget: 'NuGet (.NET)',
  conda: 'Conda',
  cran: 'CRAN (R)',
  alpine: 'Alpine Linux (apk)',
  helm: 'Helm (Kubernetes)',
  huggingface: 'Hugging Face',
}

export const ecosystemDefaults: EcosystemDefault[] = setupUpstreamDefaults.map(({ key, upstreams }) => ({
  key,
  label: labels[key],
  upstreams: (upstreams as readonly UpstreamDefault[]).map(upstream => ({
    ...upstream,
    repos: upstream.repos ? [...upstream.repos] : undefined,
  })),
}))

function sameList(left: readonly string[] | undefined, right: readonly string[] | undefined) {
  const a = left ?? []
  const b = right ?? []
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function sameUpstream(builtIn: UpstreamDefault, row: UpstreamDefault) {
  return builtIn.name === row.name.trim()
    && builtIn.url === row.url.trim()
    && builtIn.priority === row.priority
    && !(row.proxy ?? '').trim()
    && sameList(builtIn.repos, row.repos)
    && Boolean(builtIn.forward_credentials) === Boolean(row.forward_credentials)
}

function toPayload(row: UpstreamDefault): SetupUpstreamPayload {
  const payload: SetupUpstreamPayload = { name: row.name.trim(), url: row.url.trim(), priority: row.priority }
  const proxy = (row.proxy ?? '').trim()
  if (proxy) payload.proxy = proxy
  const repos = (row.repos ?? []).map(repo => repo.trim()).filter(Boolean)
  if (repos.length > 0) payload.repos = repos
  if (row.forward_credentials !== undefined) payload.forward_credentials = row.forward_credentials
  return payload
}

/**
 * What setup submits for one enabled ecosystem. While its built-in Upstreams
 * are unchanged, Depsilo keeps them current across releases
 * (builtin_upstreams) and rows added after them are submitted beside them.
 * Once a built-in is changed or removed, the rows are submitted as they are.
 */
export function setupEcosystemPayload(
  defaults: readonly UpstreamDefault[],
  rows: readonly UpstreamDefault[],
): SetupEcosystemPayload {
  const builtInsKept = defaults.length > 0
    && rows.length >= defaults.length
    && defaults.every((builtIn, index) => sameUpstream(builtIn, rows[index]))
  if (builtInsKept) {
    return { builtin_upstreams: true, upstreams: rows.slice(defaults.length).map(toPayload) }
  }
  return { builtin_upstreams: false, upstreams: rows.map(toPayload) }
}

/** The host of an Upstream URL, as the setup cards name it. */
export function upstreamHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}
