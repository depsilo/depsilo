package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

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
