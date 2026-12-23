// Package api owns every HTTP route that serves no packages: /api/v1, MCP,
// health, metrics and the compiler cache. RegisterRoutes mounts every
// handler with its permission level, and this package itself holds first-run
// setup, sign-in, the compiler-cache protocols, metrics and readiness. The
// management handlers are in api/admin, the anonymous ones and MCP in
// api/public, and the response bodies in api/contract.
package api

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"depsilo/internal/accesslog"
	"depsilo/internal/api/admin"
	"depsilo/internal/api/contract"
	"depsilo/internal/api/public"
	"depsilo/internal/asyncruntime"
	"depsilo/internal/audit"
	"depsilo/internal/blocklist"
	"depsilo/internal/cache"
	"depsilo/internal/cacheindex"
	"depsilo/internal/compilecache"
	"depsilo/internal/config"
	"depsilo/internal/distribution"
	"depsilo/internal/exposure"
	"depsilo/internal/identity"
	"depsilo/internal/middleware"
	"depsilo/internal/notify"
	"depsilo/internal/quarantine"
	"depsilo/internal/rules"
	"depsilo/internal/security"
	"depsilo/internal/servetls"
	"depsilo/internal/snapshot"
	"depsilo/internal/sysmetrics"
	"depsilo/internal/traffic"
	"depsilo/internal/upstream"
	"depsilo/internal/upstreamupdates"
	"depsilo/internal/version"
)

var startTime = time.Now()

// Deps holds shared dependencies for route registration.
//
// Pools is keyed by ecosystem name ("pypi", "apt", ...); Ecosystems
// is the ordered list used by UIs to render upstreams deterministically.
// See docs/adr/0001-pools-map.md.
type Deps struct {
	LifecycleContext context.Context
	DB               *gorm.DB
	Storage          cache.Storage
	Config           *config.Config
	ConfigStore      *config.Store
	Identity         *identity.Registry
	// Cascade is the cascade state the server runs with; Admin changes it
	// without a restart.
	Cascade          admin.CascadeRuntime
	Pools            map[string]*upstream.Pool
	UpstreamRegistry *upstream.Registry
	Ecosystems       []string
	// ServedEcosystems are the ecosystems whose package routes answer from
	// this instance, as discovery and Quick Start report them: Ecosystems,
	// except in isolated mode, which serves PyPI alone.
	ServedEcosystems []string
	CacheMgr         *cache.Manager
	CacheRetention   *cache.Retention
	CompileCache     CompileCacheRouteDependencies
	IndexRefresher   upstreamupdates.Refresher
	EventBus         *cache.EventBus
	RulesStore       *rules.Store
	RulesEngine      *rules.Engine
	// PolicyStatusProvider is a read-only snapshot seam shared by readiness,
	// Admin status, and Prometheus telemetry. It must not refresh the store.
	PolicyStatusProvider PolicyStatusProvider
	SecurityScanner      *security.Scanner
	SecurityCatalog      *security.AdvisoryCatalog
	WebhookNotifier      *notify.Notifier
	// QuarantineStore is the supply-chain quarantine helper exposed via
	// admin endpoints for events / approvals. Separate from the
	// adapter-side gate bound to each request by the server's adapter
	// RequestScope; this is the admin-control-plane access path.
	QuarantineStore *quarantine.Store
	// QuarantinePolicy is the resolved minimum-release-age policy. It reports
	// which ecosystems have an end-to-end source-bound gate for the capability
	// summary; nil in isolated tests.
	QuarantinePolicy *quarantine.Policy
	// QuarantineApprovalsEnabled is true only when at least one source-bound
	// minimum-release-age threshold is active. Historical approvals stay
	// readable/revocable while creation is disabled.
	QuarantineApprovalsEnabled bool
	// BlocklistStore / BlocklistSyncer power the known-malicious
	// blocklist admin endpoints (status / manual sync / overrides).
	// Both nil when [supply_chain.blocklist] enabled = false; the syncer is
	// also nil in isolated mode and when no served ecosystem has a dataset.
	// BlocklistServed lists the dataset ecosystems this instance serves.
	BlocklistStore    *blocklist.Store
	SnapshotStore     *snapshot.Store
	DistributionStore *distribution.Store
	AuditForwarder    *audit.Forwarder
	AuditAnchor       *audit.Anchor
	BlocklistSyncer   *blocklist.Syncer
	BlocklistMode     string
	BlocklistServed   []string
	Tasks             asyncruntime.Submitter

	// TrafficMeter is the process-wide client/origin byte-rate meter. Nil in
	// isolated tests; the /now response then falls back to client-side values.
	TrafficMeter *traffic.Meter
	// DependencyUsage reports lifecycle evidence outside the retained log windows.
	DependencyUsage accesslog.UsageReader
	// Runtime is the shared process/storage sampler owned by the server.
	Runtime *sysmetrics.Sampler
	// PublicClients records the clients that reach this instance from public
	// networks; its middleware runs on every route. Nil in isolated tests,
	// where the record stays empty.
	PublicClients *exposure.Monitor
	// HTTPS reports the state of the service's own certificate; nil in
	// isolated tests, where the dashboard reports plain HTTP.
	HTTPS func() servetls.Status

	// CacheMaxBytes is the package cache size of this run, automatic or
	// fixed; CacheSizeAutomatic says which. Zero falls back to the fixed
	// [cache] max_size_gb.
	CacheMaxBytes      int64
	CacheSizeAutomatic bool
}

// CompileCacheRouteDependencies is the coherent handler-facing view of the
// optional compiler-cache runtime. Disabled routes remain registered with a
// nil Service so package-client misses can never fall through to the SPA.
type CompileCacheRouteDependencies struct {
	Enabled    bool
	PublicURL  string
	Service    *compilecache.Service
	Authorizer *compilecache.Authorizer
}

// cacheMaxBytes is the package cache size the server runs with.
func (deps Deps) cacheMaxBytes() int64 {
	if deps.CacheMaxBytes > 0 {
		return deps.CacheMaxBytes
	}
	if deps.Config != nil && deps.Config.Cache.MaxSizeGB > 0 {
		return int64(deps.Config.Cache.MaxSizeGB) << 30
	}
	return 0
}

func RegisterRoutes(r *gin.Engine, deps Deps) {
	// Public routes
	offline := deps.Config != nil && deps.Config.Offline.Enabled
	r.GET("/health", healthHandlerFor(offline))
	r.GET("/live", healthHandlerFor(offline))
	r.GET("/ready", readinessHandler(deps.DB, deps.Storage, deps.PolicyStatusProvider))
	r.GET("/metrics", MetricsHandler())

	// Stock ccache remote-storage data plane. The route remains registered
	// while disabled so the SPA fallback never returns HTML as a false hit.
	ccacheHandler := NewCCacheHandler(deps.CompileCache.Enabled, deps.CompileCache.Service, deps.CompileCache.Authorizer)
	ccacheGroup := r.Group("/ccache/v1/:namespace")
	ccacheGroup.Any("/*key", ccacheHandler.Handle)
	// sccache uses a narrow WebDAV Adapter over the same quota/LRU/storage
	// Module. Keep this route registered while disabled for the same SPA-safety
	// reason as the ccache route above.
	sccacheHandler := NewSCCacheHandler(deps.CompileCache.Enabled, deps.CompileCache.Service, deps.CompileCache.Authorizer)
	sccacheGroup := r.Group("/sccache/v1/:namespace")
	sccacheGroup.Any("/*path", sccacheHandler.Handle)
	sccacheGroup.Handle(methodPropfind, "/*path", sccacheHandler.Handle)
	sccacheGroup.Handle(methodMkcol, "/*path", sccacheHandler.Handle)

	apiV1 := r.Group("/api/v1")

	// Self-describing endpoints for AI agents + automation (no auth)
	discoverHandler := public.NewDiscoverHandler(deps.ServedEcosystems)
	discoverHandler.SetIsolated(offline)
	apiV1.GET("/discover", discoverHandler.Discover)
	apiV1.GET("/agent-prompt", discoverHandler.AgentPrompt)

	// Transparent project-integration prompt: users paste this into their
	// coding LLM and review Dockerfile/CI/build-script edits that name Depsilo
	// and its URL. Different audience from agent-prompt, which configures a
	// developer's local machine. Like the agent prompt, it tells the agent to
	// leave alone the ecosystems this instance does not serve.
	integrationPromptHandler := public.NewIntegrationPromptHandler(deps.ServedEcosystems)
	integrationPromptHandler.SetIsolated(offline)
	apiV1.GET("/integration-prompt", integrationPromptHandler.Get)

	// Public stats. The same handler builds the MCP stats resource in-process,
	// so both interfaces keep one response contract without HTTP self-fetching.
	statsHandler := public.NewStatsHandler(deps.DB, deps.Storage, deps.Pools, deps.Ecosystems, deps.Config.ExtraIndexes, deps.Config.AccessLog.RollupEnabled)
	statsHandler.SetIsolated(offline)
	statsHandler.SetServedEcosystems(deps.ServedEcosystems)
	apiV1.GET("/stats", statsHandler.GetStats)
	apiV1.GET("/latency-series", statsHandler.GetLatencySeries)

	// Model Context Protocol endpoint — JSON-RPC 2.0 over Streamable HTTP.
	// AI clients (Claude Code, Cursor, etc.) POST initialize / tools/list /
	// tools/call / resources/read / prompts/get here. GET and DELETE are part
	// of the transport but unsupported, so they answer 405 instead of falling
	// through as an unknown route; they sit behind the same authentication.
	mcpHandler := public.NewMCPHandler(deps.DB, deps.ServedEcosystems, deps.Config.AccessLog.RollupEnabled, statsHandler)
	mcpHandler.SetDiscover(discoverHandler)
	mcpGroup := r.Group(
		"/mcp",
		middleware.Authenticate(deps.Config.Auth.JWTSecret, deps.DB),
		middleware.ReadRequired(),
	)
	mcpGroup.POST("", mcpHandler.Handle)
	mcpGroup.GET("", mcpHandler.MethodNotAllowed)
	mcpGroup.DELETE("", mcpHandler.MethodNotAllowed)

	// Live "Now" strip — polled every 5s by authenticated Admin clients.
	// It includes the most recent request identity, so it must not share the
	// anonymous public status boundary. Reuses StatsHandler's startTime so
	// uptime values agree across endpoints.
	nowHandler := public.NewNowHandler(deps.DB, deps.Pools, statsHandler.StartTime(), deps.TrafficMeter)

	// Package inventory and request history belong to authenticated Operators.
	// Keep this group separate from the anonymous public status pages.
	packageHistoryRead := apiV1.Group("")
	packageHistoryRead.Use(middleware.Authenticate(deps.Config.Auth.JWTSecret, deps.DB))
	packageHistoryRead.Use(middleware.ReadRequired())
	packageHistoryRead.GET("/now", nowHandler.Get)

	pkgHandler := public.NewPackagesHandler(deps.DB)
	packageHistoryRead.GET("/packages", pkgHandler.List)
	packageHistoryRead.GET("/packages/:type/:name", pkgHandler.Detail)

	// Real-time events (SSE)
	eventsHandler := public.NewEventsHandler(deps.EventBus)
	packageHistoryRead.GET("/events/stream", eventsHandler.Stream)

	// Setup wizard (no auth required)
	setupHandler := NewSetupHandler(deps.Config, deps.DB)
	// Discovery reports whether first-run setup is pending. It gets that one
	// fact, read under the lock setup completion holds while it changes it.
	discoverHandler.SetSetupRequired(setupHandler.NeedsSetup)
	apiV1.GET("/setup/status", setupHandler.Status)
	apiV1.POST("/setup/complete", setupHandler.Complete)

	// Auth routes
	authHandler := NewAuthHandler(deps.DB, deps.Config.Auth)
	authGroup := apiV1.Group("/auth")
	authGroup.POST("/login", authHandler.Login)
	authGroup.POST("/logout", middleware.OptionalLogoutPrincipal(deps.Config.Auth.JWTSecret, deps.DB), authHandler.Logout)
	authGroup.GET("/me", middleware.Authenticate(deps.Config.Auth.JWTSecret, deps.DB), authHandler.Me)
	authGroup.POST("/refresh", middleware.JWTOnly(deps.Config.Auth.JWTSecret, deps.DB), authHandler.Refresh)
	oidcHandler := NewOIDCHandler(deps.Identity, deps.DB, deps.Config.Auth)
	oidcHandler.ConfigureDraftPreview(deps.ConfigStore)
	authGroup.GET("/providers", oidcHandler.Providers)
	authGroup.POST("/oidc/start", oidcHandler.Start)
	authGroup.GET("/oidc/:provider_id/callback", oidcHandler.Callback)
	authGroup.POST("/identity/complete", middleware.OptionalLogoutPrincipal(deps.Config.Auth.JWTSecret, deps.DB), oidcHandler.Complete)
	authGroup.POST("/identity/resolve", oidcHandler.Resolve)
	authGroup.POST("/identity/cancel", oidcHandler.Cancel)
	authGroup.POST("/ldap/login", oidcHandler.LDAPLogin)
	authGroup.GET("/identities", middleware.JWTOnly(deps.Config.Auth.JWTSecret, deps.DB), oidcHandler.Identities)
	authGroup.POST("/identities/link", middleware.JWTOnly(deps.Config.Auth.JWTSecret, deps.DB), oidcHandler.Link)
	authGroup.POST("/identities/ldap/link", middleware.JWTOnly(deps.Config.Auth.JWTSecret, deps.DB), oidcHandler.LDAPLink)
	authGroup.POST("/identities/:id/unlink", middleware.JWTOnly(deps.Config.Auth.JWTSecret, deps.DB), oidcHandler.Unlink)

	// Admin routes require authentication and an explicit capability.
	adminGroup := apiV1.Group("/admin")
	adminGroup.Use(middleware.Authenticate(deps.Config.Auth.JWTSecret, deps.DB))
	adminRead := adminGroup.Group("")
	adminRead.Use(middleware.ReadRequired())
	adminWrite := adminGroup.Group("")
	adminWrite.Use(middleware.WriteRequired())

	// A content-verified set is served on the PyPI route only after an explicit
	// activation. Keep disabled responses authenticated.
	distributionHandler := admin.NewDistributionHandler(deps.DistributionStore, deps.DB)
	adminRead.GET("/distribution/sets", distributionHandler.List)
	adminRead.GET("/distribution/sets/:id", distributionHandler.Get)
	adminRead.GET("/distribution/active", distributionHandler.Active)
	distributionWrites := adminWrite.Group("/distribution", admin.AdminRoleRequired())
	distributionWrites.POST("/sets", distributionHandler.Stage)
	distributionWrites.PUT("/sets/:id/objects/:digest", distributionHandler.Put)
	distributionWrites.POST("/sets/:id/verify", distributionHandler.Verify)
	distributionWrites.POST("/sets/:id/activate", distributionHandler.Activate)
	distributionWrites.DELETE("/active/:name", distributionHandler.Deactivate)
	distributionWrites.DELETE("/sets/:id", distributionHandler.Delete)
	distributionWrites.POST("/prune", distributionHandler.Prune)
	// Export signs with the instance transfer key, so it is admin-only even
	// though it does not mutate the catalog.
	distributionWrites.GET("/sets/:id/bundle", distributionHandler.Export)
	distributionWrites.POST("/import", distributionHandler.Import)

	// First-project onboarding is authenticated because its status exposes a
	// narrow view of package request history. Existing deployments default to
	// completed when no durable onboarding state exists.
	onboardingHandler := NewOnboardingHandler(deps.DB)
	adminRead.GET("/onboarding/status", onboardingHandler.Status)
	adminWrite.PUT("/onboarding", onboardingHandler.Update)
	dockerBootstrapHandler := admin.NewDockerBootstrapHandler(deps.ConfigStore)
	adminRead.GET("/docker/bootstrap", dockerBootstrapHandler.Get)
	adminWrite.POST("/docker/bootstrap", dockerBootstrapHandler.Enable)

	// Dashboard
	dashHandler := admin.NewDashboardHandler(deps.DB, deps.Pools, deps.Ecosystems, deps.Config.AccessLog.RollupEnabled, deps.cacheMaxBytes(), deps.Config.Cache.LRUThreshold, deps.DependencyUsage)
	dashHandler.SetPublicClients(deps.PublicClients)
	dashHandler.SetHTTPS(deps.HTTPS)
	dashHandler.SetIsolated(offline)
	adminRead.GET("/dashboard", dashHandler.GetDashboard)
	adminRead.GET("/dashboard/recent-downloads", dashHandler.GetRecentDownloads)
	adminRead.GET("/dashboard/trends", dashHandler.GetTrends)
	adminRead.GET("/dashboard/breakdown", dashHandler.GetBreakdown)

	// Runtime resources (CPU / memory / cache storage / disk) for the Overview.
	runtimeHandler := admin.NewRuntimeHandler(
		deps.DB,
		deps.Runtime,
		deps.Config.Storage.Type,
		deps.Config.Storage.Path,
		deps.cacheMaxBytes(),
	)
	adminRead.GET("/runtime", runtimeHandler.Get)

	// Policy freshness is an authenticated operational status surface. The
	// package-policy middleware remains on the request path; this endpoint only
	// reads its last-known status and never forces a database refresh.
	policyHandler := admin.NewPolicyHandler(deps.PolicyStatusProvider)
	adminRead.GET("/policy/status", policyHandler.Status)

	// Clients from public networks: the record of the running process, which
	// the dashboard reports too, and an administrator's durable, audited
	// acknowledgement that the exposure is intended.
	publicClientsHandler := admin.NewPublicClientsHandler(deps.PublicClients)
	adminRead.GET("/public-clients", publicClientsHandler.Get)
	adminWrite.POST("/public-clients/acknowledgement", publicClientsHandler.Acknowledge)
	adminWrite.DELETE("/public-clients/acknowledgement", publicClientsHandler.Withdraw)

	// Bandwidth report
	bandwidthHandler := admin.NewBandwidthHandler(deps.DB, deps.Config.AccessLog.RollupEnabled)
	adminRead.GET("/bandwidth", bandwidthHandler.GetReport)

	// Cache management
	cacheHandler := admin.NewCacheHandler(deps.DB, deps.CacheRetention, deps.cacheMaxBytes(), deps.Config.Cache.LRUThreshold)
	cacheHandler.SetIndexRefresher(deps.IndexRefresher, cacheindex.Routes{
		ExtraIndexes: deps.Config.ExtraIndexes, Docker: deps.Config.Docker,
	})
	if deps.CacheMgr != nil {
		cacheHandler.SetTransferReader(deps.CacheMgr.TransferSnapshots)
		cacheHandler.SetPackagePurger(deps.CacheMgr, purgeableEcosystems(deps.Ecosystems, deps.Config.ExtraIndexes))
	}
	adminRead.GET("/cache", cacheHandler.List)
	adminRead.GET("/cache/transfers", cacheHandler.ListTransfers)
	adminRead.GET("/cache/indexes", cacheHandler.ListIndexes)
	adminRead.GET("/cache/distribution", cacheHandler.GetDistribution)
	adminRead.GET("/cache/cleanup/preview", cacheHandler.PreviewCleanup)
	adminWrite.DELETE("/cache/:id", cacheHandler.Delete)
	adminWrite.POST("/cache/cleanup", cacheHandler.Cleanup)
	adminWrite.POST("/cache/indexes/:id/refresh", cacheHandler.RefreshIndex)
	adminWrite.POST("/cache/packages/purge", cacheHandler.PurgePackage)

	// Cache warmup
	warmupHandler := admin.NewWarmupHandler(deps.Tasks, deps.CacheMgr, deps.Pools, deps.Config, deps.DB)
	adminWrite.POST("/cache/warmup", warmupHandler.Warmup)
	adminRead.GET("/cache/warmup/:id", warmupHandler.Status)
	adminWrite.DELETE("/cache/warmup/:id", warmupHandler.Cancel)
	adminWrite.POST("/cache/warmup/:id/retry", warmupHandler.Retry)

	// Compiler cache is a separate data domain from package cache. Its machine
	// credentials can only access one compiler-cache namespace and grant no Admin API
	// authority.
	compileCacheHandler := admin.NewCompileCacheHandler(
		deps.DB,
		deps.CompileCache.Service,
		deps.CompileCache.Enabled,
		deps.CompileCache.PublicURL,
	)
	adminRead.GET("/compile-cache/status", compileCacheHandler.Status)
	adminRead.GET("/compile-cache/credentials", compileCacheHandler.ListCredentials)
	adminWrite.POST("/compile-cache/credentials", middleware.CredentialManagementRequired(), compileCacheHandler.CreateCredential)
	adminWrite.DELETE("/compile-cache/credentials/:id", middleware.CredentialManagementRequired(), compileCacheHandler.DeleteCredential)
	adminWrite.POST("/compile-cache/cleanup", compileCacheHandler.Cleanup)

	// Upstream management
	upstreamHandler := admin.NewUpstreamHandler(deps.UpstreamRegistry)
	adminRead.GET("/upstreams", upstreamHandler.List)
	adminWrite.POST("/upstreams", upstreamHandler.Create)
	adminWrite.PUT("/upstreams/:id", upstreamHandler.Update)
	adminWrite.DELETE("/upstreams/:id", upstreamHandler.Delete)
	adminWrite.POST("/upstreams/:id/check", upstreamHandler.Check)
	adminWrite.POST("/upstreams/restore-builtin", upstreamHandler.RestoreBuiltin)

	// Cascade deployment topology (peer URLs and names; never tokens).
	cascadeHandler := admin.NewCascadeHandler(deps.Cascade, deps.UpstreamRegistry)
	adminRead.GET("/cascade", cascadeHandler.Info)
	cascadeConfigHandler := admin.NewCascadeConfigHandler(deps.ConfigStore, deps.UpstreamRegistry, deps.Cascade)
	adminRead.GET("/cascade/config", cascadeConfigHandler.Get)
	adminWrite.PUT("/cascade/config", middleware.CredentialManagementRequired(), cascadeConfigHandler.Update)
	// Pairing reveals the shared token, so it needs credential management.
	adminWrite.POST("/cascade/pairing", middleware.CredentialManagementRequired(), cascadeConfigHandler.Pairing)
	adminWrite.POST("/cascade/join", middleware.CredentialManagementRequired(), cascadeConfigHandler.Join)

	// Upstream latency history
	latencyHandler := admin.NewLatencyHandler(deps.DB)
	adminRead.GET("/upstreams/latency", latencyHandler.GetLatencySeries)
	adminRead.GET("/upstreams/:id/latency", latencyHandler.GetLatencyHistory)

	// Access logs
	logHandler := admin.NewAccessLogHandler(deps.DB)
	adminRead.GET("/logs", logHandler.List)
	adminRead.GET("/logs/export", logHandler.Export)
	adminRead.GET("/logs/:id", logHandler.Detail)

	// User management
	userHandler := admin.NewUserHandler(deps.DB)
	adminRead.GET("/users", userHandler.List)
	adminWrite.POST("/users", middleware.CredentialManagementRequired(), userHandler.Create)
	adminWrite.PUT("/users/:id", middleware.CredentialManagementRequired(), userHandler.Update)
	adminWrite.DELETE("/users/:id", middleware.CredentialManagementRequired(), userHandler.Delete)

	// API Tokens
	tokenHandler := admin.NewTokenHandler(deps.DB)
	adminRead.GET("/tokens", tokenHandler.List)
	adminWrite.POST("/tokens", middleware.CredentialManagementRequired(), tokenHandler.Create)
	adminWrite.DELETE("/tokens/:id", middleware.CredentialManagementRequired(), tokenHandler.Delete)

	// System authentication configuration is visible only to administrators.
	adminWrite.POST("/authentication/check", admin.AdminRoleRequired(), middleware.CredentialManagementRequired(), oidcHandler.Check)
	adminWrite.POST("/authentication/trial", admin.AdminRoleRequired(), middleware.CredentialManagementRequired(), oidcHandler.StartTrial)
	adminWrite.POST("/authentication/ldap/check", admin.AdminRoleRequired(), middleware.CredentialManagementRequired(), oidcHandler.LDAPCheck)
	adminWrite.POST("/authentication/ldap/trial", admin.AdminRoleRequired(), middleware.CredentialManagementRequired(), oidcHandler.LDAPTrial)
	authenticationSources := admin.NewAuthenticationSourceHandler(deps.ConfigStore)
	adminRead.GET("/authentication/sources", admin.AdminRoleRequired(), authenticationSources.List)
	adminWrite.POST("/authentication/sources", admin.AdminRoleRequired(), middleware.CredentialManagementRequired(), authenticationSources.Create)
	adminWrite.PUT("/authentication/sources/:id", admin.AdminRoleRequired(), middleware.CredentialManagementRequired(), authenticationSources.Update)
	adminWrite.DELETE("/authentication/sources/:id", admin.AdminRoleRequired(), middleware.CredentialManagementRequired(), authenticationSources.Delete)
	adminWrite.POST("/authentication/sources/:id/restore", admin.AdminRoleRequired(), middleware.CredentialManagementRequired(), authenticationSources.Restore)
	authenticationImpact := admin.NewAuthenticationSourceImpactHandler(deps.ConfigStore, deps.DB, deps.Identity)
	adminRead.GET("/authentication/sources/:id/impact", admin.AdminRoleRequired(), middleware.CredentialManagementRequired(), authenticationImpact.Get)

	// Settings
	settingsHandler := admin.NewSettingsHandler(deps.ConfigStore)
	if deps.Config != nil {
		settingsHandler.SetCacheRuntime(admin.NewCacheRuntime(deps.DB, deps.cacheMaxBytes(), deps.CacheSizeAutomatic, deps.Config.Cache.EcosystemSharePercent))
	}
	adminRead.GET("/settings", settingsHandler.Get)
	adminWrite.PUT("/settings", settingsHandler.Update)

	// Webhook notifications
	webhookHandler := admin.NewWebhookHandler(deps.DB, deps.WebhookNotifier)
	adminRead.GET("/webhooks", webhookHandler.List)
	adminWrite.POST("/webhooks", webhookHandler.Create)
	adminWrite.PUT("/webhooks/:id", webhookHandler.Update)
	adminWrite.DELETE("/webhooks/:id", webhookHandler.Delete)
	adminWrite.POST("/webhooks/:id/test", webhookHandler.Test)

	// Audit logs, rules engine, and the security intelligence dashboard.
	auditHandler := admin.NewAuditHandler(deps.DB)
	auditHandler.SetAnchor(deps.AuditAnchor)
	adminRead.GET("/audit-logs", auditHandler.List)
	adminRead.GET("/audit-logs/export", auditHandler.Export)
	adminRead.GET("/audit/integrity", auditHandler.Integrity)

	// SIEM audit routing (ADR-0004 T2): forward the audit stream to external
	// collectors.
	auditExporterHandler := admin.NewAuditExporterHandler(deps.DB, deps.AuditForwarder)
	adminRead.GET("/audit/exporters", auditExporterHandler.List)
	adminWrite.POST("/audit/exporters", auditExporterHandler.Create)
	adminWrite.PUT("/audit/exporters/:id", auditExporterHandler.Update)
	adminWrite.DELETE("/audit/exporters/:id", auditExporterHandler.Delete)
	adminWrite.POST("/audit/exporters/:id/test", auditExporterHandler.Test)
	upstreamUpdateHandler := admin.NewUpstreamUpdateHandler(deps.DB)
	adminRead.GET("/upstream-updates", upstreamUpdateHandler.List)

	rulesHandler := admin.NewRulesHandler(deps.RulesStore, deps.RulesEngine)
	adminRead.GET("/rules", rulesHandler.List)
	adminRead.POST("/rules/test", rulesHandler.Test)
	adminWrite.POST("/rules", rulesHandler.Create)
	adminWrite.PUT("/rules/:id", rulesHandler.Update)
	adminWrite.DELETE("/rules/:id", rulesHandler.Delete)

	var invalidateSecurityRules func()
	if deps.RulesEngine != nil {
		invalidateSecurityRules = deps.RulesEngine.InvalidateCache
	}
	securityHandler := admin.NewSecurityHandlerWithContext(
		deps.LifecycleContext,
		deps.DB,
		deps.SecurityScanner,
		deps.SecurityCatalog,
		invalidateSecurityRules,
	)
	adminRead.GET("/security/dashboard", securityHandler.Dashboard)
	adminRead.GET("/security/vulnerabilities", securityHandler.ListVulnerabilities)
	adminRead.GET("/security/packages", securityHandler.ListPackages)
	adminRead.GET("/security/suggestions", securityHandler.ListSuggestions)
	adminWrite.POST("/security/suggestions/:vuln_id/approve", securityHandler.ApproveSuggestion)
	adminWrite.POST("/security/suggestions/:vuln_id/dismiss", securityHandler.DismissSuggestion)
	adminWrite.POST("/security/scan", securityHandler.TriggerScan)
	adminWrite.POST("/security/import", securityHandler.ImportData)

	// Supply-chain quarantine — minimum-release-age event log +
	// operator approvals. See ADR-0003.
	quarantineHandler := admin.NewQuarantineHandler(deps.DB, deps.QuarantineStore, deps.QuarantineApprovalsEnabled)
	adminRead.GET("/quarantine/events", quarantineHandler.ListEvents)
	adminRead.GET("/quarantine/approvals", quarantineHandler.ListApprovals)
	adminWrite.POST("/quarantine/approve", quarantineHandler.Approve)
	adminWrite.DELETE("/quarantine/approvals/:id", quarantineHandler.Revoke)

	// Known-malicious blocklist (DIRECTION Task 2) — sync status,
	// manual refresh, and 24h-expiring false-positive overrides.
	// Open-source like quarantine; blocked and observe-mode warning
	// events surface via /quarantine/events (action = malware_blocked /
	// malware_warned).
	blocklistHandler := admin.NewBlocklistHandler(deps.BlocklistStore, deps.BlocklistSyncer, deps.BlocklistMode, offline, deps.BlocklistServed)
	adminRead.GET("/blocklist/status", blocklistHandler.Status)
	adminRead.GET("/blocklist/overrides", blocklistHandler.ListOverrides)
	adminWrite.POST("/blocklist/sync", blocklistHandler.TriggerSync)
	adminWrite.POST("/blocklist/overrides", blocklistHandler.CreateOverride)
	adminWrite.DELETE("/blocklist/overrides/:id", blocklistHandler.RevokeOverride)

	capabilityHandler := admin.NewCapabilityHandler(deps.DB, deps.Config, deps.ConfigStore, deps.Ecosystems, deps.PolicyStatusProvider, deps.BlocklistStore, deps.BlocklistMode, deps.QuarantinePolicy)
	adminRead.GET("/capabilities/summary", capabilityHandler.Summary)

	// Freeze / golden snapshots (ADR-0005 item 4). Open source like the
	// other governance primitives: promote the current cache to a snapshot,
	// export/import the manifest, and switch snapshot-only mode.
	if deps.SnapshotStore != nil {
		snapshotsHandler := admin.NewSnapshotsHandler(deps.SnapshotStore, deps.DB)
		adminRead.GET("/snapshots", snapshotsHandler.List)
		adminRead.GET("/snapshots/:id", snapshotsHandler.Get)
		adminRead.GET("/snapshots/:id/export", snapshotsHandler.Export)
		adminWrite.POST("/snapshots", snapshotsHandler.Create)
		adminWrite.POST("/snapshots/import", snapshotsHandler.Import)
		adminWrite.PUT("/snapshots/active", snapshotsHandler.Activate)
		adminWrite.DELETE("/snapshots/:id", snapshotsHandler.Delete)
	}

	projectsHandler := admin.NewProjectsHandler(deps.DB)
	if deps.Config != nil {
		projectsHandler.SetCompliance(deps.Config.Compliance)
		adminRead.GET("/compliance/profile", admin.NewComplianceHandler(deps.Config.Compliance).Profile)
	}
	adminRead.GET("/projects", projectsHandler.List)
	adminRead.GET("/projects/:id", projectsHandler.Detail)
	adminRead.GET("/projects/:id/packages", projectsHandler.ListPackages)
	adminRead.GET("/projects/:id/sbom", projectsHandler.ExportSBOM)
	adminWrite.POST("/projects", projectsHandler.Create)
	adminWrite.PUT("/projects/:id", projectsHandler.Update)
	adminWrite.DELETE("/projects/:id", projectsHandler.Delete)
	adminWrite.POST("/projects/:id/token", projectsHandler.RegenerateToken)
}

func healthHandlerFor(offline bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		// Setup may move the service to a different port. Allow the setup page on
		// the old origin to inspect the status code instead of relying on an opaque
		// no-cors response, which cannot distinguish a healthy 200 from a 503.
		c.Header("Access-Control-Allow-Origin", "*")
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, contract.HealthResponse{
			Status:  "healthy",
			Version: version.Version,
			Uptime:  time.Since(startTime).String(),
			Offline: offline,
		})
	}
}
