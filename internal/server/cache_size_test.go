package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"depsilo/internal/config"
	"depsilo/internal/db"
)

func TestCacheSizingIsAutomaticUnlessFixed(t *testing.T) {
	database := serverTestDB(t)
	if err := database.Create(&db.CacheEntry{Key: "pypi/a", AdapterType: "pypi", Size: 3 << 30}).Error; err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{
		Storage: config.StorageConfig{Type: "local", Path: t.TempDir()},
		Cache:   config.CacheConfig{LRUThreshold: 90, EcosystemSharePercent: map[string]int{"huggingface": 60}},
	}
	sizing := resolveCacheSizing(database, cfg)
	if !sizing.automatic || !sizing.freeKnown || sizing.maxBytes <= 0 {
		t.Fatalf("automatic sizing = %+v", sizing)
	}
	want, _ := config.EffectiveCacheBytes("local", 0, sizing.free, 3<<30, true)
	if sizing.maxBytes != want {
		t.Fatalf("maxBytes = %d, want %d (free plus what the cache holds)", sizing.maxBytes, want)
	}
	if sizing.shares["huggingface"] != sizing.maxBytes/100*60 {
		t.Fatalf("shares = %v", sizing.shares)
	}

	cfg.Cache.MaxSizeGB = 7
	fixed := resolveCacheSizing(database, cfg)
	if fixed.automatic || fixed.maxBytes != 7<<30 {
		t.Fatalf("fixed sizing = %+v", fixed)
	}
}

// A cache disk without free space, with nothing cached yet, logs that it is
// nearly full and still starts: the automatic size stays positive, as cache
// retention requires, so the cache stores next to nothing and packages are
// served from their Upstreams. Before, the size was 0 bytes and startup
// failed with "cache retention: max bytes must be positive".
func TestServerStartsOnAFullCacheDisk(t *testing.T) {
	gin.SetMode(gin.TestMode)
	previous := cacheDiskSpace
	cacheDiskSpace = func(string) (int64, int64, error) { return 16 << 20, 0, nil }
	t.Cleanup(func() { cacheDiskSpace = previous })
	core, logs := observer.New(zap.WarnLevel)
	t.Cleanup(zap.ReplaceGlobals(zap.New(core)))

	directory := t.TempDir()
	configPath := filepath.Join(directory, "config.toml")
	document := fmt.Sprintf(`
[server]
host = "127.0.0.1"
port = 0
log_level = "error"

[database]
driver = "sqlite"
dsn = %q

[storage]
type = "local"
path = %q

[access_log]
rollup_enabled = false
backfill_on_start = false
retention_days = 0
rollup_retention_days = 0

[upstream_updates]
enabled = false

[security]
enabled = false

[supply_chain.blocklist]
enabled = false

[supply_chain.tamper_detection]
enabled = false

[auth]
jwt_secret = "integration-test-secret-with-sufficient-length"
token_ttl = "1h"

[extra_index_presets]
enabled = false

[pypi]
builtin_upstreams = true
`, filepath.Join(directory, "server.db"), filepath.Join(directory, "cache"))
	if err := os.WriteFile(configPath, []byte(document), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"DEPSILO_DATABASE_DSN", "DEPSILO_STORAGE_PATH", "DEPSILO_CACHE_MAX_SIZE_GB"} {
		t.Setenv(key, "")
	}
	t.Setenv("DEPSILO_CONFIG", configPath)
	t.Setenv("DEPSILO_ADMIN_PASSWORD", "integration-Test-password-123")

	ctx, cancel := context.WithCancel(context.Background())
	server, err := StartServer(ctx, zap.NewAtomicLevel())
	if err != nil {
		cancel()
		t.Fatalf("a full cache disk stopped startup: %v", err)
	}
	t.Cleanup(func() {
		cancel()
		shutdownContext, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer shutdownCancel()
		if err := Shutdown(shutdownContext, server); err != nil {
			t.Errorf("shutdown server: %v", err)
		}
	})
	if warnings := logs.FilterMessageSnippet("the cache disk is nearly full").All(); len(warnings) != 1 ||
		warnings[0].ContextMap()["max_bytes"] != int64(1) {
		t.Fatalf("nearly-full warnings = %+v", logs.All())
	}
	recorder := httptest.NewRecorder()
	server.Handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "http://depsilo.internal/health", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("health = %d %s", recorder.Code, recorder.Body.String())
	}
}

func TestHuggingFaceGuardKeepsAFileWithinTheShareTarget(t *testing.T) {
	cfg := &config.Config{
		Storage: config.StorageConfig{Type: "s3"},
		Cache:   config.CacheConfig{LRUThreshold: 90},
	}
	sizing := cacheSizing{maxBytes: 1000, shares: map[string]int64{"huggingface": 600}}
	guard := sizing.huggingFaceGuard(cfg)
	// The share's target is 80% of 600.
	if !guard(480) || guard(481) {
		t.Fatalf("guard(480) = %v, guard(481) = %v; want the share target as the limit", guard(480), guard(481))
	}

	cfg.Storage = config.StorageConfig{Type: "local", Path: t.TempDir()}
	huge := cacheSizing{maxBytes: 1 << 62, shares: map[string]int64{"huggingface": 1 << 61}}
	if huge.huggingFaceGuard(cfg)(1 << 60) {
		t.Fatal("a file larger than the free space was allowed into the cache")
	}
}

func TestInactiveEcosystemsAnswerNotServed(t *testing.T) {
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	registerNotServedRoutes(engine, engine.Group("/p/:slug"), []string{"pypi", "npm"})
	for _, test := range []struct {
		path, wantMessage string
		header            bool
	}{
		{"/huggingface/api/models/acme/model", "[huggingface] builtin_upstreams = true", true},
		{"/p/team/huggingface/api/models/acme/model", "[huggingface] builtin_upstreams = true", true},
		{"/go/golang.org/x/mod/@v/list", "[go] builtin_upstreams = true", false},
		{"/helm/index.yaml", "under [[helm.upstreams]]", false},
	} {
		recorder := httptest.NewRecorder()
		engine.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, test.path, nil))
		var body struct{ Code, Message string }
		if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
			t.Fatalf("%s: %v (%s)", test.path, err, recorder.Body.String())
		}
		if recorder.Code != http.StatusNotFound || body.Code != "ECOSYSTEM_NOT_SERVED" || !strings.Contains(body.Message, test.wantMessage) {
			t.Fatalf("%s = %d %+v", test.path, recorder.Code, body)
		}
		if got := recorder.Header().Get("X-Error-Message") != ""; got != test.header {
			t.Fatalf("%s X-Error-Message present = %v, want %v", test.path, got, test.header)
		}
	}
	served := httptest.NewRecorder()
	engine.ServeHTTP(served, httptest.NewRequest(http.MethodGet, "/pypi/simple/pip/", nil))
	if served.Code != http.StatusNotFound || strings.Contains(served.Body.String(), "ECOSYSTEM_NOT_SERVED") {
		t.Fatalf("a served ecosystem got the not-served answer: %d %s", served.Code, served.Body.String())
	}
}
