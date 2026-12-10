import axios from 'axios'
import { readLocalStorage, removeLocalStorage } from './storage'
import type {
  AccessLogDetail,
  AccessLogListResponse,
  AccessLogQuery,
  AdminSettingsResponse,
  AdminUpstream,
  AdminCascadeInfo,
  AdminCascadeConfigPatch,
  AdminCascadeConfigState,
  AdminCascadeConfigUpdateResponse,
  AdminCascadeJoinResponse,
  AdminCascadePairingResponse,
  DockerBootstrapState,
  AdminUpstreamLatenciesResponse,
  AdminUpstreamListResponse,
  RestoreBuiltinUpstreamsRequest,
  AdminUpstreamUpdateListResponse,
  AdminUpstreamUpdateQuery,
  AdminUser,
  AdminUserDeleteResponse,
  APITokenRevokeResponse,
  APITokenSummary,
  ApproveSuggestionRequest,
  ApproveSuggestionResponse,
  AuditLogListResponse,
  AuditExporter,
  AuditExporterDeleteResponse,
  AuditExporterListResponse,
  AuditExporterRequest,
  AuditExporterTestResponse,
  AuditIntegrityResponse,
  AuditLogQuery,
  BandwidthReportResponse,
  CacheDistributionResponse,
  CacheDeleteResponse,
  CacheCleanupResponse,
  CacheCleanupPreviewResponse,
  CachePurgeRequest,
  CachePurgeResponse,
  WarmupCancelResponse,
  WarmupJobResponse,
  WarmupStartResponse,
  CacheIndexListResponse,
  CacheIndexQuery,
  CacheIndexRefreshResponse,
  CacheListResponse,
  CacheQuery,
  CacheTransfersResponse,
  CapabilitySummary,
  CheckUpstreamResponse,
  CompileCacheCleanup,
  CompileCacheCredentialList,
  CompileCacheStatusResponse,
  CreateAPITokenRequest,
  CreateAPITokenResponse,
  CreateCompileCacheCredentialRequest,
  CreatedCompileCacheCredential,
  CreateProjectRequest,
  CreateProjectResponse,
  CreateUserRequest,
  DeleteProjectResponse,
  DeleteUpstreamResponse,
  DashboardRange,
  DashboardResponse,
  DashboardBreakdownResponse,
  DashboardTrendsResponse,
  DismissSuggestionResponse,
  LoginResponse,
  LogoutResponse,
  NowResponse,
  OnboardingStatusQuery,
  OnboardingStatusResponse,
  OnboardingTerminalStatus,
  OnboardingUpdateResponse,
  ComplianceProfile,
  Principal,
  PolicyStatus,
  Project,
  ProjectDetail,
  ProjectListResponse,
  ProjectPackageQuery,
  ProjectPackagesResponse,
  ProjectSBOMQuery,
  PublicClients,
  QuarantineApprovalListResponse,
  QuarantineApproveResponse,
  QuarantineEventListResponse,
  QuarantineQuery,
  QuarantineRevokeResponse,
  BlocklistOverridesResponse,
  BlocklistRevokeOverrideResponse,
  BlocklistStatusResponse,
  BlocklistSyncRequest,
  BlocklistSyncResponse,
  CreatedMalwareOverride,
  RefreshResponse,
  RegenerateProjectTokenResponse,
  RuntimeResponse,
  RecentDownloadsResponse,
  RuleListResponse,
  Snapshot,
  SnapshotActivateResponse,
  SnapshotDeleteResponse,
  SnapshotListResponse,
  SnapshotDetailResponse,
  RuleRecord,
  RuleRequest,
  RuleTestRequest,
  RuleTestResponse,
  SecurityBaseQuery,
  SecurityDashboard,
  SecurityImportResponse,
  SecurityPackagePage,
  SecurityQuery,
  SecurityScanResponse,
  SecuritySuggestionPage,
  SecurityVulnerabilityPage,
  SetupRequest,
  SetupCompleteResponse,
  StatsLatencySeries,
  StatsResponse,
  UpdateProjectRequest,
  UpdateAdminSettingsRequest,
  UpdateAdminSettingsResponse,
  UpdateUserRequest,
  WebhookAck,
  WebhookConfig,
  UpstreamMutationRequest,
} from './adminApi.types'

const api = axios.create({ baseURL: '/api/v1' })

const auditExportersPath = '/admin/audit/exporters'

export interface ApiGetOptions {
  signal?: AbortSignal
}

export const AUTH_SESSION_EXPIRED_EVENT = 'depsilo:auth-session-expired'

function isPublicAuthRequest(url?: string) {
  if (!url) return false
  try {
    return /\/auth\/(?:login|providers|ldap\/login|identity\/(?:complete|resolve|cancel)|oidc\/start)$/.test(new URL(url, window.location.origin).pathname)
  } catch {
    return /\/auth\/(?:login|providers|ldap\/login|identity\/(?:complete|resolve|cancel)|oidc\/start)$/.test(url)
  }
}

// Request interceptor: attach JWT from localStorage
api.interceptors.request.use((config) => {
  const token = readLocalStorage('token')
  if (token && !isPublicAuthRequest(config.url)) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

// Let React Router own navigation so the attempted deep link survives. Only a
// request that actually carried the current session can expire it; a rejected
// login attempt must remain on the form and display its API error.
api.interceptors.response.use(
  (res) => res,
  (error: unknown) => {
    if (axios.isAxiosError(error) && error.response?.status === 401 && !isPublicAuthRequest(error.config?.url)) {
      const authorization = error.config?.headers?.get?.('Authorization')
      const currentToken = readLocalStorage('token')
      if (currentToken && typeof authorization === 'string' && authorization === `Bearer ${currentToken}`) {
        removeLocalStorage('token')
        window.dispatchEvent(new Event(AUTH_SESSION_EXPIRED_EVENT))
      }
    }
    return Promise.reject(error)
  }
)

export const statsApi = {
  getStats: (options: ApiGetOptions = {}) => api.get<StatsResponse>('/stats', options),
  getNow: (options: ApiGetOptions = {}) => api.get<NowResponse>('/now', options),
  getLatencySeries: (options: ApiGetOptions = {}) => api.get<StatsLatencySeries>('/latency-series', options),
}

export const authApi = {
  login: (data: { username: string; password: string }, options: ApiGetOptions = {}) =>
    api.post<LoginResponse>('/auth/login', data, options),
  logout: () => api.post<LogoutResponse>('/auth/logout'),
  me: (options: ApiGetOptions = {}) => api.get<Principal>('/auth/me', options),
  refresh: () => api.post<RefreshResponse>('/auth/refresh'),
}

export const adminApi = {
  getDashboard: (options: ApiGetOptions = {}) => api.get<DashboardResponse>('/admin/dashboard', options),
  getOverview: (range: DashboardRange, options: ApiGetOptions = {}) =>
    api.get<DashboardResponse>('/admin/dashboard', { ...options, params: { range } }),
  getRuntime: (options: ApiGetOptions = {}) => api.get<RuntimeResponse>('/admin/runtime', options),
  // Operational status (read-only; safe to poll from the Admin shell).
  getPolicyStatus: (options: ApiGetOptions = {}) => api.get<PolicyStatus>('/admin/policy/status', options),
  getOnboardingStatus: (params: OnboardingStatusQuery = {}, options: ApiGetOptions = {}) =>
    api.get<OnboardingStatusResponse>('/admin/onboarding/status', { ...options, params }),
  updateOnboardingStatus: (status: OnboardingTerminalStatus) =>
    // The stored status after a terminal update is itself always terminal.
    api.put<OnboardingUpdateResponse & { status: OnboardingTerminalStatus }>('/admin/onboarding', { status }),
  getDockerBootstrap: (options: ApiGetOptions = {}) => api.get<DockerBootstrapState>('/admin/docker/bootstrap', options),
  enableDockerHub: () => api.post<DockerBootstrapState>('/admin/docker/bootstrap'),
  getRecentDownloads: (limit: number = 3, options: ApiGetOptions = {}) =>
    api.get<RecentDownloadsResponse>('/admin/dashboard/recent-downloads', { ...options, params: { limit } }),
  getDashboardTrends: (range_: string = '7d', options: ApiGetOptions = {}) =>
    api.get<DashboardTrendsResponse>('/admin/dashboard/trends', { ...options, params: { range: range_ } }),
  getDashboardBreakdown: (range: DashboardRange, options: ApiGetOptions = {}) =>
    api.get<DashboardBreakdownResponse>('/admin/dashboard/breakdown', { ...options, params: { range } }),

  // Clients from public networks, and the acknowledgement that the exposure is intended
  getPublicClients: (options: ApiGetOptions = {}) => api.get<PublicClients>('/admin/public-clients', options),
  acknowledgePublicClients: () => api.post<PublicClients>('/admin/public-clients/acknowledgement'),
  withdrawPublicClientsAcknowledgement: () => api.delete<PublicClients>('/admin/public-clients/acknowledgement'),

  // Cache
  listCache: (params: CacheQuery, options: ApiGetOptions = {}) => api.get<CacheListResponse>('/admin/cache', { ...options, params }),
  deleteCache: (id: number) => api.delete<CacheDeleteResponse>(`/admin/cache/${id}`),
  // Always names a preview plan: a body-less request runs a broad reclaim (CacheReclaimResponse).
  cleanupCache: (planId: string) => api.post<CacheCleanupResponse>('/admin/cache/cleanup', { plan_id: planId }),
  previewCacheCleanup: (params: { page?: number; page_size?: number } = {}, options: ApiGetOptions = {}) =>
    api.get<CacheCleanupPreviewResponse>('/admin/cache/cleanup/preview', { ...options, params }),
  getCacheDistribution: (options: ApiGetOptions = {}) => api.get<CacheDistributionResponse>('/admin/cache/distribution', options),
  purgeCachePackage: (data: CachePurgeRequest) => api.post<CachePurgeResponse>('/admin/cache/packages/purge', data),
  listCacheIndexes: (params: CacheIndexQuery, options: ApiGetOptions = {}) => api.get<CacheIndexListResponse>('/admin/cache/indexes', { ...options, params }),
  refreshCacheIndex: (id: number) => api.post<CacheIndexRefreshResponse>(`/admin/cache/indexes/${id}/refresh`),
  warmupCache: (data: { ecosystem: string; packages: string[] }) => api.post<WarmupStartResponse>('/admin/cache/warmup', data),
  getWarmup: (id: string, options: ApiGetOptions = {}) => api.get<WarmupJobResponse>(`/admin/cache/warmup/${id}`, options),
  cancelWarmup: (id: string) => api.delete<WarmupCancelResponse>(`/admin/cache/warmup/${id}`),
  retryWarmup: (id: string) => api.post<WarmupStartResponse>(`/admin/cache/warmup/${id}/retry`),

  getCacheTransfers: (options: ApiGetOptions = {}) => api.get<CacheTransfersResponse>('/admin/cache/transfers', options),

  // Compiler cache
  getCompileCacheStatus: (options: ApiGetOptions = {}) => api.get<CompileCacheStatusResponse>('/admin/compile-cache/status', options),
  listCompileCacheCredentials: (options: ApiGetOptions = {}) => api.get<CompileCacheCredentialList>('/admin/compile-cache/credentials', options),
  createCompileCacheCredential: (data: CreateCompileCacheCredentialRequest) =>
    api.post<CreatedCompileCacheCredential>('/admin/compile-cache/credentials', data),
  deleteCompileCacheCredential: (id: number) => api.delete(`/admin/compile-cache/credentials/${id}`),
  cleanupCompileCache: () => api.post<CompileCacheCleanup>('/admin/compile-cache/cleanup'),

  // Upstreams
  listUpstreams: (options: ApiGetOptions = {}) => api.get<AdminUpstreamListResponse>('/admin/upstreams', options),
  createUpstream: (data: UpstreamMutationRequest) => api.post<AdminUpstream>('/admin/upstreams', data),
  updateUpstream: (id: number, data: UpstreamMutationRequest) => api.put<AdminUpstream>(`/admin/upstreams/${id}`, data),
  deleteUpstream: (id: number) => api.delete<DeleteUpstreamResponse>(`/admin/upstreams/${id}`),
  restoreBuiltinUpstreams: (adapterType: string) => api.post<AdminUpstreamListResponse>('/admin/upstreams/restore-builtin', { adapter_type: adapterType } satisfies RestoreBuiltinUpstreamsRequest),
  checkUpstream: (id: number) => api.post<CheckUpstreamResponse>(`/admin/upstreams/${id}/check`),
  getCascadeInfo: (options: ApiGetOptions = {}) => api.get<AdminCascadeInfo>('/admin/cascade', options),
  getCascadeConfig: (options: ApiGetOptions = {}) => api.get<AdminCascadeConfigState>('/admin/cascade/config', options),
  updateCascadeConfig: (data: AdminCascadeConfigPatch) =>
    api.put<AdminCascadeConfigUpdateResponse>('/admin/cascade/config', data),
  createCascadePairing: (url: string) => api.post<AdminCascadePairingResponse>('/admin/cascade/pairing', { url }),
  joinCascade: (data: { code: string; name?: string; route_all: boolean }) =>
    api.post<AdminCascadeJoinResponse>('/admin/cascade/join', data),
  getUpstreamLatencies: (range_: string = '24h', options: ApiGetOptions = {}) =>
    api.get<AdminUpstreamLatenciesResponse>('/admin/upstreams/latency', { ...options, params: { range: range_ } }),
  listUpstreamUpdates: (params: AdminUpstreamUpdateQuery, options: ApiGetOptions = {}) =>
    api.get<AdminUpstreamUpdateListResponse>('/admin/upstream-updates', { ...options, params }),

  // Logs
  listLogs: (params: AccessLogQuery, options: ApiGetOptions = {}) => api.get<AccessLogListResponse>('/admin/logs', { ...options, params }),
  getLogDetail: (id: number, options: ApiGetOptions = {}) => api.get<AccessLogDetail>(`/admin/logs/${id}`, options),
  exportLogs: (params: AccessLogQuery, options: ApiGetOptions = {}) => api.get<Blob>('/admin/logs/export', { ...options, params, responseType: 'blob' }),

  // Users
  listUsers: (options: ApiGetOptions = {}) => api.get<AdminUser[]>('/admin/users', options),
  createUser: (data: CreateUserRequest) => api.post<AdminUser>('/admin/users', data),
  updateUser: (id: number, data: UpdateUserRequest) => api.put<AdminUser>(`/admin/users/${id}`, data),
  deleteUser: (id: number) => api.delete<AdminUserDeleteResponse>(`/admin/users/${id}`),

  // Tokens
  listTokens: (options: ApiGetOptions = {}) => api.get<APITokenSummary[]>('/admin/tokens', options),
  createToken: (data: CreateAPITokenRequest) => api.post<CreateAPITokenResponse>('/admin/tokens', data),
  deleteToken: (id: number) => api.delete<APITokenRevokeResponse>(`/admin/tokens/${id}`),

  // Settings
  getSettings: (options: ApiGetOptions = {}) => api.get<AdminSettingsResponse>('/admin/settings', options),
  updateSettings: (data: UpdateAdminSettingsRequest) => api.put<UpdateAdminSettingsResponse>('/admin/settings', data),

  // Audit Logs (open source)
  listAuditLogs: (params: AuditLogQuery, options: ApiGetOptions = {}) => api.get<AuditLogListResponse>('/admin/audit-logs', { ...options, params }),
  exportAuditLogs: (params: AuditLogQuery, options: ApiGetOptions = {}) => api.get<Blob>('/admin/audit-logs/export', { ...options, params, responseType: 'blob' }),
  listAuditExporters: (options: ApiGetOptions = {}) => api.get<AuditExporterListResponse>(auditExportersPath, options),
  createAuditExporter: (body: AuditExporterRequest) => api.post<AuditExporter>(auditExportersPath, body),
  updateAuditExporter: (id: number, body: AuditExporterRequest) => api.put<AuditExporter>(`${auditExportersPath}/${id}`, body),
  deleteAuditExporter: (id: number) => api.delete<AuditExporterDeleteResponse>(`${auditExportersPath}/${id}`),
  testAuditExporter: (id: number) => api.post<AuditExporterTestResponse>(`${auditExportersPath}/${id}/test`),
  getAuditIntegrity: (options: ApiGetOptions = {}) => api.get<AuditIntegrityResponse>('/admin/audit/integrity', options),

  // Package Rules
  listRules: (options: ApiGetOptions = {}) => api.get<RuleListResponse>('/admin/rules', options),
  createRule: (data: RuleRequest) => api.post<RuleRecord>('/admin/rules', data),
  updateRule: (id: number, data: RuleRequest) => api.put<RuleRecord>(`/admin/rules/${id}`, data),
  deleteRule: (id: number) => api.delete(`/admin/rules/${id}`),
  testRule: (data: RuleTestRequest) => api.post<RuleTestResponse>('/admin/rules/test', data),

  // Bandwidth report
  getBandwidthReport: (params: { range?: string; start?: string; end?: string }, options: ApiGetOptions = {}) =>
    api.get<BandwidthReportResponse>('/admin/bandwidth', { ...options, params }),

  // Package Security
  getSecurityDashboard: (options: ApiGetOptions = {}) => api.get<SecurityDashboard>('/admin/security/dashboard', options),
  getCapabilitySummary: (options: ApiGetOptions = {}) => api.get<CapabilitySummary>('/admin/capabilities/summary', options),
  listVulnerabilities: (params: SecurityQuery, options: ApiGetOptions = {}) => api.get<SecurityVulnerabilityPage>('/admin/security/vulnerabilities', { ...options, params }),
  listVulnerablePackages: (params: SecurityBaseQuery, options: ApiGetOptions = {}) => api.get<SecurityPackagePage>('/admin/security/packages', { ...options, params }),
  listSuggestions: (params: SecurityBaseQuery, options: ApiGetOptions = {}) => api.get<SecuritySuggestionPage>('/admin/security/suggestions', { ...options, params }),
  approveSuggestion: (vulnerabilityID: number, data: ApproveSuggestionRequest) => api.post<ApproveSuggestionResponse>(`/admin/security/suggestions/${vulnerabilityID}/approve`, data),
  dismissSuggestion: (vulnerabilityID: number) => api.post<DismissSuggestionResponse>(`/admin/security/suggestions/${vulnerabilityID}/dismiss`),
  triggerSecurityScan: () => api.post<SecurityScanResponse>('/admin/security/scan'),
  importVulnerabilities: (formData: FormData) => api.post<SecurityImportResponse>('/admin/security/import', formData, { headers: { 'Content-Type': 'multipart/form-data' } }),

  // Supply-chain quarantine
  listQuarantineEvents: (params: QuarantineQuery, options: ApiGetOptions = {}) => api.get<QuarantineEventListResponse>('/admin/quarantine/events', { ...options, params }),
  listQuarantineApprovals: (params: QuarantineQuery, options: ApiGetOptions = {}) => api.get<QuarantineApprovalListResponse>('/admin/quarantine/approvals', { ...options, params }),
  approveQuarantine: (data: { ecosystem: string; package: string; version: string; reason: string }) =>
    api.post<QuarantineApproveResponse>('/admin/quarantine/approve', data),
  revokeQuarantineApproval: (id: number, data: { reason: string }) =>
    api.delete<QuarantineRevokeResponse>(`/admin/quarantine/approvals/${id}`, { data }),

  // Known-malicious blocklist (open-source, DIRECTION Task 2)
  getBlocklistStatus: (options: ApiGetOptions = {}) => api.get<BlocklistStatusResponse>('/admin/blocklist/status', options),
  /** Checks one served ecosystem, or every one, now; full also reads the whole change feed. */
  triggerBlocklistSync: (body: BlocklistSyncRequest = {}) => api.post<BlocklistSyncResponse>('/admin/blocklist/sync', body),
  listBlocklistOverrides: (options: ApiGetOptions = {}) => api.get<BlocklistOverridesResponse>('/admin/blocklist/overrides', options),
  createBlocklistOverride: (data: { ecosystem: string; package: string; version: string; reason: string }) =>
    api.post<CreatedMalwareOverride>('/admin/blocklist/overrides', data),
  revokeBlocklistOverride: (id: number, data: { reason: string }) =>
    api.delete<BlocklistRevokeOverrideResponse>(`/admin/blocklist/overrides/${id}`, { data }),

  // Projects
  listProjects: (options: ApiGetOptions = {}) => api.get<ProjectListResponse>('/admin/projects', options),
  createProject: (data: CreateProjectRequest) => api.post<CreateProjectResponse>('/admin/projects', data),
  getProject: (id: number, options: ApiGetOptions = {}) => api.get<ProjectDetail>(`/admin/projects/${id}`, options),
  updateProject: (id: number, data: UpdateProjectRequest) => api.put<Project>(`/admin/projects/${id}`, data),
  deleteProject: (id: number) => api.delete<DeleteProjectResponse>(`/admin/projects/${id}`),
  listProjectPackages: (id: number, params: ProjectPackageQuery, options: ApiGetOptions = {}) => api.get<ProjectPackagesResponse>(`/admin/projects/${id}/packages`, { ...options, params }),
  regenerateProjectToken: (id: number) => api.post<RegenerateProjectTokenResponse>(`/admin/projects/${id}/token`),
  exportSbom: (id: number, params: ProjectSBOMQuery, options: ApiGetOptions = {}) => api.get<Blob>(`/admin/projects/${id}/sbom`, { ...options, params, responseType: 'blob' }),
  complianceProfile: (options: ApiGetOptions = {}) => api.get<ComplianceProfile>('/admin/compliance/profile', options),
  listSnapshots: (options: ApiGetOptions = {}) => api.get<SnapshotListResponse>('/admin/snapshots', options),
  getSnapshot: (id: number, options: ApiGetOptions = {}) => api.get<SnapshotDetailResponse>(`/admin/snapshots/${id}`, options),
  createSnapshot: (body: { name: string; note?: string }) => api.post<Snapshot>('/admin/snapshots', body),
  activateSnapshot: (snapshotId: number) => api.put<SnapshotActivateResponse>('/admin/snapshots/active', { snapshot_id: snapshotId }),
  deleteSnapshot: (id: number) => api.delete<SnapshotDeleteResponse>(`/admin/snapshots/${id}`),
  exportSnapshot: (id: number, options: ApiGetOptions = {}) => api.get<Blob>(`/admin/snapshots/${id}/export`, { ...options, responseType: 'blob' }),
  importSnapshot: (manifest: string, name?: string) => api.post<Snapshot>('/admin/snapshots/import', manifest, {
    params: name ? { name } : undefined,
    headers: { 'Content-Type': 'application/json' },
  }),
}

// Setup wizard (no auth)
export interface SetupRequired {
  kind: 'setup-required'
  tokenRequired: boolean
  /** The port the server listens on now. */
  listenPort: number
  /** The command that prints the bootstrap token on this server. */
  tokenCommand: string
  /** A configuration file already exists and setup will replace it. */
  configExists: boolean
  /** The automatic cache size, in GiB, on the default cache disk; null when the server does not report it. */
  cacheAutomaticSizeGB: number | null
}

export type SetupDecision = { kind: 'configured' } | SetupRequired

function decodeSetupStatus(value: unknown): SetupDecision {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('Invalid setup status response')
  }
  const status = value as Record<string, unknown>
  if (typeof status.needs_setup !== 'boolean' || typeof status.token_required !== 'boolean') {
    throw new TypeError('Invalid setup status response')
  }
  if (!status.needs_setup) return { kind: 'configured' }
  const port = status.listen_port
  const command = status.token_command
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new TypeError('Invalid setup status response')
  }
  // Shown for the operator to copy, so only the command it is meant to be.
  if (typeof command !== 'string' || command.length > 300
    || !/^depsilo setup token(?: .+)?$/.test(command) || /\p{Cc}/u.test(command)) {
    throw new TypeError('Invalid setup status response')
  }
  if (typeof status.config_exists !== 'boolean') throw new TypeError('Invalid setup status response')
  const automaticSize = status.cache_automatic_size_gb
  return {
    kind: 'setup-required',
    tokenRequired: status.token_required,
    listenPort: port,
    tokenCommand: command,
    configExists: status.config_exists,
    cacheAutomaticSizeGB: typeof automaticSize === 'number' && Number.isInteger(automaticSize) && automaticSize >= 0 ? automaticSize : null,
  }
}

export const setupApi = {
  getStatus: async (): Promise<SetupDecision> => {
    const response = await api.get<unknown>('/setup/status')
    return decodeSetupStatus(response.data)
  },
  complete: (data: SetupRequest, bootstrapToken?: string) => api.post<SetupCompleteResponse>('/setup/complete', data, {
    headers: bootstrapToken ? { 'X-Depsilo-Bootstrap-Token': bootstrapToken } : undefined,
  }),
}

export const webhookApi = {
  list:   (options: ApiGetOptions = {}) => api.get<WebhookConfig[]>('/admin/webhooks', options),
  create: (data: Partial<WebhookConfig>) => api.post<WebhookConfig>('/admin/webhooks', data),
  update: (id: number, data: Partial<WebhookConfig>) => api.put<WebhookAck>(`/admin/webhooks/${id}`, data),
  delete: (id: number) => api.delete<WebhookAck>(`/admin/webhooks/${id}`),
  test:   (id: number) => api.post<WebhookAck>(`/admin/webhooks/${id}/test`),
}

export default api
