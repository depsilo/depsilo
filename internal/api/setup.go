package api

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"fmt"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/api/contract"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/requestorigin"
	"depsilo/internal/sysmetrics"
)

const BootstrapTokenHeader = "X-Depsilo-Bootstrap-Token"

const maxSetupRequestBodyBytes int64 = 1 << 20

// setupBusyBudget bounds how long setup keeps trying the administrator
// transaction while SQLite reports the database busy. One attempt waits for
// the write lock up to busy_timeout, which background writers stay well
// within. A script sends its setup request right after the first start, while
// they are busiest, and cannot tell a busy database from a failed setup, so
// setup keeps trying for longer, staying below the minute the documentation
// tells clients to allow.
const setupBusyBudget = 45 * time.Second

// setupBusyMaxDelay caps the pause between two attempts; the pause grows by
// 50 ms per attempt up to it.
const setupBusyMaxDelay = 500 * time.Millisecond

// defaultListenPort is the port "depsilo setup token" asks when it is given
// no other; it matches the [server] port default.
const defaultListenPort = 23333

// runningInContainer reports whether this process runs in a container. Docker
// creates /.dockerenv and Podman /run/.containerenv in every container. Tests
// replace it.
var runningInContainer = func() bool {
	for _, marker := range []string{"/.dockerenv", "/run/.containerenv"} {
		if _, err := os.Stat(marker); err == nil {
			return true
		}
	}
	return false
}

// RunningInContainer reports whether this process runs in a container, where
// "depsilo setup token" works only through the container runtime.
func RunningInContainer() bool { return runningInContainer() }

// SetupTokenCommand returns the command that prints the current bootstrap
// token of the instance listening on bindHost and port. The bare command asks
// 127.0.0.1 on the default port, so any other port must be named or the
// answer comes from a different instance, and so must a host that 127.0.0.1
// does not reach or the command finds no instance at all. In a container the
// command runs inside it, so an operator reading the container's output on the
// host needs the docker exec form, with the same flags.
func SetupTokenCommand(bindHost string, port int, inContainer bool) string {
	command := "depsilo setup token"
	if inContainer {
		command = "docker exec <container> " + command
	}
	if port > 0 && port != defaultListenPort {
		command += " --port " + strconv.Itoa(port)
	}
	if host := setupTokenCommandHost(bindHost); host != "" {
		command += " --host " + shellWord(host)
	}
	return command
}

// shellWord returns s ready to paste into a POSIX shell: unchanged when it
// holds only characters a host name or address uses, single-quoted otherwise.
// An IPv6 zone is free text that the listener accepts, so a configured host
// could otherwise carry shell syntax into the command an operator copies.
func shellWord(s string) string {
	safe := s != ""
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune(".:-_%", r)) {
			safe = false
			break
		}
	}
	if safe {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// setupTokenCommandHost returns the host "depsilo setup token" must be given
// to reach a listener bound to bindHost, or "" when its default does: a
// wildcard listener and the IPv4 loopback names answer on 127.0.0.1. An IPv6
// host is returned without brackets, the form the --host flag documents.
func setupTokenCommandHost(bindHost string) string {
	host := strings.Trim(strings.TrimSpace(bindHost), "[]")
	if host == "" || host == "127.0.0.1" || strings.EqualFold(host, "localhost") {
		return ""
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsUnspecified() {
		return ""
	}
	return host
}

// bootstrapTokenRequiredMessage explains how to obtain and send the token. It
// depends only on server state, never on the rejected candidate, so a missing,
// stale, and wrong token stay indistinguishable.
func bootstrapTokenRequiredMessage(bindHost string, port int) string {
	return "A valid bootstrap token is required to complete initial setup. " +
		"Send it in the " + BootstrapTokenHeader + " header. " +
		"The token changes every time Depsilo restarts unless DEPSILO_BOOTSTRAP_TOKEN sets it; " +
		`run "` + SetupTokenCommand(bindHost, port, runningInContainer()) + `" on the server to print the current one.`
}

// setupStage identifies a durable boundary in the first-run setup protocol.
// The hook is nil in production; tests use it to model an abrupt process stop
// at a boundary without terminating the test process itself.
type setupStage string

const (
	setupStageAfterAdminCreated    setupStage = "after_admin_created"
	setupStageAfterOnboardingSaved setupStage = "after_onboarding_saved"
	setupStageBeforeDBCommit       setupStage = "before_db_commit"
	setupStageAfterDBCommit        setupStage = "after_db_commit"
	setupStageAfterConfigBackup    setupStage = "after_config_backup"
	setupStageAfterConfigWrite     setupStage = "after_config_write"
	setupStageAfterConfigTempWrite setupStage = "after_config_temp_write"
	setupStageAfterConfigTempSync  setupStage = "after_config_temp_sync"
	setupStageBeforeConfigRename   setupStage = "before_config_rename"
	setupStageAfterConfigRename    setupStage = "after_config_rename"
	setupStageAfterConfigDirSync   setupStage = "after_config_directory_sync"
)

type setupStageHook func(setupStage) error
type setupConfigWriter func(string, config.SetupRequest, config.WriteStageHook) error
type setupConfigBackup func(string) (string, error)

// SetupHandler handles first-run setup endpoints.
type SetupHandler struct {
	cfg             *config.Config
	db              *gorm.DB
	mu              sync.Mutex
	scheduleRestart func()
	writeConfig     setupConfigWriter
	backupConfig    setupConfigBackup
	stageHook       setupStageHook
	commit          func(*gorm.DB) error
	// configBackedUp records that this process already kept the config file it
	// found. A retried publication then neither collects one more copy per
	// attempt nor mistakes its own half-published document for the operator's.
	// Guarded by mu.
	configBackedUp bool
	// previousConfigKept records whether that step found a file to keep. Once
	// it has run, a file at the config path may be this process's own
	// half-published document, so the path alone no longer answers whether an
	// operator's configuration is being replaced. Guarded by mu.
	previousConfigKept bool
	// restartPending records that this process completed setup and is about
	// to be replaced. Until the restart it keeps serving the package routes
	// with the Upstreams it started with. It is never set in a process that
	// started configured. Guarded by mu.
	restartPending bool
	// busyBudget is setupBusyBudget; tests shorten it.
	busyBudget time.Duration
}

// NewSetupHandler creates a new setup handler.
func NewSetupHandler(cfg *config.Config, database *gorm.DB) *SetupHandler {
	return &SetupHandler{
		cfg:             cfg,
		db:              database,
		scheduleRestart: scheduleSetupRestart,
		writeConfig: func(path string, req config.SetupRequest, hook config.WriteStageHook) error {
			if hook == nil {
				return config.WriteConfig(path, req)
			}
			return config.WriteConfigWithStageHook(path, req, hook)
		},
		backupConfig: backupConfigBeforeSetup,
		commit: func(tx *gorm.DB) error {
			return tx.Commit().Error
		},
	}
}

func backupConfigBeforeSetup(path string) (string, error) {
	return config.BackupConfigBeforeSetup(path, time.Now())
}

// NeedsSetup reports whether initial setup is still pending. Other handlers
// use it to tell clients that the instance is not ready to be configured for
// use yet.
func (h *SetupHandler) NeedsSetup() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.cfg.IsDefault
}

// Status returns whether the server needs initial setup.
func (h *SetupHandler) Status(c *gin.Context) {
	h.mu.Lock()
	defer h.mu.Unlock()

	c.Header("Cache-Control", "no-store")
	status := contract.SetupStatusResponse{
		NeedsSetup:    h.cfg.IsDefault,
		TokenRequired: h.cfg.IsDefault && !h.tokenWaived(c.Request),
	}
	if h.cfg.IsDefault {
		// The wizard writes a port into config.toml, shows the command that
		// prints the bootstrap token on this server, and warns before replacing
		// an existing file. These facts matter only while setup is pending;
		// this unauthenticated route discloses nothing else. The command names
		// the listen host only when 127.0.0.1 does not reach it, so a wildcard
		// or loopback bind sends no address.
		listenPort := h.cfg.Server.Port
		tokenCommand := SetupTokenCommand(h.cfg.Server.Host, h.cfg.Server.Port, false)
		configExists := config.SetupReplacesConfig(h.cfg)
		if h.configBackedUp {
			configExists = h.previousConfigKept
		}
		status.ListenPort, status.TokenCommand, status.ConfigExists = &listenPort, &tokenCommand, &configExists
		automaticGB := h.automaticCacheSizeGB()
		status.CacheAutomaticSizeGB = &automaticGB
	}
	if h.restartPending {
		// needs_setup is already false, but this process still runs with the
		// configuration it started with and is about to be replaced. A script
		// that waits for setup must wait for this field to go away as well.
		status.RestartPending = true
	}
	c.JSON(http.StatusOK, status)
}

// automaticCacheSizeGB is the size, in whole GiB, of an automatic cache on the
// cache disk this instance uses before setup, which is where setup keeps it.
func (h *SetupHandler) automaticCacheSizeGB() int {
	var cached int64
	if h.db != nil {
		_ = h.db.Raw("SELECT COALESCE(SUM(size), 0) FROM cache_entries").Scan(&cached).Error
	}
	_, free, err := sysmetrics.DiskSpace(h.cfg.Storage.Path)
	bytes, _ := config.EffectiveCacheBytes(h.cfg.Storage.Type, 0, free, cached, err == nil)
	return int(bytes >> 30)
}

// Complete receives wizard data, writes config.toml, and restarts.
func (h *SetupHandler) Complete(c *gin.Context) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if !h.cfg.IsDefault {
		c.JSON(http.StatusConflict, gin.H{
			"code":    "ALREADY_CONFIGURED",
			"message": "Server is already configured",
		})
		return
	}
	if !h.completionTokenWaived(c.Request) && !h.validBootstrapToken(c.GetHeader(BootstrapTokenHeader)) {
		c.JSON(http.StatusForbidden, gin.H{
			"code":    "BOOTSTRAP_TOKEN_REQUIRED",
			"message": bootstrapTokenRequiredMessage(h.cfg.Server.Host, h.cfg.Server.Port),
		})
		return
	}

	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxSetupRequestBodyBytes)
	var req config.SetupRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"code":    "INVALID_BODY",
			"message": "Request body must be valid setup JSON",
		})
		return
	}

	if issue := validateAndNormalizeSetupRequest(&req); issue != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"code":    issue.code,
			"message": issue.message,
		})
		return
	}
	if err := ValidateInitialAdminCredentials(req.Admin.Username, req.Admin.Password); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"code":    "INVALID_ADMIN_CREDENTIALS",
			"message": err.Error(),
		})
		return
	}
	// Carry the effective database target into the generated document. The
	// browser never supplies these hidden fields; they bind the file published
	// after commit to the same database transaction that just succeeded,
	// including installations using DEPSILO_DATABASE_DSN.
	req.Database.Driver = h.cfg.Database.Driver
	req.Database.DSN = h.cfg.Database.DSN
	// Setup must not rotate the key selected at startup. A managed key remains
	// in its durable secret file; an explicit key is copied unchanged into the
	// generated config so removing an environment override cannot rotate it.
	req.Auth.JWTSecret = h.cfg.Auth.JWTSecret
	req.Auth.Managed = h.cfg.ManagedJWTSecretPath != ""

	// Commit the database before publishing config.toml. The config file is a
	// restart marker only after the administrator is durable.
	if failure := h.commitAdministrator(c.Request.Context(), req); failure != nil {
		c.JSON(failure.status, gin.H{
			"code":    failure.code,
			"message": failure.message,
		})
		return
	}
	if err := h.runStageHook(setupStageAfterDBCommit); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"code":    "ADMIN_CREATE_FAILED",
			"message": "Failed to complete setup",
		})
		return
	}

	configPath := h.cfg.ConfigPath
	writeConfig := h.writeConfig
	if writeConfig == nil {
		writeConfig = func(path string, request config.SetupRequest, hook config.WriteStageHook) error {
			if hook == nil {
				return config.WriteConfig(path, request)
			}
			return config.WriteConfigWithStageHook(path, request, hook)
		}
	}
	var configStageHook config.WriteStageHook
	if h.stageHook != nil {
		configStageHook = func(stage config.WriteStage) error {
			mapped, err := setupStageForConfigWrite(stage)
			if err != nil {
				return err
			}
			return h.runStageHook(mapped)
		}
	}
	// A reopened setup replaces a document the operator may have written by
	// hand. Keep a private copy beside it before publishing the generated one;
	// without the copy the existing file must stay exactly as it is.
	if !h.configBackedUp {
		backupConfig := h.backupConfig
		if backupConfig == nil {
			backupConfig = backupConfigBeforeSetup
		}
		backupPath, err := backupConfig(configPath)
		if err != nil {
			zap.L().Error("failed to keep the existing config before setup replaces it", zap.Error(err))
			c.JSON(http.StatusInternalServerError, gin.H{
				"code":    "WRITE_FAILED",
				"message": "Failed to save configuration",
			})
			return
		}
		h.configBackedUp = true
		h.previousConfigKept = backupPath != ""
		if backupPath != "" {
			zap.L().Info("kept the previous config before setup replaces it", zap.String("backup_path", backupPath))
		}
	}
	if err := h.runStageHook(setupStageAfterConfigBackup); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"code":    "WRITE_FAILED",
			"message": "Failed to save configuration",
		})
		return
	}
	if err := writeConfig(configPath, req, configStageHook); err != nil {
		// The transaction is already durable. A writer error may happen after
		// an atomic rename, so never roll back the administrator here.
		zap.L().Error("failed to write config after administrator commit", zap.Error(err))
		c.JSON(http.StatusInternalServerError, gin.H{
			"code":    "WRITE_FAILED",
			"message": "Failed to save configuration",
		})
		return
	}
	if err := h.runStageHook(setupStageAfterConfigWrite); err != nil {
		// This is a post-commit fault. Leave durable state untouched so restart
		// can use either the written config or the interactive recovery path.
		c.JSON(http.StatusInternalServerError, gin.H{
			"code":    "WRITE_FAILED",
			"message": "Failed to complete setup",
		})
		return
	}

	h.cfg.IsDefault = false
	h.restartPending = true
	h.cfg.BootstrapToken = ""
	if err := config.ClearBootstrapToken(configPath); err != nil {
		// Setup has already committed. The HTTP gate is closed and the next
		// configured startup retries cleanup, so do not turn this into a failed
		// setup response or attempt to roll back durable state.
		zap.L().Warn("failed to remove completed bootstrap token", zap.Error(err))
	}

	zap.L().Info("setup complete, config written", zap.String("path", configPath))

	restartStrategy := setupRestartStrategy(runtime.GOOS)
	message := "Configuration saved. Server restarting..."
	if restartStrategy == contract.SetupRestartStrategySupervisorRequired {
		message = "Configuration saved. Restart the server process to apply it."
	}
	c.JSON(http.StatusOK, contract.SetupCompleteResponse{
		Status:          "ok",
		Message:         message,
		ReconnectURL:    setupReconnectURL(c.Request, h.cfg.Server.Port, req.Server.Port),
		RestartStrategy: restartStrategy,
	})

	if restartStrategy == contract.SetupRestartStrategyExec {
		h.scheduleRestart()
	}
}

// setupFailure ends a setup attempt with an error response. cause is the
// database error behind it, when there is one; logMessage, when set, is logged
// with the cause once the failure is final.
type setupFailure struct {
	status     int
	code       string
	message    string
	cause      error
	logMessage string
}

func adminCreateFailure(message string) *setupFailure {
	return &setupFailure{
		status:  http.StatusInternalServerError,
		code:    "ADMIN_CREATE_FAILED",
		message: message,
	}
}

// commitAdministrator makes the administrator durable. Background writers
// share the database while setup is pending; if they keep it busy past
// busy_timeout, an attempt fails with SQLITE_BUSY. Nothing is durable before
// the commit and every failed attempt is rolled back, so the transaction is
// simply tried again until it commits or the busy budget is spent.
func (h *SetupHandler) commitAdministrator(ctx context.Context, req config.SetupRequest) *setupFailure {
	budget := h.busyBudget
	if budget <= 0 {
		budget = setupBusyBudget
	}
	deadline := time.Now().Add(budget)
	for attempt := 1; ; attempt++ {
		failure := h.commitAdministratorOnce(ctx, req)
		if failure == nil {
			if attempt > 1 {
				zap.L().Info("created the initial administrator after the database was busy",
					zap.Int("attempts", attempt))
			}
			return nil
		}
		remaining := time.Until(deadline)
		if !db.IsSQLiteBusy(failure.cause) || remaining <= 0 {
			if failure.logMessage != "" {
				zap.L().Error(failure.logMessage, zap.Error(failure.cause), zap.Int("attempts", attempt))
			}
			return failure
		}
		if attempt == 1 {
			zap.L().Warn("database is busy during setup; retrying the administrator transaction",
				zap.Duration("for_at_most", budget), zap.Error(failure.cause))
		}
		delay := min(time.Duration(attempt)*50*time.Millisecond, setupBusyMaxDelay, remaining)
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return failure
		case <-timer.C:
		}
	}
}

// commitAdministratorOnce runs one administrator transaction. SQLite normally
// runs its pool in WAL/NORMAL mode for throughput; setup uses one pinned
// connection in FULL mode so a returned commit is also a power-loss barrier.
func (h *SetupHandler) commitAdministratorOnce(ctx context.Context, req config.SetupRequest) *setupFailure {
	tx, releaseDurableConnection, err := db.BeginDurableTransaction(ctx, h.db)
	if err != nil {
		failure := adminCreateFailure("Failed to start administrator creation")
		failure.cause = err
		return failure
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback().Error
		}
		if releaseErr := releaseDurableConnection(); releaseErr != nil {
			zap.L().Warn("failed to release durable setup connection", zap.Error(releaseErr))
		}
	}()
	createdInitialAdmin := false
	if err := CreateInitialAdmin(tx, req.Admin.Username, req.Admin.Password); err != nil {
		if errors.Is(err, ErrInitialAdminExists) {
			if verifyErr := VerifyExistingAdminCredentials(tx, req.Admin.Username, req.Admin.Password); verifyErr != nil {
				return &setupFailure{
					status:  http.StatusConflict,
					code:    "ADMIN_CREDENTIALS_MISMATCH",
					message: "An administrator already exists; enter its current credentials to recover the configuration",
				}
			}
		} else {
			failure := adminCreateFailure("Failed to create the initial administrator")
			failure.cause = err
			failure.logMessage = "failed to create initial administrator"
			return failure
		}
	} else {
		createdInitialAdmin = true
	}
	if createdInitialAdmin {
		if err := h.runStageHook(setupStageAfterAdminCreated); err != nil {
			return adminCreateFailure("Failed to complete the initial administrator setup")
		}
		if err := saveOnboardingStatus(ctx, tx, onboardingStatusNotStarted); err != nil {
			failure := adminCreateFailure("Failed to initialize the first-run experience")
			failure.cause = err
			failure.logMessage = "failed to initialize onboarding state"
			return failure
		}
		if err := h.runStageHook(setupStageAfterOnboardingSaved); err != nil {
			return adminCreateFailure("Failed to complete the first-run experience")
		}
	}

	if err := h.runStageHook(setupStageBeforeDBCommit); err != nil {
		return adminCreateFailure("Failed to commit the initial administrator")
	}
	commit := h.commit
	if commit == nil {
		commit = func(transaction *gorm.DB) error {
			return transaction.Commit().Error
		}
	}
	if err := commit(tx); err != nil {
		failure := adminCreateFailure("Failed to commit the initial administrator")
		failure.cause = err
		failure.logMessage = "failed to commit initial administrator"
		return failure
	}
	committed = true
	return nil
}

func (h *SetupHandler) runStageHook(stage setupStage) error {
	if h.stageHook == nil {
		return nil
	}
	return h.stageHook(stage)
}

func setupStageForConfigWrite(stage config.WriteStage) (setupStage, error) {
	switch stage {
	case config.WriteStageAfterTempWrite:
		return setupStageAfterConfigTempWrite, nil
	case config.WriteStageAfterTempSync:
		return setupStageAfterConfigTempSync, nil
	case config.WriteStageBeforeRename:
		return setupStageBeforeConfigRename, nil
	case config.WriteStageAfterRename:
		return setupStageAfterConfigRename, nil
	case config.WriteStageAfterDirectorySync:
		return setupStageAfterConfigDirSync, nil
	default:
		return "", fmt.Errorf("unknown config publication stage %d", stage)
	}
}

// forwardingHeaders mark a request that a proxy relayed; its loopback peer
// address then says nothing about where the request came from.
var forwardingHeaders = []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Real-Ip", "Via"}

// tokenWaived reports whether request may go without the bootstrap token
// because someone on the server itself sent it. The token must have been
// generated rather than chosen: an operator who sets DEPSILO_BOOTSTRAP_TOKEN,
// for example on a host shared with other accounts, keeps it required for
// everyone. The request must also
//
//   - reach this process directly from a loopback address and carry no
//     forwarding header. Through a container's published port the peer is
//     the runtime's gateway, so the token stays required there;
//   - name this machine: its Host is a loopback address or localhost, with
//     any port. A page on another name that resolves to a loopback address
//     (DNS rebinding) reaches the listener with that name in Host;
//   - not be sent by a browser for a page of another origin: Sec-Fetch-Site
//     is absent, same-origin or none, and Origin is absent or this request's
//     own origin. A page can set neither header, and a client that is not a
//     browser, such as curl, sends neither.
//
// The status route answers by this decision. Completing setup also needs a
// JSON body; see completionTokenWaived. A reverse proxy on the same host that
// forwards without any forwarding header and with a loopback Host is taken
// for a local user; see docs/deployment.md.
func (h *SetupHandler) tokenWaived(request *http.Request) bool {
	return h.cfg.BootstrapTokenGenerated &&
		directLoopbackRequest(request) &&
		loopbackHost(request.Host) &&
		!crossOriginBrowserRequest(request)
}

// completionTokenWaived reports whether request may complete setup without
// the bootstrap token: tokenWaived holds and the request declares a JSON body.
// A page of another site can send a form, or with fetch a body declared
// text/plain, form-encoded or multipart or not declared at all, without asking
// first; a JSON body needs a CORS preflight, which no setup route grants. gin
// decodes the body as JSON whatever it declares, so the declaration is
// checked here.
func (h *SetupHandler) completionTokenWaived(request *http.Request) bool {
	return h.tokenWaived(request) && jsonContentType(request)
}

// directLoopbackRequest reports whether request reached this process directly
// from a loopback address, without a proxy in between that said so.
func directLoopbackRequest(request *http.Request) bool {
	host, _, err := net.SplitHostPort(request.RemoteAddr)
	if err != nil {
		return false
	}
	peer := net.ParseIP(host)
	if peer == nil || !peer.IsLoopback() {
		return false
	}
	for _, header := range forwardingHeaders {
		if len(request.Header.Values(header)) > 0 {
			return false
		}
	}
	return true
}

// loopbackHost reports whether a Host header names this machine: a loopback
// address or localhost, with or without a port.
func loopbackHost(hostport string) bool {
	parsed, err := url.Parse("//" + hostport)
	if err != nil || parsed.Host != hostport || parsed.User != nil || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return false
	}
	name := parsed.Hostname()
	if strings.EqualFold(name, "localhost") {
		return true
	}
	ip := net.ParseIP(name)
	return ip != nil && ip.IsLoopback()
}

// crossOriginBrowserRequest reports whether a browser may have sent request
// for a page of another origin. It is false only when Sec-Fetch-Site is
// absent, same-origin or none (a navigation the user started), and Origin is
// absent or this request's own scheme and Host; a header sent twice counts
// against the request. Unlike directoryBrowserRequest it lets a request
// without Origin pass: a browser sends none with a same-origin GET or HEAD,
// and curl sends none at all.
func crossOriginBrowserRequest(request *http.Request) bool {
	sites := request.Header.Values("Sec-Fetch-Site")
	if len(sites) > 1 || len(sites) == 1 && sites[0] != "same-origin" && sites[0] != "none" {
		return true
	}
	origins := request.Header.Values("Origin")
	if len(origins) == 0 {
		return false
	}
	raw := origins[0]
	if len(origins) > 1 {
		return true
	}
	origin, err := url.Parse(raw)
	if err != nil || origin.Opaque != "" || origin.User != nil || origin.Path != "" || origin.RawQuery != "" || origin.ForceQuery || origin.Fragment != "" || strings.Contains(raw, "#") {
		return true
	}
	scheme := "http"
	if request.TLS != nil {
		scheme = "https"
	}
	return origin.Scheme != scheme || origin.Host == "" || !strings.EqualFold(origin.Host, request.Host)
}

// jsonContentType reports whether request declares a JSON body, once.
func jsonContentType(request *http.Request) bool {
	declared := request.Header.Values("Content-Type")
	if len(declared) != 1 {
		return false
	}
	mediaType, _, err := mime.ParseMediaType(declared[0])
	return err == nil && mediaType == "application/json"
}

func (h *SetupHandler) validBootstrapToken(candidate string) bool {
	if h.cfg.BootstrapToken == "" || candidate == "" {
		return false
	}
	expectedDigest := sha256.Sum256([]byte(h.cfg.BootstrapToken))
	candidateDigest := sha256.Sum256([]byte(strings.TrimSpace(candidate)))
	return subtle.ConstantTimeCompare(expectedDigest[:], candidateDigest[:]) == 1
}

func setupRestartStrategy(goos string) contract.SetupRestartStrategy {
	if goos == "windows" {
		return contract.SetupRestartStrategySupervisorRequired
	}
	return contract.SetupRestartStrategyExec
}

// setupReconnectURL returns where the client finds this service after the
// restart. listenPort is the port this process listens on and configuredPort
// the one the submitted configuration asks for.
//
// A request that names the listening port reached the listener directly, so
// the client can follow the service to a port the operator has just chosen.
// Any other request came through something that maps the address (a published
// container port, a reverse proxy), and that mapping does not change with the
// configuration: the client comes back the way it came.
func setupReconnectURL(request *http.Request, listenPort, configuredPort int) string {
	requested := &url.URL{Host: request.Host}
	forwarded := len(request.Header.Values("X-Forwarded-Proto")) > 0
	if request.Host != "" && (forwarded || requested.Port() != strconv.Itoa(listenPort)) {
		return (&url.URL{
			Scheme: requestorigin.Scheme(request),
			Host:   request.Host,
			Path:   "/",
		}).String()
	}
	scheme := "http"
	if request.TLS != nil {
		scheme = "https"
	}
	hostname := requested.Hostname()
	if hostname == "" {
		hostname = "localhost"
	}
	return (&url.URL{
		Scheme: scheme,
		Host:   net.JoinHostPort(hostname, strconv.Itoa(configuredPort)),
		Path:   "/",
	}).String()
}

func scheduleSetupRestart() {
	// Delayed in-place restart to allow the HTTP response to be sent first.
	// We re-exec the current binary (same PID, same args + env) instead of
	// os.Exit(0): a plain exit would leave the server dead unless an external
	// supervisor restarts it (docker restart-policy / systemd), which is not the
	// case for `make dev` or a foreground run. The re-exec'd process reloads the
	// freshly written config, so IsDefault becomes false and it starts normally.
	// The listening socket has CLOEXEC set, so it is released on exec and the new
	// process rebinds the same port (Go sets SO_REUSEADDR).
	go func() {
		time.Sleep(1 * time.Second)
		zap.L().Info("restarting server after setup...")
		exe, err := os.Executable()
		if err != nil {
			zap.L().Error("cannot resolve executable path for restart; exiting instead", zap.Error(err))
			os.Exit(0)
		}
		if err := syscall.Exec(exe, os.Args, os.Environ()); err != nil {
			zap.L().Error("re-exec failed; exiting instead", zap.Error(err))
			os.Exit(0)
		}
	}()
}
