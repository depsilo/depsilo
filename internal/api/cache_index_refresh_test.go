package api

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/adapter/pypi"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/rules"
	"depsilo/internal/traffic"
	"depsilo/internal/upstream"
)

func TestCacheIndexProxyPathSupportsConfiguredExtraPyPIIndex(t *testing.T) {
	for _, key := range []string{
		"extra:private/simple/pillow/index.html",
		"extra:private/simple/pillow/_signed/v1/" + strings.Repeat("a", 64) + "/index.html",
	} {
		entry := db.CacheEntry{
			AdapterType: "extra:private",
			CacheKind:   db.CacheKindMetadata,
			Key:         key,
		}
		got, err := cacheIndexProxyPath(entry, []config.ExtraIndexConfig{{Name: "private", Path: "python/private"}}, config.DockerConfig{})
		if err != nil {
			t.Fatal(err)
		}
		if got != "/python/private/simple/pillow/" {
			t.Fatalf("extra index proxy path = %q", got)
		}
	}

	entry := db.CacheEntry{AdapterType: "extra:private", CacheKind: db.CacheKindMetadata, Key: "extra:private/simple/pillow/index.html"}
	if _, err := cacheIndexProxyPath(entry, []config.ExtraIndexConfig{{Name: "private", Path: "../admin"}}, config.DockerConfig{}); err == nil {
		t.Fatal("unsafe configured route was accepted")
	}
}

func TestCacheIndexProxyPathSupportsPyTorchChannelFamily(t *testing.T) {
	entry := db.CacheEntry{
		AdapterType: "extra:pytorch",
		CacheKind:   db.CacheKindMetadata,
		Key:         "extra:pytorch/channels/rocm6.4/simple/torch/index.html",
	}
	indexes := []config.ExtraIndexConfig{{
		Name: "pytorch", Kind: config.ExtraIndexKindPyTorch, Path: "pypi-torch",
	}}
	got, err := cacheIndexProxyPath(entry, indexes, config.DockerConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if got != "/pypi-torch/rocm6.4/simple/torch/" {
		t.Fatalf("PyTorch channel proxy path = %q", got)
	}

	entry.Key = "extra:pytorch/channels/../simple/torch/index.html"
	if _, err := cacheIndexProxyPath(entry, indexes, config.DockerConfig{}); err == nil {
		t.Fatal("unsafe PyTorch channel cache key was accepted")
	}
}

func TestCacheIndexProxyPathSupportsDockerMetadata(t *testing.T) {
	dockerConfig := config.DockerConfig{
		DefaultRegistry: "dockerhub",
		Registries: []config.RegistryConfig{
			{Name: "dockerhub", URL: "https://registry-1.docker.io"},
			{Name: "private", URL: "https://registry.example.com:5443"},
		},
	}
	tests := []struct {
		name  string
		entry db.CacheEntry
		want  string
	}{
		{
			name: "tag list",
			entry: db.CacheEntry{AdapterType: "docker", CacheKind: db.CacheKindMetadata,
				Key: "docker/dockerhub/tags/library/alpine/list"},
			want: "/v2/registry-1.docker.io/library/alpine/tags/list",
		},
		{
			name: "tagged manifest in non-default registry",
			entry: db.CacheEntry{AdapterType: "docker", CacheKind: db.CacheKindMetadata,
				Key: "docker/private/manifests/team/app/v1.2.3"},
			want: "/v2/registry.example.com:5443/team/app/manifests/v1.2.3",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := cacheIndexProxyPath(tt.entry, nil, dockerConfig)
			if err != nil {
				t.Fatal(err)
			}
			if got != tt.want {
				t.Fatalf("docker proxy path = %q, want %q", got, tt.want)
			}
		})
	}

	digest := db.CacheEntry{AdapterType: "docker", CacheKind: db.CacheKindMetadata,
		Key: "docker/dockerhub/manifests/library/alpine/sha256__abc"}
	if _, err := cacheIndexProxyPath(digest, nil, dockerConfig); err == nil {
		t.Fatal("digest-addressed Docker manifest was accepted as mutable metadata")
	}
}

// The relayed Go checksum database is cached as metadata, yet nothing in it is
// an index: a refresh must be refused before any route is asked.
func TestCacheIndexRefresherRefusesTheGoChecksumDatabase(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var requests atomic.Int64
	router := gin.New()
	router.NoRoute(func(c *gin.Context) {
		requests.Add(1)
		c.Status(http.StatusOK)
	})
	refresher := NewCacheIndexRefresher(router, nil, config.DockerConfig{}, nil)

	for _, key := range []string{
		"go/sumdb/sum.golang.org/supported",
		"go/sumdb/sum.golang.org/latest",
		"go/sumdb/sum.golang.org/lookup/example.com/mod@v1.0.0",
		"go/sumdb/sum.golang.org/tile/8/0/x001/234",
		// No request produces this key; the prefix alone must decide.
		"go/sumdb/sum.golang.org/@latest",
	} {
		entry := db.CacheEntry{ID: 7, AdapterType: "go", CacheKind: db.CacheKindMetadata, Key: key}
		if _, err := refresher(context.Background(), entry); err == nil {
			t.Errorf("refresh of %s succeeded, want it refused", key)
		}
	}
	if requests.Load() != 0 {
		t.Fatalf("a checksum database refresh reached the router %d times", requests.Load())
	}

	// A module version list is still refreshable through the same seam.
	list := db.CacheEntry{ID: 8, AdapterType: "go", CacheKind: db.CacheKindMetadata, Key: "go/example.com/mod/@v/list"}
	if path, err := cacheIndexProxyPath(list, nil, config.DockerConfig{}); err != nil || path != "/go/example.com/mod/@v/list" {
		t.Fatalf("module version list proxy path = %q, %v", path, err)
	}
}

func TestCacheIndexRefresherForcesFreshPyPIEntryThroughProxy(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var upstreamCalls atomic.Int64
	upstreamServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		switch got := r.Header.Get("If-None-Match"); got {
		case `"pillow-v1"`:
		case `"pillow-v2"`:
			w.WriteHeader(http.StatusNotModified)
			return
		default:
			t.Errorf("If-None-Match = %q", got)
		}
		w.Header().Set("Content-Type", "text/html")
		w.Header().Set("ETag", `"pillow-v2"`)
		_, _ = io.WriteString(w, `<html><a href="https://files.pythonhosted.org/packages/aa/pillow-12.3.0.whl">pillow-12.3.0.whl</a></html>`)
	}))
	defer upstreamServer.Close()

	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "refresh.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	storage, err := cache.NewLocalStorage(filepath.Join(t.TempDir(), "cache"))
	if err != nil {
		t.Fatal(err)
	}
	key := pypi.IndexCacheKey("pypi", "pillow")
	old := `<html><a href="/pypi/files/packages/aa/pillow-12.2.0.whl">pillow-12.2.0.whl</a></html>`
	if err := storage.Put(context.Background(), key, strings.NewReader(old), int64(len(old)), "text/html"); err != nil {
		t.Fatal(err)
	}
	entry := db.CacheEntry{
		Key: key, AdapterType: "pypi", CacheKind: db.CacheKindMetadata,
		PackageName: "pillow", StoragePath: key, ContentType: "text/html",
		ETag: `"pillow-v1"`, ExpiresAt: new(time.Now().Add(time.Hour)), LastAccessed: time.Now(),
	}
	if err := database.Create(&entry).Error; err != nil {
		t.Fatal(err)
	}
	originalExpiry := entry.ExpiresAt

	pool, err := upstream.NewPool([]config.UpstreamConfig{{
		Name: "mock", URL: upstreamServer.URL, Priority: 1, ProbeMode: "passive",
	}})
	if err != nil {
		t.Fatal(err)
	}
	manager := cache.NewManager(storage, database, cache.NewEventBus(), cache.Options{})
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := manager.Close(ctx); err != nil {
			t.Errorf("close cache manager: %v", err)
		}
	})
	handler := pypi.New(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{
		MetadataTTL: 5 * time.Minute,
	}, database)
	router := gin.New()
	handler.Register(router.Group("/pypi"))

	var background []cache.BackgroundTraffic
	refresher := NewCacheIndexRefresher(router, nil, config.DockerConfig{}, func(reported cache.BackgroundTraffic) {
		background = append(background, reported)
	})
	// A manual refresh runs inside the Admin request, which carries an
	// accumulator of its own.
	adminRequest := traffic.NewAttribution()
	outcome, err := refresher(traffic.WithAttribution(context.Background(), adminRequest), entry)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Upstream != "mock" || !outcome.Changed {
		t.Fatalf("refresh outcome = %+v", outcome)
	}
	// The refresh is no client's request: its upstream exchange is reported
	// as background traffic, and the Admin request is not charged with it.
	if len(background) != 1 || background[0].AdapterType != "pypi" || background[0].Upstream != "mock" ||
		background[0].Requests != 1 || background[0].Bytes <= 0 {
		t.Fatalf("background traffic = %+v, want one pypi exchange through mock", background)
	}
	if requests, bytes := adminRequest.Seal(); requests != 0 || bytes != 0 {
		t.Fatalf("the Admin request was charged %d exchanges and %d bytes", requests, bytes)
	}
	if upstreamCalls.Load() != 1 {
		t.Fatalf("upstream calls = %d, want 1", upstreamCalls.Load())
	}

	var refreshed db.CacheEntry
	if err := database.First(&refreshed, entry.ID).Error; err != nil {
		t.Fatal(err)
	}
	if refreshed.ExpiresAt.Equal(*originalExpiry) || refreshed.ETag != `"pillow-v2"` {
		t.Fatalf("refreshed entry = %+v", refreshed)
	}
	reader, _, err := storage.Get(context.Background(), key)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	body, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(body), "pillow-12.3.0") {
		t.Fatalf("stored refreshed index = %s", body)
	}

	firstRefreshExpiry := refreshed.ExpiresAt
	outcome, err = refresher(context.Background(), refreshed)
	if err != nil {
		t.Fatalf("conditional 304 refresh: %v", err)
	}
	if outcome.Upstream != "mock" || outcome.Changed {
		t.Fatalf("304 refresh outcome = %+v", outcome)
	}
	if upstreamCalls.Load() != 2 {
		t.Fatalf("upstream calls after 304 = %d, want 2", upstreamCalls.Load())
	}
	var internalAccessLogs int64
	if err := database.Model(&db.AccessLog{}).Count(&internalAccessLogs).Error; err != nil {
		t.Fatal(err)
	}
	if internalAccessLogs != 0 {
		t.Fatalf("internal index refresh wrote %d access logs", internalAccessLogs)
	}
	var revalidated db.CacheEntry
	if err := database.First(&revalidated, entry.ID).Error; err != nil {
		t.Fatal(err)
	}
	if !revalidated.ExpiresAt.After(*firstRefreshExpiry) {
		t.Fatalf("304 did not extend expiry: before=%v after=%v", firstRefreshExpiry, revalidated.ExpiresAt)
	}
}

// The refresher enters the same Gin engine as client requests, so package
// rules middleware applies to it: a package-level deny stops the refresh
// before any upstream exchange.
func TestCacheIndexRefresherHonorsPackageDenyRules(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var upstreamCalls atomic.Int64
	upstreamServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		w.Header().Set("Content-Type", "text/html")
		_, _ = io.WriteString(w, `<html></html>`)
	}))
	defer upstreamServer.Close()

	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "refresh-deny.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	ruleStore := rules.NewStore(database)
	if err := ruleStore.Create(&db.PackageRule{
		Ecosystem: "pypi", PackageName: "pillow", Version: "*", Action: "deny", Reason: "denied for the test",
	}); err != nil {
		t.Fatal(err)
	}
	storage, err := cache.NewLocalStorage(filepath.Join(t.TempDir(), "cache"))
	if err != nil {
		t.Fatal(err)
	}
	key := pypi.IndexCacheKey("pypi", "pillow")
	entry := db.CacheEntry{
		Key: key, AdapterType: "pypi", CacheKind: db.CacheKindMetadata,
		PackageName: "pillow", StoragePath: key, ContentType: "text/html",
		ExpiresAt: new(time.Now().Add(time.Hour)), LastAccessed: time.Now(),
	}
	if err := database.Create(&entry).Error; err != nil {
		t.Fatal(err)
	}
	pool, err := upstream.NewPool([]config.UpstreamConfig{{
		Name: "mock", URL: upstreamServer.URL, Priority: 1, ProbeMode: "passive",
	}})
	if err != nil {
		t.Fatal(err)
	}
	manager := cache.NewManager(storage, database, cache.NewEventBus(), cache.Options{})
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := manager.Close(ctx); err != nil {
			t.Errorf("close cache manager: %v", err)
		}
	})
	handler := pypi.New(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{
		MetadataTTL: 5 * time.Minute,
	}, database)
	router := gin.New()
	router.Use(rules.Middleware(rules.NewEngine(ruleStore)))
	handler.Register(router.Group("/pypi"))

	refresher := NewCacheIndexRefresher(router, nil, config.DockerConfig{}, nil)
	if _, err := refresher(context.Background(), entry); err == nil || !strings.Contains(err.Error(), "HTTP 403") {
		t.Fatalf("refresh of a denied package error = %v, want HTTP 403", err)
	}
	if upstreamCalls.Load() != 0 {
		t.Fatalf("upstream calls = %d, want 0 for a denied package", upstreamCalls.Load())
	}
}

func TestCacheIndexRefresherReturnsProxyFailureWithoutTouchingExpiry(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstreamServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "https://alice:secret@example.test/private?token=hidden", http.StatusBadGateway)
	}))
	defer upstreamServer.Close()

	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "failure.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	storage, err := cache.NewLocalStorage(filepath.Join(t.TempDir(), "failure-cache"))
	if err != nil {
		t.Fatal(err)
	}
	key := pypi.IndexCacheKey("pypi", "pillow")
	old := "<html>pillow-12.2.0</html>"
	if err := storage.Put(context.Background(), key, strings.NewReader(old), int64(len(old)), "text/html"); err != nil {
		t.Fatal(err)
	}
	entry := db.CacheEntry{
		Key: key, AdapterType: "pypi", CacheKind: db.CacheKindMetadata,
		PackageName: "pillow", StoragePath: key, ContentType: "text/html", ETag: `"pillow-v1"`,
		ExpiresAt: new(time.Now().Add(time.Hour)), LastAccessed: time.Now(),
	}
	if err := database.Create(&entry).Error; err != nil {
		t.Fatal(err)
	}

	pool, err := upstream.NewPool([]config.UpstreamConfig{{
		Name: "mock", URL: upstreamServer.URL, Priority: 1, ProbeMode: "passive",
	}})
	if err != nil {
		t.Fatal(err)
	}
	manager := cache.NewManager(storage, database, cache.NewEventBus(), cache.Options{})
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := manager.Close(ctx); err != nil {
			t.Errorf("close cache manager: %v", err)
		}
	})
	handler := pypi.New(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{
		MetadataTTL: 5 * time.Minute,
	}, database)
	router := gin.New()
	handler.Register(router.Group("/pypi"))

	refresher := NewCacheIndexRefresher(router, nil, config.DockerConfig{}, nil)
	outcome, err := refresher(context.Background(), entry)
	if err == nil || !strings.Contains(err.Error(), "HTTP 502") {
		t.Fatalf("refresh error = %v", err)
	}
	if outcome.Upstream != "mock" {
		t.Fatalf("failure outcome = %+v, want selected upstream mock", outcome)
	}
	for _, secret := range []string{"alice", "secret", "private", "token", "hidden"} {
		if strings.Contains(err.Error(), secret) {
			t.Fatalf("refresh error disclosed %q: %v", secret, err)
		}
	}
	var after db.CacheEntry
	if err := database.First(&after, entry.ID).Error; err != nil {
		t.Fatal(err)
	}
	if !after.ExpiresAt.Equal(*entry.ExpiresAt) {
		t.Fatalf("failed refresh changed expiry from %v to %v", entry.ExpiresAt, after.ExpiresAt)
	}
}
