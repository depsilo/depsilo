package api

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"

	"depsilo/internal/api/contract"
	"depsilo/internal/config"
	"depsilo/internal/credential"
	"depsilo/internal/db"
	"depsilo/internal/middleware"
)

var (
	ErrInitialAdminExists              = errors.New("an administrator already exists")
	ErrExistingAdminCredentialMismatch = errors.New("existing administrator credentials do not match")
)

type AuthHandler struct {
	db           *gorm.DB
	cfg          config.AuthConfig
	loginLimiter *loginAttemptLimiter
}

func NewAuthHandler(database *gorm.DB, cfg config.AuthConfig) *AuthHandler {
	return &AuthHandler{db: database, cfg: cfg, loginLimiter: newLoginAttemptLimiter()}
}

const (
	loginAttemptLimit       = 5
	loginAttemptWindow      = time.Minute
	maxTrackedLoginAttempts = 4096
	// maxLoginAttemptsPerNetwork bounds the attempts that one client network
	// may hold across all names: what 32 blocked names hold. A network
	// therefore never holds more than 32 blocked tuples, so filling the table
	// with blocked tuples takes 128 networks, and refusing the clients behind
	// one shared address takes this many attempts a minute.
	maxLoginAttemptsPerNetwork = 32 * loginAttemptLimit
	maxLoginRequestBody        = 8 << 10
)

type loginAttemptKey [sha256.Size]byte

type loginAttemptWindowState struct {
	attempts int
	resetAt  time.Time
	network  string
}

// loginAttemptLimiter bounds both work per credential tuple and its own
// memory. A tuple is a client address and a name; it allows loginAttemptLimit
// attempts in a window that starts at its first attempt.
//
// A limiter made by newLoginAttemptLimiter also counts each client network (an
// IPv4 address or an IPv6 /64) across its tuples: once the network's tuples
// hold maxLoginAttemptsPerNetwork attempts, every attempt from it is refused
// until one of its windows ends. A network never drops its own tuples to make
// room, because forgetting a tuple would let its client reset the count of
// the name it attacks by trying other names or other addresses of its /64.
//
// A full table makes room by dropping its oldest tuple that is not blocked; a
// blocked tuple is never dropped, so key churn cannot lift an active block. It
// has no cleanup goroutine: the first request at an expiry boundary reclaims
// stale entries.
type loginAttemptLimiter struct {
	mu       sync.Mutex
	attempts map[loginAttemptKey]loginAttemptWindowState
	// perNetwork holds the attempts of each client network's tuples. It is
	// nil in a limiter that counts names across all addresses.
	perNetwork map[string]int
	nextExpiry time.Time
}

func newLoginAttemptLimiter() *loginAttemptLimiter {
	return &loginAttemptLimiter{
		attempts:   make(map[loginAttemptKey]loginAttemptWindowState),
		perNetwork: make(map[string]int),
	}
}

// newAccountAttemptLimiter counts the attempts at a name from all addresses
// together, such as password guesses for one account. Its tuples belong to no
// client network, so no network budget applies; callers pass an empty client
// address.
func newAccountAttemptLimiter() *loginAttemptLimiter {
	return &loginAttemptLimiter{attempts: make(map[loginAttemptKey]loginAttemptWindowState)}
}

// loginClientNetwork groups the addresses one client can take: an IPv4
// address, or the /64 of an IPv6 address, any address of which its host may
// use. The hosts of an IPv6 LAN share one /64 too, so a network's budget
// leaves room for many hosts.
func loginClientNetwork(clientIP string) string {
	trimmed := strings.TrimSpace(clientIP)
	ip := net.ParseIP(trimmed)
	if ip == nil {
		return trimmed
	}
	if v4 := ip.To4(); v4 != nil {
		return v4.String()
	}
	return ip.Mask(net.CIDRMask(64, 128)).String() + "/64"
}

func makeLoginAttemptKey(clientIP, username string) loginAttemptKey {
	identity := strings.TrimSpace(clientIP) + "\x00" + strings.ToLower(strings.TrimSpace(username))
	return sha256.Sum256([]byte(identity))
}

func (l *loginAttemptLimiter) reserve(clientIP, username string) (bool, time.Duration) {
	now := time.Now()
	key := makeLoginAttemptKey(clientIP, username)

	l.mu.Lock()
	defer l.mu.Unlock()

	if !l.nextExpiry.IsZero() && !now.Before(l.nextExpiry) {
		l.pruneExpiredLocked(now)
	}
	state, tracked := l.attempts[key]
	if tracked && state.attempts >= loginAttemptLimit {
		return false, positiveRetryDelay(state.resetAt.Sub(now))
	}
	network := ""
	if l.perNetwork != nil {
		network = loginClientNetwork(clientIP)
		if l.perNetwork[network] >= maxLoginAttemptsPerNetwork {
			return false, l.retryDelayLocked(now)
		}
	}
	if !tracked {
		if len(l.attempts) >= maxTrackedLoginAttempts && !l.evictOldestUnblockedLocked() {
			return false, l.retryDelayLocked(now)
		}
		state = loginAttemptWindowState{resetAt: now.Add(loginAttemptWindow), network: network}
		if l.nextExpiry.IsZero() || state.resetAt.Before(l.nextExpiry) {
			l.nextExpiry = state.resetAt
		}
	}
	state.attempts++
	l.attempts[key] = state
	if l.perNetwork != nil {
		l.perNetwork[network]++
	}
	return true, 0
}

func (l *loginAttemptLimiter) clear(clientIP, username string) {
	key := makeLoginAttemptKey(clientIP, username)
	l.mu.Lock()
	l.deleteLocked(key)
	l.mu.Unlock()
}

func (l *loginAttemptLimiter) deleteLocked(key loginAttemptKey) {
	state, ok := l.attempts[key]
	if !ok {
		return
	}
	delete(l.attempts, key)
	if l.perNetwork == nil {
		return
	}
	if held := l.perNetwork[state.network] - state.attempts; held > 0 {
		l.perNetwork[state.network] = held
	} else {
		delete(l.perNetwork, state.network)
	}
}

// evictOldestUnblockedLocked drops the tuple whose window ends first among
// those not blocked, and reports whether it found one. Dropping it only
// forgets fewer than loginAttemptLimit failures of that tuple.
func (l *loginAttemptLimiter) evictOldestUnblockedLocked() bool {
	var oldest loginAttemptKey
	var oldestReset time.Time
	found := false
	for key, state := range l.attempts {
		if state.attempts >= loginAttemptLimit {
			continue
		}
		if !found || state.resetAt.Before(oldestReset) {
			oldest, oldestReset, found = key, state.resetAt, true
		}
	}
	if found {
		l.deleteLocked(oldest)
	}
	return found
}

func (l *loginAttemptLimiter) retryDelayLocked(now time.Time) time.Duration {
	if l.nextExpiry.IsZero() {
		return loginAttemptWindow
	}
	return positiveRetryDelay(l.nextExpiry.Sub(now))
}

func (l *loginAttemptLimiter) pruneExpiredLocked(now time.Time) {
	nextExpiry := time.Time{}
	for key, state := range l.attempts {
		if !now.Before(state.resetAt) {
			l.deleteLocked(key)
			continue
		}
		if nextExpiry.IsZero() || state.resetAt.Before(nextExpiry) {
			nextExpiry = state.resetAt
		}
	}
	l.nextExpiry = nextExpiry
}

func positiveRetryDelay(delay time.Duration) time.Duration {
	if delay < time.Second {
		return time.Second
	}
	return delay
}

type loginRequest struct {
	Username string `json:"username" binding:"required"`
	Password string `json:"password" binding:"required"`
}

func (h *AuthHandler) Login(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxLoginRequestBody)
	var req loginRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"code": "REQUEST_TOO_LARGE", "message": "request body too large"})
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"code": "BAD_REQUEST", "message": "invalid request body"})
		return
	}
	clientIP := c.ClientIP()
	allowed, retryAfter := h.loginLimiter.reserve(clientIP, req.Username)
	if !allowed {
		retrySeconds := int64((retryAfter + time.Second - 1) / time.Second)
		c.Header("Retry-After", strconv.FormatInt(retrySeconds, 10))
		c.JSON(http.StatusTooManyRequests, gin.H{"code": "RATE_LIMITED", "message": "too many login attempts; try again later"})
		return
	}

	var user db.User
	if err := h.db.Where("username = ?", req.Username).First(&user).Error; err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "UNAUTHORIZED", "message": "invalid credentials"})
		return
	}

	if !user.Enabled || (user.PermissionSource != "" && user.PermissionSource != "local") || user.PasswordHash == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "UNAUTHORIZED", "message": "user disabled"})
		return
	}

	if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(req.Password)); err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "UNAUTHORIZED", "message": "invalid credentials"})
		return
	}
	h.loginLimiter.clear(clientIP, req.Username)

	token, err := middleware.GenerateJWT(h.cfg.JWTSecret, user, h.cfg.TokenTTL)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"code": "INTERNAL_ERROR", "message": "failed to generate token"})
		return
	}

	// Update last login
	now := time.Now()
	h.db.Model(&user).Update("last_login_at", &now)

	resp := contract.LoginResponse{
		Token:     token,
		ExpiresAt: time.Now().Add(h.cfg.TokenTTL).Unix(),
		User:      contract.LoginUser{ID: user.ID, Username: user.Username, Role: contract.IdentityRole(user.Role)},
	}

	zap.L().Info("user logged in", zap.String("username", user.Username))
	c.JSON(http.StatusOK, resp)
}

func (h *AuthHandler) Logout(c *gin.Context) {
	if principal, ok := middleware.PrincipalFromContext(c); ok && principal.SessionID != "" {
		now := time.Now().UTC()
		if err := h.db.Model(&db.IdentitySession{}).Where("id = ? AND user_id = ? AND revoked_at IS NULL", principal.SessionID, principal.ID).Update("revoked_at", now).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"code": "DB_ERROR", "message": "failed to revoke login session"})
			return
		}
	}
	// A local password JWT has no server session: the client discards it.
	c.JSON(http.StatusOK, contract.LogoutResponse{Message: "logged out"})
}

func (h *AuthHandler) Me(c *gin.Context) {
	principal, ok := middleware.PrincipalFromContext(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "UNAUTHORIZED", "message": "principal unavailable"})
		return
	}
	c.JSON(http.StatusOK, principalResponse(principal))
}

func principalResponse(principal middleware.Principal) contract.Principal {
	var permissions *contract.PrincipalTokenPermissions
	if principal.TokenPermissions != nil {
		value := contract.PrincipalTokenPermissions(*principal.TokenPermissions)
		permissions = &value
	}
	return contract.Principal{
		ID: principal.ID, Username: principal.Username, Role: contract.IdentityRole(principal.Role),
		Enabled: principal.Enabled, AuthMethod: contract.PrincipalAuthMethod(principal.AuthMethod),
		TokenPermissions: permissions, CanWrite: principal.CanWrite,
		PermissionSource:     contract.IdentityPermissionSource(principal.PermissionSource),
		LoginMethod:          contract.PrincipalLoginMethod(principal.LoginMethod),
		CanManageCredentials: principal.CanManageCredentials,
		CurrentIdentityID:    principal.CurrentIdentityID, CurrentProviderID: principal.CurrentProviderID,
	}
}

func (h *AuthHandler) Refresh(c *gin.Context) {
	principal, ok := middleware.PrincipalFromContext(c)
	if !ok || principal.AuthMethod != middleware.AuthMethodJWT {
		c.JSON(http.StatusUnauthorized, gin.H{"code": "UNAUTHORIZED", "message": "valid JWT required"})
		return
	}
	user := db.User{
		ID: principal.ID, Username: principal.Username, Role: principal.Role,
		CredentialVersion: principal.CredentialVersion, PermissionSource: principal.PermissionSource,
	}
	expiresAt := time.Now().Add(h.cfg.TokenTTL)
	var token string
	var err error
	if principal.SessionID != "" {
		var session db.IdentitySession
		if lookupErr := h.db.Where("id = ? AND user_id = ?", principal.SessionID, principal.ID).First(&session).Error; lookupErr != nil {
			c.JSON(http.StatusUnauthorized, gin.H{"code": "UNAUTHORIZED", "message": "login session unavailable"})
			return
		}
		token, err = middleware.GenerateIdentityJWT(h.cfg.JWTSecret, user, session, h.cfg.TokenTTL)
		if session.ExpiresAt.Before(expiresAt) {
			expiresAt = session.ExpiresAt
		}
	} else {
		token, err = middleware.GenerateJWT(h.cfg.JWTSecret, user, h.cfg.TokenTTL)
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"code": "INTERNAL_ERROR", "message": "failed to generate token"})
		return
	}
	c.JSON(http.StatusOK, contract.RefreshResponse{Token: token, ExpiresAt: expiresAt.Unix()})
}

// ValidateInitialAdminCredentials combines the stricter first-run username
// rules with the shared interactive credential policy.
func ValidateInitialAdminCredentials(username, password string) error {
	if username != strings.TrimSpace(username) {
		return errors.New("administrator username must not start or end with whitespace")
	}
	if len(username) < 3 || len(username) > 64 {
		return errors.New("administrator username must be between 3 and 64 characters")
	}
	for index, character := range username {
		valid := unicode.IsLetter(character) || unicode.IsDigit(character) || character == '.' || character == '_' || character == '-'
		if !valid || (index == 0 && (character == '.' || character == '_' || character == '-')) {
			return errors.New("administrator username may contain letters, numbers, dots, underscores, and hyphens, and must start with a letter or number")
		}
	}
	return credential.CredentialPolicy.ValidatePassword(username, password)
}

// CreateInitialAdmin creates the first loginable administrator with
// operator-provided credentials. It never overwrites or resets an enabled
// administrator; disabled historical accounts do not block recovery.
func CreateInitialAdmin(database *gorm.DB, username, password string) error {
	if err := ValidateInitialAdminCredentials(username, password); err != nil {
		return err
	}
	var count int64
	if err := database.Model(&db.User{}).
		Where("role = ? AND enabled = ? AND permission_source = ? AND password_hash <> ''", "admin", true, "local").
		Count(&count).Error; err != nil {
		return fmt.Errorf("count administrators: %w", err)
	}
	if count > 0 {
		return ErrInitialAdminExists
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return fmt.Errorf("hash administrator password: %w", err)
	}
	user := db.User{
		Username:          username,
		PasswordHash:      string(hash),
		Role:              "admin",
		Enabled:           true,
		CredentialVersion: db.InitialCredentialVersion,
	}
	if err := database.Create(&user).Error; err != nil {
		return fmt.Errorf("create administrator: %w", err)
	}
	return nil
}

// VerifyExistingAdminCredentials authorizes config recovery without silently
// resetting an administrator from a surviving database.
func VerifyExistingAdminCredentials(database *gorm.DB, username, password string) error {
	var user db.User
	if err := database.Where("username = ? AND role = ? AND enabled = ? AND permission_source = ? AND password_hash <> ''", username, "admin", true, "local").First(&user).Error; err != nil {
		return ErrExistingAdminCredentialMismatch
	}
	if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(password)); err != nil {
		return ErrExistingAdminCredentialMismatch
	}
	return nil
}

// ReconcileSetupState detects a configured document whose loginable
// administrator is missing. A config file is a publication marker only after
// setup commits the administrator, but this guard also repairs a state left by
// a storage-level failure. Explicit headless
// credentials retain their original bootstrap behavior.
func ReconcileSetupState(database *gorm.DB, cfg *config.Config) error {
	if database == nil {
		return errors.New("database is nil")
	}
	if cfg == nil {
		return errors.New("config is nil")
	}
	if cfg.IsDefault {
		return nil
	}
	if os.Getenv("DEPSILO_ADMIN_USERNAME") != "" || os.Getenv("DEPSILO_ADMIN_PASSWORD") != "" {
		return nil
	}
	var count int64
	if err := database.Model(&db.User{}).
		Where("role = ? AND enabled = ? AND permission_source = ? AND password_hash <> ''", "admin", true, "local").
		Count(&count).Error; err != nil {
		return fmt.Errorf("count loginable administrators: %w", err)
	}
	if count > 0 {
		return nil
	}
	if err := config.MarkSetupPending(cfg); err != nil {
		return fmt.Errorf("reopen interactive setup: %w", err)
	}
	zap.L().Warn("configuration has no loginable administrator; reopening interactive setup")
	return nil
}

// generatedPasswordAttempts bounds how many random tokens are drawn for one
// generated administrator password.
const generatedPasswordAttempts = 16

// generateInitialAdminPassword draws random tokens until the password policy
// accepts one for username. The policy rejects a password that contains the
// user name in any case, and a random token contains a three-letter name
// about once in 800 draws, which used to fail the whole start. After
// generatedPasswordAttempts rejected draws the last token is returned, so the
// caller fails with the policy's own error.
func generateInitialAdminPassword(username string, newToken func() (string, error)) (string, error) {
	var password string
	for attempt := 0; attempt < generatedPasswordAttempts; attempt++ {
		var err error
		password, err = newToken()
		if err != nil {
			return "", fmt.Errorf("generate initial administrator password: %w", err)
		}
		if credential.CredentialPolicy.ValidatePassword(username, password) == nil {
			break
		}
	}
	return password, nil
}

// InitialAdminOutcome is what startup must tell the operator about the
// headless administrator bootstrap. The zero value means nothing to report.
type InitialAdminOutcome struct {
	// EnvironmentIgnored is set when DEPSILO_ADMIN_USERNAME or
	// DEPSILO_ADMIN_PASSWORD is present while setup is pending. The variables
	// apply only when a configuration file exists, so no administrator was
	// created from them.
	EnvironmentIgnored bool
	// GeneratedUsername and GeneratedPassword are set only when this startup
	// created the administrator with a random password. A password supplied
	// by the operator is never returned.
	GeneratedUsername string
	GeneratedPassword string
}

// EnsureInitialAdmin bootstraps configured/headless deployments while keeping
// the interactive setup database empty until the wizard supplies credentials.
// Headless installs can provide DEPSILO_ADMIN_USERNAME and
// DEPSILO_ADMIN_PASSWORD; otherwise ReconcileSetupState reopens interactive
// setup when a configured database has no loginable administrator.
//
// newToken supplies the random password of an administrator created without
// DEPSILO_ADMIN_PASSWORD; production passes config.NewSecureToken.
func EnsureInitialAdmin(database *gorm.DB, setupPending bool, newToken func() (string, error)) (InitialAdminOutcome, error) {
	if setupPending {
		if os.Getenv("DEPSILO_ADMIN_USERNAME") == "" && os.Getenv("DEPSILO_ADMIN_PASSWORD") == "" {
			return InitialAdminOutcome{}, nil
		}
		// A blank instance deliberately stays in setup: the wizard also chooses
		// ecosystems and Upstreams. Say so, or the operator believes an
		// administrator exists while the instance still waits for anyone who
		// holds the bootstrap token.
		zap.L().Warn("DEPSILO_ADMIN_USERNAME and DEPSILO_ADMIN_PASSWORD are ignored while initial setup is pending; " +
			"they apply only when a configuration file exists. " +
			"Open /admin in a browser to finish setup, or see docs/deployment.md#scripted-setup")
		return InitialAdminOutcome{EnvironmentIgnored: true}, nil
	}
	var count int64
	if err := database.Model(&db.User{}).
		Where("role = ? AND enabled = ? AND permission_source = ? AND password_hash <> ''", "admin", true, "local").
		Count(&count).Error; err != nil {
		return InitialAdminOutcome{}, fmt.Errorf("count administrators: %w", err)
	}
	if count > 0 {
		return InitialAdminOutcome{}, nil
	}

	username := os.Getenv("DEPSILO_ADMIN_USERNAME")
	if username == "" {
		username = "admin"
	}
	password := os.Getenv("DEPSILO_ADMIN_PASSWORD")
	generated := password == ""
	if generated {
		var err error
		password, err = generateInitialAdminPassword(username, newToken)
		if err != nil {
			return InitialAdminOutcome{}, err
		}
	}
	if err := CreateInitialAdmin(database, username, password); err != nil {
		return InitialAdminOutcome{}, err
	}
	if generated {
		// The password is not one-time: it keeps working across restarts until
		// someone changes it. Only its disclosure happens once.
		zap.L().Warn("created initial administrator with a generated password; it is shown only this once and stays valid until changed",
			zap.String("username", username),
			zap.String("initial_admin_password", password))
		return InitialAdminOutcome{GeneratedUsername: username, GeneratedPassword: password}, nil
	}
	zap.L().Info("created initial administrator from environment",
		zap.String("username", username))
	return InitialAdminOutcome{}, nil
}
