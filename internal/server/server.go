// Package server is the composition root: StartServer builds every component
// in order, connects them and starts their background work, and Shutdown
// releases them in reverse. Behavior belongs in the packages it connects.
package server

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"depsilo/internal/accesslog"
	"depsilo/internal/adapter"
	dockeradapter "depsilo/internal/adapter/docker"
	"depsilo/internal/api"
	"depsilo/internal/asyncruntime"
	"depsilo/internal/backup"
	"depsilo/internal/cache"
	"depsilo/internal/cascade"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/ecosystem"
	"depsilo/internal/exposure"
	"depsilo/internal/identity"
	"depsilo/internal/middleware"
	"depsilo/internal/notify"
	"depsilo/internal/quarantine"
	"depsilo/internal/relay"
	"depsilo/internal/rules"
	"depsilo/internal/security"
	"depsilo/internal/servetls"
	"depsilo/internal/snapshot"
	"depsilo/internal/sysmetrics"
	"depsilo/internal/tamper"
	"depsilo/internal/traffic"
	"depsilo/internal/upstream"
	"depsilo/internal/version"
)

// newInitialAdminPassword draws the random password of an administrator
// created from DEPSILO_ADMIN_USERNAME alone. It is a variable so a test can
// supply the draws.
var newInitialAdminPassword = config.NewSecureToken

// dockerRegistryDialer opens the connections of the Docker registry clients;
// nil keeps the adapter's net.Dialer. It is a variable so a test can keep a
// registry's connections on the test machine.
var dockerRegistryDialer func(ctx context.Context, network, address string) (net.Conn, error)

// StartServer initializes all components and starts the HTTP server.
// Returns the *http.Server for lifecycle control by the caller.
// Cancelling the provided context requests an orderly server shutdown. The
// server owns a detached runtime context so HTTP handlers drain before their
// background dependencies are cancelled.
func StartServer(ctx context.Context, logLevel zap.AtomicLevel) (_ *http.Server, resultErr error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, fmt.Errorf("start server: %w", err)
	}

	// Load configuration
	cfg, err := config.LoadForServer()
	if err != nil {
		return nil, fmt.Errorf("load config: %w", err)
	}
	parsed, err := zap.ParseAtomicLevel(cfg.Server.LogLevel)
	if err != nil {
		return nil, fmt.Errorf("parse server.log_level: %w", err)
	}
	logLevel.SetLevel(parsed.Level())
	settingsStore := config.NewStore(cfg.ConfigPath, cfg, logLevel)
	// Gin defaults to debug mode when GIN_MODE is absent, which prints every
	// registered route before the useful startup summary. Production starts use
	// quiet release mode by default while preserving an explicit GIN_MODE=debug.
	if gin.Mode() == gin.DebugMode && strings.TrimSpace(os.Getenv(gin.EnvGinMode)) == "" {
		gin.SetMode(gin.ReleaseMode)
	}
	r := gin.New()
	if err := configureTrustedProxies(r, cfg.Server.TrustedProxies); err != nil {
		return nil, fmt.Errorf("configure server.trusted_proxies: %w", err)
	}
	addr := listenAddress(cfg.Server.Host, cfg.Server.Port)
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("listen on %s: %w", addr, err)
	}
	shutdownTrigger := ctx
	serverCtx, cancelServer := newServerRuntimeContext(ctx)
	started := false
	background := asyncruntime.New(serverCtx)
	resources := newServerResources(cancelServer, listener.Close)
	resources.background = background
	submitBackground := func(name string, task asyncruntime.Task) error {
		if err := background.Submit(task); err != nil {
			return fmt.Errorf("start %s: %w", name, err)
		}
		return nil
	}
	defer func() {
		if started {
			return
		}
		cleanupCtx, cancelCleanup := context.WithTimeout(context.Background(), 35*time.Second)
		cleanupErr := resources.Close(cleanupCtx)
		cancelCleanup()
		if cleanupErr == nil {
			return
		}
		resultErr = errors.Join(resultErr, fmt.Errorf("clean up failed server startup: %w", cleanupErr))
		go closeResourcesWithRetry(resources, func(err error) {
			zap.L().Warn("failed server startup cleanup attempt; retrying", zap.Error(err))
		})
	}()
	zap.L().Info("config loaded",
		zap.String("db_driver", cfg.Database.Driver),
		zap.String("storage_type", cfg.Storage.Type),
	)

	// Initialize database
	databaseLease, err := backup.HoldDatabase(cfg.Database.DSN)
	if err != nil {
		return nil, fmt.Errorf("acquire database runtime lease: %w", err)
	}
	database, err := db.Open(cfg.Database.Driver, cfg.Database.DSN)
	if err != nil {
		_ = databaseLease.Close()
		return nil, fmt.Errorf("open database: %w", err)
	}
	sqlDatabase, err := database.DB()
	if err != nil {
		_ = databaseLease.Close()
		return nil, fmt.Errorf("access database pool: %w", err)
	}
	resources.closeDatabase = newAsyncCloseAdapter(func() error {
		return errors.Join(sqlDatabase.Close(), databaseLease.Close())
	})
	if err := db.AutoMigrate(database); err != nil {
		return nil, fmt.Errorf("migrate database: %w", err)
	}
	identityManager, err := identity.NewRegistry(database, cfg.Auth)
	if err != nil {
		return nil, fmt.Errorf("initialize operator identity: %w", err)
	}
	definitions := standardEcosystemDefinitions(cfg)
	var builtInUpstreams []upstream.SeedSource
	if cfg.IsDefault {
		// No config file yet: serve the wizard's defaults until setup writes one.
		builtInUpstreams = builtInSeedSources()
	}
	bootstrap, err := upstream.ReconcileBootstrap(database, seedSources(definitions), builtInUpstreams)
	if err != nil {
		return nil, fmt.Errorf("reconcile upstream control plane: %w", err)
	}
	npmTarballKey, err := deriveActiveNPMTarballSigningKey(cfg.Auth.JWTSecret, bootstrap.ActiveEcosystems)
	if err != nil {
		return nil, fmt.Errorf("configure npm tarball provenance: %w", err)
	}
	egressPolicy, err := cfg.Egress.Policy()
	if err != nil {
		return nil, err
	}
	registryOptions := upstream.PoolOptions{Egress: egressPolicy}
	// The identity exists even while cascade is off, so turning cascade on
	// from Admin needs no restart.
	cascadeIdentity, err := resolveCascadeIdentity(database, cfg.Cascade.InstanceID)
	if err != nil {
		return nil, fmt.Errorf("configure cascade identity: %w", err)
	}
	if cfg.Cascade.Enabled {
		peers, peerErr := cascadePeerSet(cfg.Cascade, cascadeIdentity)
		if peerErr != nil {
			return nil, fmt.Errorf("configure cascade peers: %w", peerErr)
		}
		registryOptions.Peers = peers
	}
	registry, err := upstream.NewRegistryWithOptions(database, bootstrap.ActiveEcosystems, registryOptions)
	if err != nil {
		return nil, fmt.Errorf("build upstream registry: %w", err)
	}
	resources.closeRegistry = resourceCloseFunc(registry.CloseContext)
	pools := registry.Pools()
	activeDefs, err := activeDefinitions(definitions, bootstrap.ActiveEcosystems)
	if err != nil {
		return nil, err
	}
	// Build ordered ecosystem name list (defines UI iteration order)
	ecosystemNames := make([]string, 0, len(activeDefs))
	for _, eco := range activeDefs {
		ecosystemNames = append(ecosystemNames, eco.name)
	}
	if len(cfg.Docker.Registries) > 0 {
		ecosystemNames = append(ecosystemNames, "docker")
	}
	// The package routes that answer from this instance, the one answer to
	// what it serves for discover, stats, the agent prompts and the blocklist
	// sync. An isolated instance serves PyPI alone, from its active dependency
	// sets, whatever Upstreams it has (registerIsolatedRoutes mounts its
	// routes).
	servedEcosystems := ecosystemNames
	if cfg.Offline.Enabled {
		servedEcosystems = []string{"pypi"}
	}

	// A config file is considered published only alongside a durable
	// administrator. Reconcile old/interrupted states before the headless
	// bootstrap path so a missing administrator reopens recoverable setup
	// instead of creating an inaccessible random account.
	if err := api.ReconcileSetupState(database, cfg); err != nil {
		return nil, fmt.Errorf("reconcile initial administrator: %w", err)
	}
	// Interactive first-run setup creates the administrator from wizard input.
	// Configured/headless deployments with explicit environment credentials
	// retain their bootstrap behavior.
	initialAdmin, err := api.EnsureInitialAdmin(database, cfg.IsDefault, newInitialAdminPassword)
	if err != nil {
		return nil, fmt.Errorf("ensure initial administrator: %w", err)
	}

	// Access log rollup pipeline: one-shot backfill from access_logs into
	// the rollup tables (no-op if already populated), then start the
	// async batched recorder so future requests stream through it. Raw-only
	// mode revokes fine-history readiness before the recorder starts.
	if cfg.AccessLog.BackfillOnStart {
		if err := accesslog.BackfillIfEmpty(serverCtx, database); err != nil {
			zap.L().Warn("access log rollup backfill failed", zap.Error(err))
		}
	}
	if err := prepareFiveMinuteHistory(serverCtx, database, cfg.AccessLog); err != nil {
		return nil, err
	}
	accessRecorder := accesslog.NewRecorder(database, accesslog.Config{
		Enabled:       cfg.AccessLog.RollupEnabled,
		BatchSize:     cfg.AccessLog.BatchSize,
		BatchInterval: cfg.AccessLog.BatchInterval,
	})
	resources.accessRecorder = accessRecorder
	usageReader, ok := accessRecorder.(accesslog.UsageReader)
	if !ok {
		return nil, fmt.Errorf("access recorder does not expose dependency usage")
	}
	if _, err := usageReader.DependencyUsage(serverCtx); err != nil {
		return nil, fmt.Errorf("initialize dependency usage observation: %w", err)
	}
	if err := submitBackground("access log compactor", func(ctx context.Context) {
		accesslog.StartCompactor(ctx, database)
	}); err != nil {
		return nil, err
	}
	if err := submitBackground("access log retention", func(ctx context.Context) {
		accesslog.StartRetention(ctx, database, accesslog.RetentionConfig{
			RawDays:        cfg.AccessLog.RetentionDays,
			FiveMinuteDays: 8,
			RollupDays:     cfg.AccessLog.RollupRetentionDays,
		})
	}); err != nil {
		return nil, err
	}

	storage, err := openPackageStorage(cfg.Storage)
	if err != nil {
		return nil, err
	}
	distributionStore, err := openDistributionStore(database, cfg)
	if err != nil {
		return nil, err
	}

	// Initialize event bus and cache manager
	eventBus := cache.NewEventBus()
	cacheMgr := cache.NewManager(storage, database, eventBus, cache.Options{MetadataTTL: cfg.Cache.MetadataTTL})
	// Upstream traffic no client request carried reaches the rollups as
	// background traffic.
	cacheMgr.SetBackgroundTrafficRecorder(func(background cache.BackgroundTraffic) {
		accessRecorder.Record(accesslog.BackgroundEvent(
			background.AdapterType, background.Upstream, background.Requests, background.Bytes, background.At,
		))
	})
	resources.cacheManager = cacheMgr
	cacheSize := resolveCacheSizing(database, cfg)
	retentionPolicy := cache.DefaultRetentionPolicy(cacheSize.maxBytes, cfg.Cache.LRUThreshold)
	retentionPolicy.Shares = cacheSize.shares
	cacheRetention, err := cache.NewRetention(cacheMgr, retentionPolicy)
	if err != nil {
		return nil, fmt.Errorf("configure cache retention: %w", err)
	}
	compilerCache, err := openCompileCacheRuntime(serverCtx, cfg.Storage, cfg.CompileCache, database)
	if err != nil {
		return nil, err
	}
	resources.compileCache = compilerCache

	// Sync webhook configs from config.toml to DB
	syncWebhookConfigs(database, cfg.Webhooks)

	rulesStore := rules.NewStore(database)
	policyOnLoadError, err := rules.ParseOnLoadErrorPolicy(cfg.Policy.OnLoadError)
	if err != nil {
		return nil, fmt.Errorf("policy configuration: %w", err)
	}
	rulesEngine, err := rules.NewEngineWithOptions(
		rulesStore,
		rules.WithOnLoadErrorPolicy(policyOnLoadError),
		rules.WithPolicyTelemetry(api.M),
	)
	if err != nil {
		return nil, fmt.Errorf("initialize package policy engine: %w", err)
	}
	api.M.BindPolicyStatusProvider(rulesEngine)

	auditing, err := startAudit(database, cfg.Audit, submitBackground)
	if err != nil {
		return nil, err
	}

	// Supply-chain quarantine (T1 Task 1 — minimum release age). The age
	// gate is off unless min_release_age_enabled is set. Failure to build the
	// checker (e.g. an unsupported mode) is a startup error.
	//
	// A positive threshold is accepted for an ecosystem whose catalog entry
	// records source-bound release-age evidence, and for the weaker kinds once
	// the operator acknowledges them. Every other one is rejected.
	quarantinePolicy, err := quarantine.NewPolicyWithProvenance(quarantine.Config{
		MinReleaseAgeEnabled: cfg.SupplyChain.MinReleaseAgeEnabled,
		MinReleaseAge:        cfg.SupplyChain.MinReleaseAge,
		ApproximateSources:   cfg.SupplyChain.ApproximateSources,
		ObservationSources:   cfg.SupplyChain.ObservationSources,
		Mode:                 cfg.SupplyChain.Mode,
		Allow:                cfg.SupplyChain.Allow,
		FailClosed:           cfg.SupplyChain.FailClosed,
	}, sourceBoundMinimumReleaseAge)
	if err != nil {
		return nil, fmt.Errorf("quarantine policy: %w", err)
	}
	if quarantinePolicy.HasActiveThresholds() {
		zap.L().Info("minimum release age quarantine enabled")
	} else if quarantinePolicy.IsAgeGateEnabled() {
		zap.L().Warn("minimum release age quarantine requested but inactive: no source-bound ecosystem thresholds are available")
	} else {
		zap.L().Info("minimum release age quarantine disabled")
	}
	quarantineStore := quarantine.NewStore(database)
	quarantineChecker, err := quarantine.NewChecker(quarantinePolicy, quarantineStore)
	if err != nil {
		return nil, fmt.Errorf("quarantine checker: %w", err)
	}

	// Freeze / golden snapshots (ADR-0005 item 4). The store keeps the active
	// snapshot in memory; the checker consults it after the malware gate.
	snapshotStore := snapshot.NewStore(database)
	if err := snapshotStore.Load(ctx); err != nil {
		return nil, fmt.Errorf("snapshot store: %w", err)
	}
	if activeID, activeName := snapshotStore.Active(); activeID != 0 {
		zap.L().Info("snapshot-only mode enabled",
			zap.Uint("snapshot_id", activeID), zap.String("snapshot", activeName))
	}
	quarantineChecker.SetSnapshotGate(snapshotStore.QuarantineBridge())

	requestScope := adapter.NewRequestScope(
		accessRecorder,
		auditing.logger,
		quarantine.Wrap(quarantineChecker),
		rules.Wrap(rulesEngine),
		api.M,
	)

	// Known-malicious blocklist (DIRECTION Task 2) — wired in as the
	// checker's step 0. Enabled by default; each served ecosystem's data
	// downloads on its first use, and the sync degrades on failure (blocking
	// continues on the last good data; no data at all means no malware
	// blocking, never a broken proxy).
	malwareBlocklist, err := openBlocklist(cfg, database, servedEcosystems, egressPolicy)
	if err != nil {
		return nil, err
	}
	if malwareBlocklist.enabled() {
		quarantineChecker.SetBlocklist(malwareBlocklist.store.QuarantineBridge(malwareBlocklist.observeUse()))
		quarantineChecker.SetBlocklistMode(malwareBlocklist.mode)
	}
	if malwareBlocklist.syncer != nil {
		if err := submitBackground("blocklist synchronizer", malwareBlocklist.syncer.Start); err != nil {
			return nil, err
		}
	}

	// Tamper detection (DIRECTION T1): first-seen SHA-256 of immutable
	// artifacts, compared when one is fetched again after eviction or purge.
	// Alert-only: the changed bytes are cached. Enabled by default; disabling
	// it stops baselines and alerts. The same recorder always keeps the
	// integrity events, because integrity verification has no switch.
	tamperEnabled := cfg.SupplyChain.TamperDetection.IsEnabled()
	tamperRecorder := tamper.NewRecorder(database, tamper.Options{Baselines: tamperEnabled})
	if tamperEnabled {
		cacheMgr.SetTamperRecorder(tamperRecorder)
	} else {
		zap.L().Info("tamper detection disabled by config")
	}
	cacheMgr.SetIntegrityRecorder(integrityMetricsBridge{ledger: tamperRecorder})

	// Webhook notification engine
	webhookNotifier := notify.New(database, background)
	if err := webhookNotifier.LoadConfigs(serverCtx); err != nil {
		zap.L().Warn("failed to load webhook configs", zap.Error(err))
	}
	if err := submitBackground("webhook scheduler", func(ctx context.Context) {
		notify.StartScheduler(ctx, webhookNotifier, notify.SchedulerConfig{
			Pools: pools,
		})
	}); err != nil {
		return nil, err
	}
	dispatchWebhook := func(event notify.Event) {
		if err := webhookNotifier.Dispatch(event); err != nil &&
			serverCtx.Err() == nil && !errors.Is(err, asyncruntime.ErrClosed) {
			zap.L().Warn("webhook dispatch was not admitted",
				zap.String("event_type", event.Type),
				zap.Error(err),
			)
		}
	}

	// Quarantine → webhook bridge. Installed AFTER the notifier exists
	// so the closure can capture it directly. Done via a setter on the
	// checker so the quarantine package never imports notify — kept
	// loosely coupled per the layering elsewhere. Dispatch is fire-and-forget so the
	// gating decision returns without waiting on webhook delivery; a
	// panicking dispatcher is recovered inside the Checker so misbehaving
	// channels can't cascade into request failures.
	quarantineChecker.SetOnBlock(func(ev db.QuarantineEvent) {
		dispatchWebhook(quarantineNotification(ev))
	})
	// The tamper package never imports notify either.
	tamperRecorder.SetOnTamper(func(ev db.QuarantineEvent) {
		dispatchWebhook(tamperNotification(ev))
	})
	tamperRecorder.SetOnIntegrity(func(ev db.QuarantineEvent, mismatch cache.IntegrityMismatch) {
		dispatchWebhook(integrityNotification(ev, mismatch))
	})

	// Security scanner
	secCfg := cfg.Security
	if secCfg.OSVURL == "" {
		secCfg.OSVURL = "https://api.osv.dev"
	}
	if secCfg.ScanInterval == 0 {
		secCfg.ScanInterval = 24 * time.Hour
	}
	if secCfg.CheckTTL == 0 {
		secCfg.CheckTTL = 24 * time.Hour
	}

	osvClient, err := newDataSyncClient("security scanner", secCfg.OSVURL, secCfg.Proxy, egressPolicy)
	if err != nil {
		return nil, err
	}
	osvFetcher := security.NewFetcher(secCfg.OSVURL, osvClient.client)
	securityCatalog, err := security.NewAdvisoryCatalog(database, secCfg.CheckTTL)
	if err != nil {
		return nil, fmt.Errorf("configure security intelligence catalog: %w", err)
	}
	securityScanner := security.NewScanner(database, osvFetcher, securityCatalog)
	resources.closeFetcher = osvFetcher.Close
	resources.securityScanner = securityScanner

	if secCfg.Enabled && cfg.Offline.Enabled {
		zap.L().Info("security vulnerability scanner disabled in isolated mode")
	} else if secCfg.Enabled {
		if err := submitBackground("security scanner", func(ctx context.Context) {
			security.StartBackgroundScan(ctx, securityScanner, secCfg.ScanInterval)
		}); err != nil {
			return nil, err
		}
		zap.L().Info("security vulnerability scanner enabled",
			zap.Duration("scan_interval", secCfg.ScanInterval),
			zap.Duration("check_ttl", secCfg.CheckTTL),
			zap.String("proxy_source", string(osvClient.proxySource)),
			zap.String("proxy", osvClient.proxyOrigin),
		)
	}

	cacheMgr.SetSecurityScanner(securityScanner)

	if err := submitBackground("upstream latency cleanup", func(ctx context.Context) {
		upstream.StartLatencyLogCleanup(ctx, database)
	}); err != nil {
		return nil, err
	}
	if err := submitBackground("cache LRU cleanup", func(ctx context.Context) {
		cache.StartLRUCleanup(ctx, cacheRetention, 5*time.Minute)
	}); err != nil {
		return nil, err
	}
	if err := submitBackground("cache metrics", func(ctx context.Context) {
		runCacheMetrics(ctx, cacheMgr, time.Minute)
	}); err != nil {
		return nil, err
	}

	// Setup Gin
	// Process-wide traffic meter: client→Depsilo service requests, and
	// Depsilo→upstream origin exchanges/bytes read. Bound to both the request
	// observer and the upstream read path so Overview can show the two
	// directions without deriving one from the other.
	trafficMeter := traffic.NewMeter()
	upstream.SetTrafficMeter(trafficMeter)
	api.M.BindTrafficMeter(trafficMeter)

	// Shared, bounded resource sampler. Disk capacity is only meaningful for a
	// local storage path; S3-backed deployments report it as unsupported.
	resourceSampler := sysmetrics.NewSampler(cfg.Storage.Path, cfg.Storage.Type == "local")
	if err := submitBackground("resource sampler", resourceSampler.Start); err != nil {
		return nil, err
	}

	extraPackageRuleRoutes := make([]rules.PyPIRouteDescriptor, 0, len(cfg.ExtraIndexes))
	for index := range cfg.ExtraIndexes {
		descriptor, err := rules.NewPyPIRouteDescriptor(
			cfg.ExtraIndexes[index].Path,
			cfg.ExtraIndexes[index].Kind == config.ExtraIndexKindPyTorch,
		)
		if err != nil {
			return nil, fmt.Errorf("configure extra index %s package-policy route: %w", cfg.ExtraIndexes[index].Name, err)
		}
		extraPackageRuleRoutes = append(extraPackageRuleRoutes, descriptor)
	}
	// Package routes and the public pages answer without sign-in, so a client from a
	// public network means the instance is an open mirror. The monitor only
	// notices it: it logs the first such client and tells Admin, and never
	// refuses a request.
	publicClients := exposure.NewMonitor(database)
	// The port serves HTTPS too once certificate files are in place, also
	// while the service runs. Files that cannot be used are reported and
	// never keep the service from starting or from serving plain HTTP.
	certificateFile, keyFile, httpsConfigured, err := cfg.HTTPSFiles()
	if err != nil {
		return nil, fmt.Errorf("locate the HTTPS certificate: %w", err)
	}
	httpsCertificate := servetls.NewCertificate(servetls.Files{Certificate: certificateFile, Key: keyFile, Optional: !httpsConfigured})
	if err := submitBackground("HTTPS certificate watch", httpsCertificate.Run); err != nil {
		return nil, err
	}
	r.Use(middleware.Recovery())
	r.Use(middleware.RequestID())
	r.Use(middleware.Logger())
	r.Use(publicClients.Middleware())
	r.Use(rules.Middleware(rulesEngine, extraPackageRuleRoutes...))
	r.Use(middleware.ProjectTokenMiddleware(database))

	// Cascade relay: authenticated parent endpoints that serve raw upstream
	// exchanges to child Depsilo nodes. Registered before API and frontend
	// routes so the SPA fallback can never swallow it. The route always
	// exists; it answers 404 while cascade is off, and Admin turns cascade on
	// and off without a restart.
	cascadeState := newCascadeRuntime(cascadeIdentity, registry, cfg.Cascade, func(settings config.CascadeConfig) *relay.Handler {
		return &relay.Handler{
			DB:            database,
			Cache:         cacheMgr,
			Identity:      cascadeIdentity,
			Token:         settings.Token,
			MaxHops:       settings.MaxHops,
			MaxTTL:        settings.MaxTTL,
			DefaultClient: upstream.NewRelayClient(),
			ResolveEgress: registry.RelayEgress,
		}
	})
	r.Any(cascade.RelayPath, gin.WrapH(cascadeState))
	settingsStore.SetCascadeApplier(cascadeState.Apply)
	if cfg.Cascade.Enabled {
		zap.L().Info("cascade relay enabled",
			zap.String("instance_id", cascadeIdentity),
			zap.Int("peers", len(cfg.Cascade.Peers)),
		)
	}

	// Register all API routes
	indexRefresher := api.NewCacheIndexRefresher(r, cfg.ExtraIndexes, cfg.Docker, cacheMgr.RecordBackgroundTraffic)
	api.RegisterRoutes(r, api.Deps{
		LifecycleContext:           serverCtx,
		DB:                         database,
		Storage:                    storage,
		Config:                     cfg,
		ConfigStore:                settingsStore,
		Identity:                   identityManager,
		Cascade:                    cascadeState,
		Pools:                      pools,
		UpstreamRegistry:           registry,
		Ecosystems:                 ecosystemNames,
		ServedEcosystems:           servedEcosystems,
		CacheMgr:                   cacheMgr,
		CacheRetention:             cacheRetention,
		CacheMaxBytes:              cacheSize.maxBytes,
		CacheSizeAutomatic:         cacheSize.automatic,
		CompileCache:               compilerCache.handlerDependencies(),
		IndexRefresher:             indexRefresher,
		EventBus:                   eventBus,
		RulesStore:                 rulesStore,
		RulesEngine:                rulesEngine,
		PolicyStatusProvider:       rulesEngine,
		SecurityScanner:            securityScanner,
		SecurityCatalog:            securityCatalog,
		WebhookNotifier:            webhookNotifier,
		QuarantineStore:            quarantineStore,
		QuarantinePolicy:           quarantinePolicy,
		QuarantineApprovalsEnabled: quarantinePolicy.HasActiveThresholds(),
		BlocklistStore:             malwareBlocklist.store,
		BlocklistSyncer:            malwareBlocklist.syncer,
		BlocklistMode:              string(malwareBlocklist.mode),
		BlocklistServed:            malwareBlocklist.served,
		SnapshotStore:              snapshotStore,
		DistributionStore:          distributionStore,
		AuditForwarder:             auditing.forwarder,
		AuditAnchor:                auditing.anchor,
		Tasks:                      background,
		TrafficMeter:               trafficMeter,
		DependencyUsage:            usageReader,
		Runtime:                    resourceSampler,
		PublicClients:              publicClients,
		HTTPS:                      httpsCertificate.Status,
	})

	// Project-scoped proxy routes (/p/:slug/...) share Registry-owned Pools
	// with their standard counterparts, so runtime mutations are immediate.
	projectGroup := r.Group("/p/:slug")
	projectGroup.Use(middleware.ProjectSlugMiddleware(database))
	adapters := adapterDeps{
		cache:                 cacheMgr,
		cacheConfig:           cfg.Cache,
		database:              database,
		policy:                quarantinePolicy,
		blocklistEnabled:      malwareBlocklist.enabled(),
		npmTarballKey:         npmTarballKey,
		huggingFaceCacheGuard: cacheSize.huggingFaceGuard(cfg),
	}
	if quarantinePolicy.Threshold("pypi") > 0 {
		adapters.pypiKey, err = derivePyPIArtifactSigningKey(cfg.Auth.JWTSecret)
		if err != nil {
			return nil, fmt.Errorf("derive pypi provenance signing key: %w", err)
		}
	}
	// Assigning a nil *Store would make the interface non-nil.
	if distributionStore != nil {
		adapters.pypiLocal = distributionStore
	}
	if cfg.Offline.Enabled {
		registerIsolatedRoutes(r, projectGroup, adapters)
	} else if err := registerActiveAdapters(r, projectGroup, activeDefs, pools, adapters); err != nil {
		return nil, err
	}
	dockerServed := len(cfg.Docker.Registries) > 0
	if !cfg.Offline.Enabled {
		served := slices.Clone(bootstrap.ActiveEcosystems)
		if dockerServed {
			served = append(served, "docker")
		}
		registerNotServedRoutes(r, projectGroup, served)
	}

	// In isolated mode registerIsolatedRoutes has already answered /v2.
	if dockerServed && !cfg.Offline.Enabled {
		dockerHandler := dockeradapter.New(cacheMgr, cfg.Cache, database, cfg.Docker, egressPolicy, dockerRegistryDialer)
		if quarantinePolicy.Threshold("docker") > 0 {
			dockerHandler.SetProvenanceRequired(true)
			zap.L().Info("docker observation-age gate enabled")
		}
		dockerGroup := r.Group("/v2")
		dockerHandler.Register(dockerGroup)
		zap.L().Info("docker registry proxy enabled",
			zap.Int("registries", len(cfg.Docker.Registries)),
			zap.String("default", cfg.Docker.DefaultRegistry),
		)
	}

	if err := registerExtraIndexes(r, projectGroup, cfg, adapters, egressPolicy, submitBackground); err != nil {
		return nil, err
	}

	// Serve embedded frontend (SPA fallback).
	extraProxyPrefixes := make([]string, 0, len(cfg.ExtraIndexes))
	for _, idx := range cfg.ExtraIndexes {
		extraProxyPrefixes = append(extraProxyPrefixes, idx.Path)
	}
	if err := registerFrontend(r, extraProxyPrefixes...); err != nil {
		return nil, err
	}

	// Start router-driven maintenance only after every API, proxy and frontend
	// route has been registered. Gin's route tree is not safe to mutate while
	// the producer is already serving internal refresh requests.
	if err := startUpstreamUpdates(cfg, database, indexRefresher, submitBackground); err != nil {
		return nil, err
	}

	// Create and start HTTP server
	srv := &http.Server{
		Addr:              addr,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    1 << 20,
		TLSConfig:         httpsCertificate.TLSConfig(),
	}
	lifecycle := registerServerLifecycle(srv, resources)
	srv.Handler = lifecycle.track(requestScope.Wrap(r))
	if err := shutdownTrigger.Err(); err != nil {
		return nil, fmt.Errorf("start server: %w", err)
	}
	// Publish the runtime token before accepting setup requests. A failed
	// publication must fail startup rather than leave a stale token available
	// through the CLI while a different credential authorizes the server.
	if cfg.IsDefault {
		if err := config.WriteBootstrapToken(cfg.ConfigPath, cfg.BootstrapToken); err != nil {
			return nil, fmt.Errorf("publish bootstrap token: %w", err)
		}
	} else if err := config.ClearBootstrapToken(cfg.ConfigPath); err != nil {
		zap.L().Warn("failed to remove completed bootstrap token", zap.Error(err))
	}
	// Upstream health workers probe the internet; an isolated instance never
	// starts them.
	if !cfg.Offline.Enabled {
		registry.Start(serverCtx)
	}

	go serveHTTP(srv, servetls.NewListener(listener, httpsCertificate, srv.TLSConfig, srv.ReadHeaderTimeout))
	started = true
	if shutdownTrigger.Done() != nil {
		go shutdownWhenContextEnds(shutdownTrigger, serverCtx, srv)
	}

	summary := newStartupSummary(
		version.Version,
		cfg.Server.Host,
		listenerPort(listener.Addr(), cfg.Server.Port),
		cfg.IsDefault,
		cfg.BootstrapToken,
		cfg.BootstrapTokenGenerated,
	)
	summary.SetupReopened = config.SetupReplacesConfig(cfg)
	summary.reportInitialAdmin(initialAdmin)
	summary.HTTPS = httpsStartupLine(httpsCertificate.Status())
	summary.Blocklist = malwareBlocklist.startupLine(serverCtx, cfg.Offline.Enabled)
	zap.L().Info("server ready",
		zap.String("addr", listener.Addr().String()),
		zap.String("portal_url", summary.WebURL),
		zap.Bool("setup_required", summary.SetupRequired),
	)
	if err := writeStartupSummary(os.Stderr, summary); err != nil {
		zap.L().Warn("failed to write startup summary", zap.Error(err))
	}

	return srv, nil
}

// sourceBoundMinimumReleaseAge reports whether an ecosystem's adapter carries
// an authenticated publish time together with the artifact reference.
func sourceBoundMinimumReleaseAge(name string) bool {
	definition, _ := ecosystem.Lookup(name)
	return definition.ReleaseAge == ecosystem.ReleaseAgeSourceBound
}

func newServerRuntimeContext(parent context.Context) (context.Context, context.CancelFunc) {
	return context.WithCancel(context.WithoutCancel(parent))
}

func shutdownWhenContextEnds(trigger, serverCtx context.Context, srv *http.Server) {
	select {
	case <-trigger.Done():
		if err := Shutdown(context.Background(), srv); err != nil {
			zap.L().Error("server shutdown after context cancellation failed", zap.Error(err))
		}
	case <-serverCtx.Done():
		// An explicit Shutdown already reached the resource owner.
	}
}
