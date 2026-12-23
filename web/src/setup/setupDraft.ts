import type { SetupRequired } from '../lib/api'
import type { SetupRequest } from '../lib/adminApi.types'
import { passwordIssue, passwordLimits } from '../lib/passwordPolicy'
import { isHTTPURL, validRepos, validUpstreamURL } from '../lib/upstreamGroups'
import { BUILTIN_PRIORITY, ecosystemDefaults, setupEcosystemPayload, type UpstreamDefault } from './defaults'

/** Everything the operator can enter on the setup page, as the fields hold it. */
export interface SetupDraft {
  adminUsername: string
  adminPassword: string
  confirmPassword: string
  bootstrapToken: string
  port: number
  storagePath: string
  /** Automatic sizes the cache at every start; a fixed size is typed. */
  cacheMode: 'automatic' | 'fixed'
  cacheSizeGB: string
  egressProxy: string
  /** The keys of the enabled ecosystems. */
  selected: ReadonlySet<string>
  /** The rows of every ecosystem, enabled or not. */
  upstreams: Record<string, readonly UpstreamDefault[]>
}

/** Fields to replace, or a function that derives them from the latest draft. */
export type SetupDraftChange = Partial<SetupDraft> | ((draft: SetupDraft) => Partial<SetupDraft>)

/** A translation key and its interpolation values. */
export interface SetupMessage {
  key: string
  params?: Record<string, string | number>
}

export type SetupField =
  | 'adminUsername'
  | 'adminPassword'
  | 'confirmPassword'
  | 'bootstrapToken'
  | 'port'
  | 'storagePath'
  | 'cacheSizeGB'
  | 'egressProxy'
  | 'selected'

export type SetupErrors = Partial<Record<SetupField, SetupMessage>>

export interface SetupValidation {
  valid: boolean
  /** What is wrong with each field; the page decides when to show it. */
  errors: SetupErrors
  /** Per enabled ecosystem, the indexes of the rows whose URL is refused. */
  invalidUpstreamURLs: Record<string, number[]>
  /** The first problem in the advanced settings, in page order. */
  configurationIssue?: SetupMessage & { ecosystemKey?: string }
}

export function initialSetupDraft(status: Pick<SetupRequired, 'listenPort' | 'cacheAutomaticSizeGB'>): SetupDraft {
  return {
    adminUsername: 'admin',
    adminPassword: '',
    confirmPassword: '',
    bootstrapToken: '',
    // Start from the port in use: the value is written to config.toml, so a
    // fixed default would move a server started with another port.
    port: status.listenPort,
    storagePath: './data/cache',
    cacheMode: 'automatic',
    cacheSizeGB: String(status.cacheAutomaticSizeGB || 20),
    egressProxy: '',
    // Every ecosystem with built-in Upstreams starts enabled; Helm ships none,
    // so it starts off until the operator adds a chart repository.
    selected: new Set(ecosystemDefaults.filter(ecosystem => ecosystem.upstreams.length > 0).map(ecosystem => ecosystem.key)),
    upstreams: Object.fromEntries(ecosystemDefaults.map(ecosystem => [ecosystem.key, ecosystem.upstreams])),
  }
}

export function toggleEcosystem(draft: SetupDraft, key: string): Partial<SetupDraft> {
  const selected = new Set(draft.selected)
  if (!selected.delete(key)) selected.add(key)
  return { selected }
}

function withRows(draft: SetupDraft, key: string, rows: readonly UpstreamDefault[]): Partial<SetupDraft> {
  return { upstreams: { ...draft.upstreams, [key]: rows } }
}

/** An edited row is the operator's: it is no longer marked official. */
export function updateUpstream(
  draft: SetupDraft,
  key: string,
  index: number,
  change: Partial<UpstreamDefault>,
): Partial<SetupDraft> {
  return withRows(draft, key, draft.upstreams[key].map((row, position) =>
    position === index ? { ...row, ...change, official: undefined } : row))
}

/** A row added beside the built-ins joins their group at the same priority. */
export function addUpstream(draft: SetupDraft, key: string): Partial<SetupDraft> {
  return withRows(draft, key, [...draft.upstreams[key], { name: '', url: '', priority: BUILTIN_PRIORITY }])
}

export function removeUpstream(draft: SetupDraft, key: string, index: number): Partial<SetupDraft> {
  return withRows(draft, key, draft.upstreams[key].filter((_, position) => position !== index))
}

function usernameValid(username: string): boolean {
  return /^[\p{L}\p{N}][\p{L}\p{N}._-]{2,63}$/u.test(username)
}

// A fixed cache size the server accepts, in whole GB.
function validCacheSize(value: string): boolean {
  const size = Number(value)
  return Number.isInteger(size) && size >= 1 && size <= 100000
}

function fieldErrors(draft: SetupDraft, tokenRequired: boolean): SetupErrors {
  const errors: SetupErrors = {}
  if (!usernameValid(draft.adminUsername)) errors.adminUsername = { key: 'setup.admin_username_error' }
  // An empty field asks for a password instead of calling it too short.
  const password = draft.adminPassword ? passwordIssue(draft.adminUsername, draft.adminPassword) : 'required'
  if (password) errors.adminPassword = { key: `setup.password_${password}`, params: passwordLimits }
  if (!draft.confirmPassword) {
    errors.confirmPassword = { key: 'setup.confirm_password_required' }
  } else if (draft.adminPassword !== draft.confirmPassword) {
    errors.confirmPassword = { key: 'setup.password_mismatch' }
  }
  if (tokenRequired && !draft.bootstrapToken.trim()) {
    errors.bootstrapToken = { key: 'setup.bootstrap_token_required' }
  }

  if (draft.port < 1 || draft.port > 65535) errors.port = { key: 'setup.port_error' }
  if (!draft.storagePath.trim()) errors.storagePath = { key: 'setup.storage_path_error' }
  if (draft.cacheMode === 'fixed' && !validCacheSize(draft.cacheSizeGB)) {
    errors.cacheSizeGB = { key: 'setup.cache_size_error' }
  }
  const egressProxy = draft.egressProxy.trim()
  if (egressProxy && !isHTTPURL(egressProxy)) errors.egressProxy = { key: 'setup.egress_proxy_error' }
  if (draft.selected.size === 0) errors.selected = { key: 'setup.ecosystem_required' }
  return errors
}

function firstUpstreamIssue(
  draft: SetupDraft,
  invalidUpstreamURLs: Record<string, number[]>,
): SetupValidation['configurationIssue'] {
  for (const ecosystem of ecosystemDefaults) {
    if (!draft.selected.has(ecosystem.key)) continue
    const issue = (key: string) => ({ key, params: { name: ecosystem.label }, ecosystemKey: ecosystem.key })
    const rows = draft.upstreams[ecosystem.key]
    const payload = setupEcosystemPayload(ecosystem.upstreams, rows)
    if (!payload.builtin_upstreams && payload.upstreams.length === 0) {
      return issue(ecosystem.upstreams.length === 0 ? 'setup.repository_required' : 'setup.upstream_required')
    }
    for (const [index, row] of rows.entries()) {
      if (!row.name.trim() || row.priority < 1 || !validRepos(row.repos ?? [])) return issue('setup.upstream_invalid')
      if (invalidUpstreamURLs[ecosystem.key].includes(index)) return issue('setup.upstream_url_invalid')
    }
  }
  return undefined
}

/**
 * Every rule of the setup page, once: the field errors and the submit gate
 * both come from this answer. tokenRequired is the server's demand for the
 * bootstrap token, not something the operator enters.
 */
export function validateSetupDraft(draft: SetupDraft, { tokenRequired }: { tokenRequired: boolean }): SetupValidation {
  const errors = fieldErrors(draft, tokenRequired)
  // The server refuses such a URL (INVALID_UPSTREAM), as the start after
  // setup would; name the rule before sending anything.
  const invalidUpstreamURLs = Object.fromEntries([...draft.selected].map(key => [
    key,
    draft.upstreams[key].flatMap((row, index) => validUpstreamURL(row.url.trim()) ? [] : [index]),
  ]))
  const configurationIssue = errors.port ?? errors.storagePath ?? errors.cacheSizeGB ?? errors.egressProxy
    ?? errors.selected ?? firstUpstreamIssue(draft, invalidUpstreamURLs)
  return {
    valid: Object.keys(errors).length === 0 && !configurationIssue,
    errors,
    invalidUpstreamURLs,
    configurationIssue,
  }
}

/** The body of POST /api/v1/setup/complete; the bootstrap token travels in a header. */
export function buildSetupRequest(draft: SetupDraft): SetupRequest {
  return {
    server: { port: draft.port },
    storage: { path: draft.storagePath.trim() },
    admin: { username: draft.adminUsername, password: draft.adminPassword },
    ecosystems: Object.fromEntries(ecosystemDefaults.map(ecosystem => [
      ecosystem.key,
      draft.selected.has(ecosystem.key)
        ? { enabled: true, ...setupEcosystemPayload(ecosystem.upstreams, draft.upstreams[ecosystem.key]) }
        : { enabled: false, builtin_upstreams: false, upstreams: [] },
    ])),
    // 0 sizes the cache automatically at every start.
    cache: { max_size_gb: draft.cacheMode === 'fixed' ? Number(draft.cacheSizeGB) : 0 },
    egress: { upstream_proxy: draft.egressProxy.trim() },
  }
}
