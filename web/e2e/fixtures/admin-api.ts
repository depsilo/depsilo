import { test as base, expect, type Page, type Request, type Route } from '@playwright/test'
import type {
  AccessLogListResponse,
  AdminCascadeConfigState,
  AdminCascadeInfo,
  AdminSettingsResponse,
  AdminSettingsSnapshot,
  AdminUpstreamLatenciesResponse,
  AdminUpstreamListResponse,
  AdminUpstreamUpdateListResponse,
  AuditExporterListResponse,
  AuditIntegrityResponse,
  AuditLogListResponse,
  BlocklistEcosystem,
  BlocklistStatus,
  CapabilitySummary,
  CompileCacheCredentialList,
  CompileCacheStatusResponse,
  ComplianceProfile,
  DashboardBreakdownResponse,
  NowResponse,
  OnboardingStatusResponse,
  PolicyStatus,
  ProjectListResponse,
  PublicClients,
  RecentDownloadsResponse,
  RuleListResponse,
  RuleTestResponse,
  SecurityDashboard,
  SecurityPackagePage,
  SecuritySuggestionPage,
  SecurityVulnerabilityPage,
  SetupStatusResponse,
  SnapshotListResponse,
} from '../../src/lib/adminApi.types'

export type JsonValue = unknown
export interface MockHttpResponse {
  status: number
  body: JsonValue
  contentType?: string
  serialize?: 'json' | 'text'
  headers?: Record<string, string>
}
export type AdminApiResponder = (request: Request) => JsonValue | Promise<JsonValue>
export type AdminApiOverride = JsonValue
export type AdminApiOverrides = Record<string, AdminApiOverride>
export type UiLocale = 'zh' | 'en'
export type UiTheme = 'light' | 'dark'


const configuredSettings: AdminSettingsSnapshot = {
  server: { host: '127.0.0.1', port: 23333, log_level: 'info' },
  database: { driver: 'sqlite' },
  storage: { type: 'local', path: './data/cache' },
  cache: { max_size_gb: 20, metadata_ttl: '15m', lru_threshold: 90 },
  auth: { token_ttl: '168h' },
}
const effectiveSettings: AdminSettingsSnapshot = {
  ...configuredSettings,
  cache: { ...configuredSettings.cache, metadata_ttl: '5m' },
}

export const authenticationSettings = {
  enabled: false, display_name: 'OIDC', issuer: '', client_id: '', client_secret_set: false,
  redirect_url: '', admin_groups: [], readonly_groups: [], groups_claim: 'groups',
  session_ttl: '30m', allow_insecure_loopback: false,
}
const settingSources: AdminSettingsResponse['sources'] = {
  'server.host': 'file', 'server.port': 'file', 'server.log_level': 'file',
  'database.driver': 'file', 'storage.type': 'file', 'storage.path': 'file',
  'cache.max_size_gb': 'file', 'cache.metadata_ttl': 'file',
  'cache.lru_threshold': 'file', 'auth.token_ttl': 'file',
}
const editableSettings: AdminSettingsResponse['editable'] = [
  'server.log_level', 'cache.max_size_gb', 'cache.metadata_ttl',
  'cache.lru_threshold', 'auth.token_ttl',
]

const blocklistDatasetEcosystems = ['npm', 'pypi', 'cargo', 'rubygems', 'composer', 'nuget', 'go', 'maven'] as const

/** One dataset ecosystem as the blocklist status reports it; fields not given read as never synced. */
export function blocklistEcosystem(ecosystem: string, patch: Partial<BlocklistEcosystem> = {}): BlocklistEcosystem {
  return {
    ecosystem, state: 'not_served', layout: 'full', entries: 0, advisories: 0,
    activated_at: null, imported_at: null, data_as_of: null, checked_at: null, last_full_check_at: null, next_check_at: null,
    last_error: '', held_deletions: 0, bytes_last_run: 0, bytes_total: 0,
    ...patch,
  }
}

/** An enabled blocklist status listing all eight dataset ecosystems; one not given is not served. */
export function blocklistStatus(patch: Partial<BlocklistStatus> = {}, rows: BlocklistEcosystem[] = []): BlocklistStatus & { enabled: true } {
  const ecosystems = blocklistDatasetEcosystems.map(name => rows.find(row => row.ecosystem === name) ?? blocklistEcosystem(name))
  return {
    mode: 'block', offline: false, source: 'https://osv-vulnerabilities.storage.googleapis.com',
    proxy_source: 'direct', running: false, sync_interval_seconds: 3600,
    entry_count: ecosystems.reduce((sum, row) => sum + row.entries, 0),
    ecosystems,
    ...patch,
    enabled: true,
  }
}

const existingAdminApiDefaults: Record<string, JsonValue> = {
  'GET /ready': { status: 'ready', version: 'dev', checks: { database: 'ready', storage: 'ready' } },
  'GET /api/v1/admin/docker/bootstrap': {
    configured: true, effective: true, docker_hub: true,
    pending_restart: false, config_writable: true, blocked_by_override: false,
  },
  'GET /api/v1/auth/providers': { providers: [] },
  'GET /api/v1/auth/identities': { permission_source: 'local', password_enabled: true, can_link: false, identities: [], providers: [] },
  'GET /api/v1/auth/me': {
    id: 1, username: 'admin', role: 'admin', enabled: true, auth_method: 'jwt', token_permissions: null, can_write: true,
    permission_source: 'local', login_method: 'password', can_manage_credentials: true,
  },
  'GET /api/v1/integration-prompt': { status: 200, body: '# Depsilo project integration\nUse the configured Depsilo package mirror.', contentType: 'text/plain; charset=utf-8', serialize: 'text' },
  'GET /api/v1/stats': {
    service: { version: 'dev', status: 'healthy' },
    week: {},
    upstreams: [],
    extra_indexes: [{ name: 'pytorch', kind: 'pytorch', path: 'pypi-torch' }],
  },
  'GET /api/v1/latency-series': {},
  'GET /api/v1/now': {
    status: 'healthy',
    uptime_seconds: 0,
    now_unix: 1786032000,
    version: 'dev',
    rate: {
      requests_per_min: 0,
      has_data: false,
      measured: true,
      window_seconds: 60,
      service_requests_per_sec: 0,
      service_bytes_per_sec: 0,
      origin_requests_per_sec: 0,
      origin_bytes_per_sec: 0,
    },
    upstreams: { healthy: 0, total: 0 },
    sparkline: [],
  } satisfies NowResponse,
  'GET /api/v1/admin/dashboard': {
    range: { key: '30d', start: '2026-09-03T00:00:00Z', end: '2026-10-03T00:00:00Z' },
    window: {
      total_requests: 1200,
      hit_count: 1104,
      miss_count: 96,
      hit_requests: 1104,
      miss_requests: 96,
      hit_rate: 0.92,
      bytes_served: 734003200,
      hit_bytes: 671088640,
      miss_bytes: 62914560,
      avg_latency_ms: 42,
      avg_hit_latency_ms: 18,
      avg_miss_latency_ms: 220,
      time_saved_ms: 223008,
      upstream_requests: 104,
      upstream_bytes: 66060288,
      background_upstream_requests: 0,
      background_upstream_bytes: 0,
      saved_bytes: 667942912,
      errors: 2,
    },
    prev: {
      total_requests: 1000,
      hit_count: 900,
      miss_count: 100,
      hit_requests: 900,
      miss_requests: 100,
      hit_rate: 0.9,
      bytes_served: 629145600,
      hit_bytes: 566231040,
      miss_bytes: 62914560,
      avg_latency_ms: 48,
      avg_hit_latency_ms: 20,
      avg_miss_latency_ms: 240,
      time_saved_ms: 198000,
      upstream_requests: 110,
      upstream_bytes: 69206016,
      background_upstream_requests: 0,
      background_upstream_bytes: 0,
      saved_bytes: 559939584,
      errors: 3,
    },
    origin_coverage: { measured: true, since: '2026-09-01T00:00:00Z', window_complete: true },
    daily_stats: [],
    last_24h: { total_requests: 40, hit_count: 36, hit_rate: 0.9, bytes_served: 2048, avg_latency_ms: 42 },
    prev_24h: { total_requests: 32, hit_rate: 0.85, bytes_served: 1024, avg_latency_ms: 50 },
    upstreams: [],
    top_packages: {},
    cache_usage_percent: 12,
    cache_lru_threshold_percent: 90,
    public_clients: { networks: [], other: null, acknowledgement: null },
    https: { active: false, names: [], not_after: null, problem: null, detail: '' },
  },
  'GET /api/v1/admin/public-clients': { networks: [], other: null, acknowledgement: null } satisfies PublicClients,
  'GET /api/v1/admin/runtime': {
    sampled_at: '2026-10-03T00:00:05Z',
    interval_seconds: 5,
    process: {
      cpu: { supported: true },
      cpu_percent: 3.2,
      cpu_cores: 4,
      memory: { supported: true },
      rss_bytes: 188743680,
      rss_basis: 'process',
      memory_basis: 'cgroup_v2',
      memory_used_bytes: 188743680,
      memory_limit_bytes: 1073741824,
    },
    go_runtime: { heap_alloc_bytes: 25165824, sys_bytes: 73400320 },
    cache: {
      storage_type: 'local',
      storage_path: './data/cache',
      logical_bytes: 536870912,
      entries: 987,
      packages: 412,
      quota_bytes: 21474836480,
      physical_bytes: null,
      physical_known: false,
    },
    disk: { supported: true, path: './data/cache', total_bytes: 107374182400, free_bytes: 64424509440 },
    host: { hostname: 'fixture-host' },
  },
  'GET /api/v1/admin/policy/status': {
    status: 'healthy',
    degraded: false,
    using_stale_snapshot: false,
    snapshot_loaded_at: '2026-09-02T01:12:00Z',
    snapshot_age_seconds: 0,
    refresh_failures: 0,
    on_load_error: 'use_stale_then_allow',
  } satisfies PolicyStatus,
  'GET /api/v1/admin/onboarding/status': {
    status: 'completed',
    started_at: '2026-08-06T00:00:00Z',
    next_after_id: 0,
    events: [],
    has_more: false,
    delivery_events: [],
    next_delivery_after_id: 'delivery-baseline',
    deliveries_has_more: false,
  } satisfies OnboardingStatusResponse,
  'PUT /api/v1/admin/onboarding': { status: 'completed' },
  'GET /api/v1/admin/dashboard/trends': { points: [] },
  'GET /api/v1/admin/dashboard/breakdown': {
    range: { key: '30d', start: '2026-09-03T00:00:00Z', end: '2026-10-03T00:00:00Z' },
    by_ecosystem: [],
    by_upstream: [],
    top_packages: [],
    top_packages_grain: 'utc_day',
  } satisfies DashboardBreakdownResponse,
  'GET /api/v1/admin/bandwidth': { summary: {}, daily: [], by_ecosystem: [], top_packages: [], by_upstream: [] },
  'GET /api/v1/admin/quarantine/events': { items: [], total: 0 },
  'GET /api/v1/admin/quarantine/approvals': { items: [], total: 0 },
  'GET /api/v1/admin/blocklist/status': blocklistStatus({}, [blocklistEcosystem('npm', { state: 'waiting' }), blocklistEcosystem('pypi', { state: 'waiting' })]),
  'GET /api/v1/admin/blocklist/overrides': { items: [] },
  'GET /api/v1/admin/cache/transfers': { items: [], limit: 64 },
  // Agrees with the runtime inventory above: 987 objects, 512 MiB of a 20 GiB quota.
  'GET /api/v1/admin/cache/distribution': {
    total_size: 536870912,
    max_size: 21474836480,
    usage_percent: 2.5,
    lru_threshold_percent: 90,
    by_type: [{ type: 'pypi', size: 322122547, file_count: 611 }, { type: 'npm', size: 214748365, file_count: 376 }],
    top_packages: [{ name: 'numpy', type: 'pypi', size: 41943040, hit_count: 18 }, { name: 'typescript', type: 'npm', size: 23068672, hit_count: 11 }],
  },
  'GET /api/v1/admin/cache/cleanup/preview': { generated_at: '2026-08-06T00:00:00Z', usage_bytes: 0, threshold_bytes: 1, target_bytes: 0, logical_bytes: 0, candidate_count: 0, planned_count: 0, planned_bytes: 0, physical_usage_known: true, items: [], page: 1, page_size: 8, plan_id: 'fixture-plan', plan_expires_at: '2099-01-01T00:00:00Z' },
  'GET /api/v1/admin/cache': { items: [], total: 0 },
  'GET /api/v1/admin/cache/indexes': { items: [], summary: [], total: 0, page: 1, page_size: 25 },
  'GET /api/v1/admin/cache/warmup/fixture-job': { job_id: 'fixture-job', ecosystem: 'pypi', status: 'succeeded', created_at: '2026-08-06T00:00:00Z', updated_at: '2026-08-06T00:00:01Z', packages: 0, items: [] },
  'GET /api/v1/admin/users': [{ id: 1, username: 'admin', role: 'admin', enabled: true }],
  'GET /api/v1/admin/tokens': [],
  'GET /api/v1/admin/rules': { items: [], total: 0 } satisfies RuleListResponse,
  'POST /api/v1/admin/rules/test': {
    allowed: true, matched_rule: null, winning_rule: null, winner: null,
    reason: 'no matching rule; default allow', winner_reason: '', precedence_reason: 'default_allow', candidates: [],
  } satisfies RuleTestResponse,
  'GET /api/v1/admin/webhooks': [],
}

const canonicalAdminApiDefaults = {
  'GET /api/v1/setup/status': {
    needs_setup: false,
    token_required: false,
  } satisfies SetupStatusResponse,
  'GET /api/v1/admin/authentication/sources': { sources: [], config_writable: true },
  'GET /api/v1/admin/settings': {
    configured: configuredSettings,
    effective: effectiveSettings,
    pending_restart: ['cache.metadata_ttl'],
    overrides: {},
    sources: settingSources,
    editable: editableSettings,
    config_writable: true,
  } satisfies AdminSettingsResponse,
  'GET /api/v1/admin/upstreams': { items: [], total: 0 } satisfies AdminUpstreamListResponse,
  'GET /api/v1/admin/cascade': {
    enabled: false,
    instance_id: 'e2e-parent',
    relay_path: '/_depsilo/relay/v1',
    max_hops: 4,
    max_ttl_seconds: 604800,
    allow_insecure_http: false,
    direct_fallback: true,
    peers: [],
  } satisfies AdminCascadeInfo,
  'GET /api/v1/admin/cascade/config': {
    enabled: false,
    max_hops: 4,
    max_ttl: '168h',
    allow_insecure_http: false,
    direct_fallback: true,
    token_set: false,
    peers: [],
    config_writable: true,
    pending_restart: false,
  } satisfies AdminCascadeConfigState,
  'GET /api/v1/admin/upstreams/latency': { series: [] } satisfies AdminUpstreamLatenciesResponse,
  'GET /api/v1/admin/upstream-updates': { items: [], total: 0, next_cursor: null, ecosystems: [] } satisfies AdminUpstreamUpdateListResponse,
  'GET /api/v1/admin/compile-cache/status': {
    enabled: true,
    endpoints: {
      ccache: 'http://localhost:23333/ccache/v1/{namespace}',
      sccache: 'http://localhost:23333/sccache/v1/{namespace}',
    },
    stats: { size_bytes: 0, max_bytes: 21474836480, entries: 0, max_entries: 500000, hits: 0, namespace_count: 0 },
  } satisfies CompileCacheStatusResponse,
  'GET /api/v1/admin/compile-cache/credentials': {
    items: [],
    total: 0,
  } satisfies CompileCacheCredentialList,
  'GET /api/v1/admin/dashboard/recent-downloads': { items: [] } satisfies RecentDownloadsResponse,
  'GET /api/v1/admin/logs': { items: [], total: 0, page: 1, page_size: 50, ecosystems: null } satisfies AccessLogListResponse,
  'GET /api/v1/admin/audit-logs': { items: [], total: 0, page: 1, ecosystems: [] } satisfies AuditLogListResponse,
  'GET /api/v1/admin/security/dashboard': {
    total_vulnerabilities: 0,
    affected_packages: 0,
    by_severity: { critical: 0, high: 0, medium: 0, low: 0 },
    last_scan_at: null,
    scan_in_progress: false,
  } satisfies SecurityDashboard,
  'GET /api/v1/admin/capabilities/summary': {
    version: 'dev', commit: 'unknown', build_date: 'unknown', capabilities: [],
  } satisfies CapabilitySummary,
  'GET /api/v1/admin/security/vulnerabilities': { items: [], total: 0, page: 1 } satisfies SecurityVulnerabilityPage,
  'GET /api/v1/admin/security/packages': { items: [], total: 0, page: 1 } satisfies SecurityPackagePage,
  'GET /api/v1/admin/security/suggestions': { items: [], total: 0, page: 1 } satisfies SecuritySuggestionPage,
  'GET /api/v1/admin/projects': { items: [], total: 0 } satisfies ProjectListResponse,
  'GET /api/v1/admin/compliance/profile': {
    organization: '',
    contact: '',
    signing_configured: false,
    component_annotation_count: 0,
  } satisfies ComplianceProfile,
  'GET /api/v1/admin/snapshots': {
    items: [],
    active_snapshot_id: 0,
    active_snapshot: '',
  } satisfies SnapshotListResponse,
  'GET /api/v1/admin/audit/exporters': {
    items: [],
    audit_head: 0,
  } satisfies AuditExporterListResponse,
  'GET /api/v1/admin/audit/integrity': {
    integrity: {
      ok: true,
      rows_scanned: 0,
      chained_rows: 0,
      base_created_at: null,
      scanned_at: '2026-10-06T10:00:00Z',
    },
    anchors: {
      configured: false,
      checkpoints: 0,
      latest_checked_at: null,
      ok: true,
    },
    anchor_feed: {
      file_configured: false,
      file_last_success_at: null,
      remote_configured: false,
      remote_last_success_at: null,
    },
  } satisfies AuditIntegrityResponse,
}

export const adminApiDefaults: Record<string, JsonValue> = {
  ...existingAdminApiDefaults,
  ...canonicalAdminApiDefaults,
}

const keyFor = (route: Route) => {
  const request = route.request()
  const url = new URL(request.url())
  return `${request.method()} ${url.pathname}`
}

function isMockHttpResponse(value: JsonValue): value is MockHttpResponse {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.status === 'number' && 'body' in candidate
}

export async function setUiPreferences(page: Page, theme: UiTheme, locale: UiLocale) {
  await page.addInitScript(({ theme, locale }) => {
    localStorage.setItem('lang', locale)
    localStorage.setItem('depsilo-theme', theme)
    const applyTheme = () => {
      const root = document.documentElement
      if (!root) return false
      root.dataset.theme = theme
      root.classList.remove('light', 'dark')
      root.classList.add(theme)
      return true
    }
    if (!applyTheme()) window.addEventListener('DOMContentLoaded', applyTheme, { once: true })
  }, { theme, locale })
}

export async function expectResolvedUiPreferences(page: Page, theme: UiTheme, locale: UiLocale) {
  await expect.poll(() => page.evaluate(() => ({
    storedLocale: localStorage.getItem('lang'),
    storedTheme: localStorage.getItem('depsilo-theme'),
    domLocale: document.documentElement.lang,
    domTheme: document.documentElement.dataset.theme,
    hasThemeClass: document.documentElement.classList.contains(document.documentElement.dataset.theme || ''),
  }))).toEqual({
    storedLocale: locale,
    storedTheme: theme,
    domLocale: locale === 'zh' ? 'zh-CN' : 'en',
    domTheme: theme,
    hasThemeClass: true,
  })
}

interface AdminApiFixtureState {
  overrides: AdminApiOverrides
  unmatched: string[]
  assertMatched(): void
}

const adminApiFixtureStates = new WeakMap<Page, AdminApiFixtureState>()

interface AdminApiFixtureOptions {
  initialToken?: string | null
}

export async function mockAdminApi(
  page: Page,
  overrides: AdminApiOverrides = {},
  options: AdminApiFixtureOptions = {},
) {
  const existing = adminApiFixtureStates.get(page)
  if (existing) {
    Object.assign(existing.overrides, overrides)
    return existing
  }

  const unmatched: string[] = []
  const state: AdminApiFixtureState = {
    overrides: { ...overrides },
    unmatched,
    assertMatched: () => expect(unmatched, `unmatched API requests: ${unmatched.join(', ')}`).toEqual([]),
  }
  adminApiFixtureStates.set(page, state)
  const initialToken = options.initialToken === undefined ? 'e2e-token' : options.initialToken
  await page.addInitScript((token) => {
    if (token === null) localStorage.removeItem('token')
    else localStorage.setItem('token', token)
    if (!localStorage.getItem('lang')) localStorage.setItem('lang', 'zh')
    if (!localStorage.getItem('depsilo-theme')) localStorage.setItem('depsilo-theme', 'dark')
    const theme = localStorage.getItem('depsilo-theme') === 'light' ? 'light' : 'dark'
    const applyTheme = () => {
      const root = document.documentElement
      if (!root) return false
      root.dataset.theme = theme
      root.classList.remove('light', 'dark')
      root.classList.add(theme)
      return true
    }
    if (!applyTheme()) window.addEventListener('DOMContentLoaded', applyTheme, { once: true })
  }, initialToken)
  await page.route(url => url.pathname === '/ready' || url.pathname.startsWith('/api/v1/'), async route => {
    const key = keyFor(route)
    const selected = Object.prototype.hasOwnProperty.call(state.overrides, key) ? state.overrides[key] : adminApiDefaults[key]
    if (selected === undefined) {
      state.unmatched.push(key)
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'UNMATCHED_E2E_API', message: key }) })
      return
    }
    const response = typeof selected === 'function'
      ? await (selected as AdminApiResponder)(route.request())
      : selected
    const wrapped: MockHttpResponse = isMockHttpResponse(response) ? response : { status: 200, body: response }
    await route.fulfill({
      status: wrapped.status,
      contentType: wrapped.contentType ?? 'application/json',
      headers: wrapped.headers,
      body: wrapped.serialize === 'text' ? String(wrapped.body) : JSON.stringify(wrapped.body),
    })
  })
  return state
}

export const test = base.extend<{
  api: Awaited<ReturnType<typeof mockAdminApi>>
  initialToken: string | null
}>({
  initialToken: ['e2e-token', { option: true }],
  api: [async ({ page, initialToken }, use) => {
    const api = await mockAdminApi(page, {}, { initialToken })
    await use(api)
    api.assertMatched()
  }, { auto: true }],
})

export { expect }
