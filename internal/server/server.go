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
	"depsilo/internal/adapter/pypi"
	"depsilo/internal/api"
	"depsilo/internal/asyncruntime"
	"depsilo/internal/audit"
	"depsilo/internal/backup"
	"depsilo/internal/blocklist"
	"depsilo/internal/cache"
	"depsilo/internal/cascade"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/digest"
	"depsilo/internal/distribution"
	"depsilo/internal/exposure"
	"depsilo/internal/identity"
	"depsilo/internal/middleware"
	"depsilo/internal/notify"
	"depsilo/internal/quarantine"
	"depsilo/internal/quarantine/resolvers"
	"depsilo/internal/relay"
	"depsilo/internal/rules"
	"depsilo/internal/security"
	"depsilo/internal/servetls"
	"depsilo/internal/snapshot"
	"depsilo/internal/sysmetrics"
	"depsilo/internal/tamper"
	"depsilo/internal/traffic"
	"depsilo/internal/upstream"
	"depsilo/internal/upstreamupdates"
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
	var accessRecorder accesslog.Recorder
	var registry *upstream.Registry
	var cacheMgr *cache.Manager
	var securityScanner *security.Scanner
	var osvFetcher *security.Fetcher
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
	seedDefinitions := standardEcosystemDefinitions(cfg, nil)
	var builtInUpstreams []upstream.SeedSource
	if cfg.IsDefault {
		// No config file yet: serve the wizard's defaults until setup writes one.
		builtInUpstreams = builtInSeedSources()
	}
	bootstrap, err := upstream.ReconcileBootstrap(database, seedSources(seedDefinitions), builtInUpstreams)
	if err != nil {
		return nil, fmt.Errorf("reconcile upstream control plane: %w", err)
	}
	npmTarballSigningKey, err := deriveActiveNPMTarballSigningKey(cfg.Auth.JWTSecret, bootstrap.ActiveEcosystems)
	if err != nil {
		return nil, fmt.Errorf("configure npm tarball provenance: %w", err)
	}
	definitions := standardEcosystemDefinitions(cfg, npmTarballSigningKey)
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
	registry, err = upstream.NewRegistryWithOptions(database, bootstrap.ActiveEcosystems, registryOptions)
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
	// sets, whatever Upstreams it has (registerActiveAdapters mounts its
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
	accessRecorder = accesslog.NewRecorder(database, accesslog.Config{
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

	// Initialize storage
	var storage cache.Storage
	switch cfg.Storage.Type {
	case "local":
		storage, err = cache.NewLocalStorage(cfg.Storage.Path)
		if err != nil {
			return nil, fmt.Errorf("init local storage: %w", err)
		}
	case "s3":
		storage, err = cache.NewS3Storage(
			cfg.Storage.Endpoint,
			cfg.Storage.Bucket,
			cfg.Storage.Region,
			cfg.Storage.AccessKey,
			cfg.Storage.SecretKey,
		)
		if err != nil {
			return nil, fmt.Errorf("init s3 storage: %w", err)
		}
	default:
		return nil, fmt.Errorf("unsupported storage type: %s", cfg.Storage.Type)
	}

	// Retained dependency drafts own independent storage and accounting. They
	// never enter cache.Manager or ordinary expiry/LRU cleanup.
	var distributionStore *distribution.Store
	if cfg.Distribution.Enabled {
		retainedStorage, err := distribution.NewStorage(cfg.Distribution, cfg.Storage, cfg.CompileCache.Storage)
		if err != nil {
			return nil, fmt.Errorf("initialize distribution storage: %w", err)
		}
		distributionStore, err = distribution.NewStore(database, retainedStorage, distribution.Limits{
			MaxObjectBytes: cfg.Distribution.MaxObjectBytes, MaxStorageBytes: cfg.Distribution.MaxSizeBytes,
		})
		if err != nil {
			return nil, fmt.Errorf("initialize distribution catalog: %w", err)
		}
		// Transfer trust is explicit configuration. Fail startup on a malformed
		// key rather than serving with a smaller trusted set than declared.
		var keys distribution.TransferKeys
		if keys.Trusted, err = distribution.ParseTrustedKeys(cfg.Distribution.TrustedTransferKeys); err != nil {
			return nil, err
		}
		if cfg.Distribution.TransferSigningKeyFile != "" {
			if keys.Signer, err = distribution.LoadSigningKey(cfg.Distribution.TransferSigningKeyFile); err != nil {
				return nil, fmt.Errorf("distribution.transfer_signing_key_file: %w", err)
			}
		}
		distributionStore.ConfigureTransfer(keys)
	}

	// Initialize event bus and cache manager
	eventBus := cache.NewEventBus()
	cacheMgr = cache.NewManager(storage, database, eventBus, cache.Options{MetadataTTL: cfg.Cache.MetadataTTL})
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

	auditLogger := audit.NewLogger(database)
	if err := submitBackground("audit logger", func(ctx context.Context) {
		auditLogger.Start(ctx)
	}); err != nil {
		return nil, err
	}

	// SIEM audit routing (ADR-0004 T2): stream the durable audit log to
	// external collectors. The log table is the buffer; delivery never blocks a
	// request and resumes from each exporter's cursor after a restart.
	auditForwarder := audit.NewForwarder(database)
	if err := submitBackground("audit forwarder", func(ctx context.Context) {
		auditForwarder.Start(ctx)
	}); err != nil {
		return nil, err
	}

	// Audit retention deletes the oldest audit rows past audit.retention_days,
	// never ahead of an enabled exporter's cursor, and records the chain base
	// so integrity checks keep verifying the retained chain.
	auditRetention := audit.NewRetention(database, cfg.Audit.RetentionDays)
	if auditRetention.Enabled() {
		if err := submitBackground("audit retention", func(ctx context.Context) {
			auditRetention.Start(ctx)
		}); err != nil {
			return nil, err
		}
	}

	// Audit chain anchor (threat model §5.8): checkpoint the chain head into an
	// operator-chosen file outside the database so a whole-database rewrite
	// contradicts a copy that already left the box.
	auditAnchor, err := audit.NewAnchor(database, cfg.Audit.CheckpointFile, cfg.Audit.CheckpointURL, cfg.Audit.CheckpointToken, cfg.Audit.CheckpointInterval)
	if err != nil {
		return nil, fmt.Errorf("audit anchor: %w", err)
	}
	if auditAnchor.Enabled() {
		if err := submitBackground("audit anchor", func(ctx context.Context) {
			auditAnchor.Start(ctx)
		}); err != nil {
			return nil, err
		}
		zap.L().Info("audit chain anchoring enabled",
			zap.String("file", cfg.Audit.CheckpointFile),
			zap.Bool("remote", strings.TrimSpace(cfg.Audit.CheckpointURL) != ""),
		)
	}

	// Supply-chain quarantine (T1 Task 1 — minimum release age). The age
	// gate is off unless min_release_age_enabled is set. Failure to build the
	// checker (e.g. an unsupported mode) is a startup error.
	//
	// npm, PyPI, and Composer are source-bound: their adapters carry an
	// authenticated publish time together with the artifact reference. Every
	// other positive threshold is rejected until its metadata path binds the
	// same way.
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
	quarantineLookup := quarantine.NewLookup(quarantineStore, resolvers.NewRegistry())
	quarantineChecker, err := quarantine.NewChecker(quarantinePolicy, quarantineLookup, quarantineStore)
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
		auditLogger,
		quarantine.Wrap(quarantineChecker),
		rules.Wrap(rulesEngine),
		api.M,
	)

	// Known-malicious blocklist (DIRECTION Task 2) — wired in as the
	// checker's step 0. Enabled by default; each served ecosystem's data
	// downloads on its first use, and the sync degrades on failure (blocking
	// continues on the last good data; no data at all means no malware
	// blocking, never a broken proxy).
	var blocklistStore *blocklist.Store
	var blocklistSyncer *blocklist.Syncer
	// The dataset ecosystems among the served ones, plus PyPI for extra
	// indexes: what this instance serves decides what it syncs.
	blocklistServed := blocklist.ServedEcosystems(servedEcosystems, len(cfg.ExtraIndexes) > 0)
	blocklistMode := quarantine.ModeBlock
	blCfg := blocklist.Config{
		Enabled:      cfg.SupplyChain.Blocklist.Enabled,
		SyncInterval: cfg.SupplyChain.Blocklist.SyncInterval,
		MirrorURL:    cfg.SupplyChain.Blocklist.MirrorURL,
		Proxy:        cfg.SupplyChain.Blocklist.Proxy,
		Mode:         cfg.SupplyChain.Blocklist.Mode,
	}
	if blCfg.IsEnabled() {
		switch blCfg.Mode {
		case "", "block":
			blocklistMode = quarantine.ModeBlock
		case "warn":
			blocklistMode = quarantine.ModeWarn
		default:
			return nil, fmt.Errorf("blocklist: unsupported mode %q (want block | warn)", blCfg.Mode)
		}
		blocklistStore = blocklist.NewStore(database)
		// An isolated instance keeps checking against its last synced data
		// but never downloads the dataset: it has no syncer.
		blocklistSyncer, err = newBlocklistSyncer(cfg, blocklistStore, blocklistServed, egressPolicy)
		if err != nil {
			return nil, err
		}
		var observeUse func(string)
		if blocklistSyncer != nil {
			observeUse = blocklistSyncer.NoteUse
		}
		quarantineChecker.SetBlocklist(blocklistStore.QuarantineBridge(observeUse))
		quarantineChecker.SetBlocklistMode(blocklistMode)
		if blocklistSyncer != nil {
			if err := submitBackground("blocklist synchronizer", blocklistSyncer.Start); err != nil {
				return nil, err
			}
		}
	} else {
		zap.L().Info("malicious-package blocklist disabled by config")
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
		// Malware blocks page at critical severity — someone in the
		// org just tried to install known malware. Age quarantines
		// stay warnings: a too-young version is an inconvenience.
		if ev.Action == quarantine.ActionMalwareBlocked {
			dispatchWebhook(notify.Event{
				Type:      notify.EventMalwareBlocked,
				Severity:  "critical",
				Title:     fmt.Sprintf("MALWARE blocked: %s %s on %s", ev.Package, ev.Version, ev.Ecosystem),
				Message:   "Known-malicious package version refused (OSV malicious-packages dataset).",
				Detail:    ev.Reason,
				Timestamp: ev.CreatedAt,
			})
			return
		}
		ageStr := formatSeconds(ev.AgeAtCall)
		thresholdStr := formatSeconds(ev.Threshold)
		dispatchWebhook(notify.Event{
			Type:     notify.EventQuarantineBlocked,
			Severity: "warning",
			Title:    fmt.Sprintf("Quarantine: %s %s on %s blocked", ev.Package, ev.Version, ev.Ecosystem),
			Message: fmt.Sprintf(
				"Version published %s ago, below the configured %s minimum release age.",
				ageStr, thresholdStr,
			),
			Detail:    ev.Reason,
			Timestamp: ev.CreatedAt,
		})
	})

	// Tamper → webhook bridge. Same loose coupling as the quarantine
	// bridge: the tamper package never imports notify. Critical
	// severity — a registry swapping bytes under a version is a
	// compromise signal.
	tamperRecorder.SetOnTamper(func(ev db.QuarantineEvent) {
		dispatchWebhook(notify.Event{
			Type:      notify.EventTamperDetected,
			Severity:  "critical",
			Title:     fmt.Sprintf("Tamper: %s %s on %s changed upstream", ev.Package, ev.Version, ev.Ecosystem),
			Message:   "An immutable artifact fetched again after eviction or purge differs from its first-seen bytes. The changed bytes were cached; the first-seen hash stays the baseline.",
			Detail:    ev.Reason,
			Timestamp: ev.CreatedAt,
		})
	})
	// Integrity → webhook bridge. Bytes that fail a digest their key,
	// metadata or response declared are critical; a stored object that
	// no longer matches its recorded hash is a warning (storage
	// corruption, refilled automatically).
	tamperRecorder.SetOnIntegrity(func(ev db.QuarantineEvent, mismatch cache.IntegrityMismatch) {
		severity, title := "critical", fmt.Sprintf("Integrity: %s download did not match its declared digest", mismatch.AdapterType)
		message := "The downloaded bytes were delivered to the client, which verifies them itself, but were not cached."
		if mismatch.Source == digest.SourceStored {
			severity, title = "warning", fmt.Sprintf("Integrity: a cached %s object was corrupt", mismatch.AdapterType)
			message = "A stored object no longer matched the hash recorded when it was written. It was removed and will be fetched again."
		}
		dispatchWebhook(notify.Event{
			Type:      notify.EventIntegrityMismatch,
			Severity:  severity,
			Title:     title,
			Message:   message,
			Detail:    ev.Reason,
			Timestamp: ev.CreatedAt,
		})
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
	osvFetcher = security.NewFetcher(secCfg.OSVURL, osvClient.client)
	securityCatalog, err := security.NewAdvisoryCatalog(database, secCfg.CheckTTL)
	if err != nil {
		return nil, fmt.Errorf("configure security intelligence catalog: %w", err)
	}
	securityScanner = security.NewScanner(database, osvFetcher, securityCatalog)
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
		BlocklistStore:             blocklistStore,
		BlocklistSyncer:            blocklistSyncer,
		BlocklistMode:              string(blocklistMode),
		BlocklistServed:            blocklistServed,
		SnapshotStore:              snapshotStore,
		DistributionStore:          distributionStore,
		AuditForwarder:             auditForwarder,
		AuditAnchor:                auditAnchor,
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
	wiring := adapterProvenanceWiring{
		pypiBlocklistCovered:     blCfg.IsEnabled() && blocklist.IsSyncedEcosystem("pypi"),
		rubygemsBlocklistCovered: blCfg.IsEnabled() && blocklist.IsSyncedEcosystem("rubygems"),
		nugetRequired:            quarantinePolicy.Threshold("nuget") > 0,
		cargoRequired:            quarantinePolicy.Threshold("cargo") > 0,
		rubygemsRequired:         quarantinePolicy.Threshold("rubygems") > 0,
		condaRequired:            quarantinePolicy.Threshold("conda") > 0,
		cranRequired:             quarantinePolicy.Threshold("cran") > 0,
		mavenRequired:            quarantinePolicy.Threshold("maven") > 0,
		alpineRequired:           quarantinePolicy.Threshold("alpine") > 0,
		helmRequired:             quarantinePolicy.Threshold("helm") > 0,
	}
	if quarantinePolicy.Threshold("pypi") > 0 {
		wiring.pypiKey, err = derivePyPIArtifactSigningKey(cfg.Auth.JWTSecret)
		if err != nil {
			return nil, fmt.Errorf("derive pypi provenance signing key: %w", err)
		}
	}
	if distributionStore != nil {
		wiring.pypiLocal = distributionStore
	}
	wiring.offline = cfg.Offline.Enabled
	wiring.huggingFaceCacheGuard = cacheSize.huggingFaceGuard(cfg)
	if err := registerActiveAdapters(r, projectGroup, activeDefs, pools, cacheMgr, cfg.Cache, database, wiring); err != nil {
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

	// In isolated mode registerActiveAdapters has already answered /v2.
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

	// Register extra PyPI-compatible indexes. One domain-separated key signs
	// only artifact URLs that were declared by a fetched index page; binding the
	// MAC to each adapter ID prevents references from being replayed across
	// routes with different cache or egress policy.
	var extraIndexArtifactKey []byte
	if len(cfg.ExtraIndexes) > 0 {
		extraIndexArtifactKey, err = derivePyPIArtifactSigningKey(cfg.Auth.JWTSecret)
		if err != nil {
			return nil, err
		}
	}
	for _, idx := range cfg.ExtraIndexes {
		if cfg.Offline.Enabled {
			registerOfflineRoutes(r.Group("/" + idx.Path))
			registerOfflineRoutes(projectGroup.Group("/" + idx.Path))
			continue
		}
		idxPool, err := upstream.NewPoolWithOptions(idx.Upstreams, upstream.PoolOptions{Egress: egressPolicy})
		if err != nil {
			return nil, fmt.Errorf("create extra index %s pool: %w", idx.Name, err)
		}
		syncConfigOwnedUpstreams(database, "extra:"+idx.Name, idx.Upstreams)
		upstream.RestoreFromDB(idxPool, database)
		if err := submitBackground("extra index "+idx.Name+" health check", func(ctx context.Context) {
			upstream.StartHealthCheck(ctx, idxPool, database, upstream.DefaultProbeInterval)
		}); err != nil {
			return nil, err
		}

		options := pypi.Options{
			PathPrefix:         "/" + idx.Path,
			AdapterID:          "extra:" + idx.Name,
			UpstreamSimplePath: idx.SimplePath,
			ArtifactSigningKey: extraIndexArtifactKey,
			ArtifactSelector:   upstream.NewEgressSelector(idxPool),
			BlocklistCovered:   blCfg.IsEnabled() && blocklist.IsSyncedEcosystem("pypi"),
		}
		if idx.Kind == config.ExtraIndexKindPyTorch {
			idxHandler, err := pypi.NewChannelFamily(
				cacheMgr,
				upstream.NewPassiveRecoverySelector(idxPool),
				cfg.Cache,
				database,
				options,
			)
			if err != nil {
				return nil, fmt.Errorf("create extra index %s channel adapter: %w", idx.Name, err)
			}
			idxHandler.Register(r.Group("/" + idx.Path))
			idxHandler.Register(projectGroup.Group("/" + idx.Path))
		} else {
			idxHandler, err := pypi.NewWithOptions(
				cacheMgr,
				upstream.NewPassiveRecoverySelector(idxPool),
				cfg.Cache,
				database,
				options,
			)
			if err != nil {
				return nil, fmt.Errorf("create extra index %s adapter: %w", idx.Name, err)
			}
			idxHandler.Register(r.Group("/" + idx.Path))
			idxHandler.Register(projectGroup.Group("/" + idx.Path))
		}

		zap.L().Info("extra index registered",
			zap.String("name", idx.Name),
			zap.String("kind", idx.Kind),
			zap.String("path", "/"+idx.Path),
			zap.Int("upstreams", len(idx.Upstreams)),
		)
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
	if cfg.Offline.Enabled {
		zap.L().Info("proactive upstream metadata updates disabled in isolated mode")
	} else if cfg.UpstreamUpdates.IsEnabled() {
		interval, enabled, err := config.ParseUpdateCheckInterval(cfg.UpstreamUpdates.CheckInterval)
		if err != nil {
			return nil, fmt.Errorf("configure upstream metadata updates: %w", err)
		}
		if enabled {
			producer, err := upstreamupdates.New(database, interval, indexRefresher)
			if err != nil {
				return nil, fmt.Errorf("build upstream metadata producer: %w", err)
			}
			if err := submitBackground("upstream metadata producer", producer.Run); err != nil {
				return nil, err
			}
			zap.L().Info("proactive upstream metadata updates enabled", zap.Duration("check_interval", interval))
		}
	} else {
		zap.L().Info("proactive upstream metadata updates disabled by config")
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
	var blocklistStates map[string]db.BlocklistFeed
	if blocklistStore != nil {
		if blocklistStates, err = blocklistStore.FeedStates(serverCtx); err != nil {
			zap.L().Warn("blocklist: read the sync state for the startup summary", zap.Error(err))
		}
	}
	summary.Blocklist = blocklistStartupLine(blCfg.IsEnabled(), cfg.Offline.Enabled, blocklistServed, blocklistStates)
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
// an authenticated publish time together with the artifact reference. Keep it
// in sync with the adapter wiring in this package:
//   - npm: packument time[version] signed into the tarball token
//   - pypi: PEP 691 upload-time signed into the artifact reference
//   - composer: p2 metadata time passed with the declared dist artifact
func sourceBoundMinimumReleaseAge(ecosystem string) bool {
	switch ecosystem {
	case "npm", "pypi", "composer", "nuget", "cargo", "rubygems":
		return true
	default:
		return false
	}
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

// formatSeconds renders a seconds-count as a coarse human duration —
// "3d 2h" / "12h" / "30m" / "45s" — for inclusion in webhook
// payloads. The Notifier consumers (Slack / DingTalk / WeCom /
// Feishu) all render plain text in their card bodies so we choose
// a format that reads cleanly there rather than the more precise
// time.Duration default which surfaces as e.g. "264h12m30s".
func formatSeconds(secs int64) string {
	if secs <= 0 {
		return "0s"
	}
	days := secs / 86400
	hours := (secs % 86400) / 3600
	minutes := (secs % 3600) / 60
	switch {
	case days > 0 && hours > 0:
		return fmt.Sprintf("%dd %dh", days, hours)
	case days > 0:
		return fmt.Sprintf("%dd", days)
	case hours > 0 && minutes > 0:
		return fmt.Sprintf("%dh %dm", hours, minutes)
	case hours > 0:
		return fmt.Sprintf("%dh", hours)
	case minutes > 0:
		return fmt.Sprintf("%dm", minutes)
	default:
		return fmt.Sprintf("%ds", secs)
	}
}

// syncConfigOwnedUpstreams persists extra-index sources, which remain outside
// the dynamic standard-ecosystem Registry.
