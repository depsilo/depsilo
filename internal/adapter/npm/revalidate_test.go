package npm

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/upstream"
)

// An expired packument revalidates with the validators of the upstream copy
// it was prepared from; a 304 serves the prepared copy again.
func TestPackumentRevalidatesConditionally(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var full, notModified atomic.Int64
	upstreamServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("If-None-Match") == `"packument-v1"` {
			notModified.Add(1)
			w.WriteHeader(http.StatusNotModified)
			return
		}
		full.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("ETag", `"packument-v1"`)
		_, _ = io.WriteString(w, `{"name":"is-number","versions":{}}`)
	}))
	t.Cleanup(upstreamServer.Close)

	const ttl = 20 * time.Millisecond
	manager, database, _ := adaptertest.NewManager(t, cache.Options{MetadataTTL: ttl})
	pool, err := upstream.NewPool([]config.UpstreamConfig{{
		Name: "mock", URL: upstreamServer.URL, Priority: 1, ProbeMode: "passive",
	}})
	if err != nil {
		t.Fatal(err)
	}
	handler := New(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{MetadataTTL: ttl}, database, testNPMTarballSigningKey)
	router := gin.New()
	handler.Register(router.Group("/npm"))
	get := func() string {
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/npm/is-number", nil))
		if response.Code != http.StatusOK {
			t.Fatalf("status = %d, body=%s", response.Code, response.Body.String())
		}
		return response.Body.String()
	}
	first := get()
	time.Sleep(2 * ttl)
	if again := get(); again != first {
		t.Fatalf("revalidated packument = %s, want %s", again, first)
	}
	if full.Load() != 1 || notModified.Load() != 1 {
		t.Fatalf("full fetches = %d, 304s = %d; want 1 each", full.Load(), notModified.Load())
	}
}

// unchangedRegistry is an npm registry whose one package never changes: it
// answers its own ETag with 304, as registry.npmjs.org and
// registry.npmmirror.com do, and serves the package's tarball.
type unchangedRegistry struct {
	server            *httptest.Server
	full, notModified atomic.Int64
}

const unchangedRegistryETag = `"fixture-v1"`

func newUnchangedRegistry(t *testing.T) *unchangedRegistry {
	t.Helper()
	registry := &unchangedRegistry{}
	registry.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/fixture":
			if r.Header.Get("If-None-Match") == unchangedRegistryETag {
				registry.notModified.Add(1)
				w.WriteHeader(http.StatusNotModified)
				return
			}
			registry.full.Add(1)
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("ETag", unchangedRegistryETag)
			_, _ = io.WriteString(w, `{"name":"fixture","versions":{"1.0.0":{"dist":{"tarball":"`+
				registry.server.URL+`/fixture/-/fixture-1.0.0.tgz"}}}}`)
		case "/fixture/-/fixture-1.0.0.tgz":
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = io.WriteString(w, "fixture-tarball")
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(registry.server.Close)
	return registry
}

func (registry *unchangedRegistry) seed(name string) []upstream.SeedSource {
	return []upstream.SeedSource{{Ecosystem: "npm", Upstreams: []config.UpstreamConfig{{
		Name: name, URL: registry.server.URL, Priority: 1, ProbeMode: "passive",
	}}}}
}

// bootstrapNPMRegistry imports sources (or, before setup, builtIn) as the
// server does at start and returns the runtime registry built from the rows.
func bootstrapNPMRegistry(t *testing.T, database *gorm.DB, sources, builtIn []upstream.SeedSource) *upstream.Registry {
	t.Helper()
	result, err := upstream.ReconcileBootstrap(database, sources, builtIn)
	if err != nil {
		t.Fatal(err)
	}
	registry, err := upstream.NewRegistry(database, result.ActiveEcosystems)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(registry.Close)
	return registry
}

func newRegistryRouter(manager *cache.Manager, database *gorm.DB, registry *upstream.Registry, ttl time.Duration) *gin.Engine {
	handler := New(manager, upstream.NewPassiveRecoverySelector(registry.Pools()["npm"]), config.CacheConfig{MetadataTTL: ttl}, database, testNPMTarballSigningKey)
	router := gin.New()
	handler.Register(router.Group("/npm"))
	return router
}

func onlyNPMUpstream(t *testing.T, registry *upstream.Registry) upstream.RuntimeUpstream {
	t.Helper()
	var found []upstream.RuntimeUpstream
	for _, item := range registry.List() {
		if item.AdapterType == "npm" {
			found = append(found, item)
		}
	}
	if len(found) != 1 {
		t.Fatalf("npm upstreams = %+v, want one", found)
	}
	return found[0]
}

func renameNPMUpstream(t *testing.T, registry *upstream.Registry, name string) {
	t.Helper()
	current := onlyNPMUpstream(t, registry)
	if _, err := registry.Update(context.Background(), current.ID, upstream.MutationInput{
		AdapterType: "npm", Name: name, URL: current.URL, Priority: current.Priority,
		ProbeMode: current.ProbeMode, ProbeInterval: current.ProbeInterval,
	}); err != nil {
		t.Fatal(err)
	}
}

// requireTarball installs the package's tarball the way the npm client does:
// it reads the packument through Depsilo and follows the signed URL in it.
// It returns once the packument the request read or filled is committed, so
// the next step starts from that cached copy.
func requireTarball(t *testing.T, router http.Handler, database *gorm.DB, when string) {
	t.Helper()
	start := time.Now()
	response := requestURLPath(t, router, requestNPMMetadataTarballURL(t, router))
	if response.Code != http.StatusOK || response.Body.String() != "fixture-tarball" {
		t.Fatalf("%s: tarball status = %d, body=%q", when, response.Code, response.Body.String())
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		var entry db.CacheEntry
		if err := database.Where("key = ?", metadataCacheKeyForAccept(MetadataCacheKey("fixture"), "")).Limit(1).Find(&entry).Error; err != nil {
			t.Fatal(err)
		}
		if entry.ExpiresAt != nil && entry.ExpiresAt.After(start) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s: the packument was not committed", when)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// A packument binds its tarballs to the Upstream that served it. A 304 from
// that Upstream's server must not keep the binding once the Upstream is
// another source (here renamed in Admin): the copy is downloaded again and
// bound to the current source, so its tarballs install.
func TestRevalidatedPackumentRebindsAfterItsUpstreamChanges(t *testing.T) {
	gin.SetMode(gin.TestMode)
	origin := newUnchangedRegistry(t)
	const ttl = 30 * time.Millisecond
	manager, database, _ := adaptertest.NewManager(t, cache.Options{MetadataTTL: ttl})
	registry := bootstrapNPMRegistry(t, database, origin.seed("mock"), nil)
	router := newRegistryRouter(manager, database, registry, ttl)
	requireTarball(t, router, database, "before the change")

	renameNPMUpstream(t, registry, "renamed")
	time.Sleep(2 * ttl)
	requireTarball(t, router, database, "after the rename and a revalidation")
	if full, notModified := origin.full.Load(), origin.notModified.Load(); full != 2 || notModified != 0 {
		t.Fatalf("full packuments = %d, 304s = %d; want the copy of the old source downloaded again", full, notModified)
	}

	// The new copy keeps the validators of the source it is bound to now.
	time.Sleep(2 * ttl)
	requireTarball(t, router, database, "after the next revalidation")
	if full, notModified := origin.full.Load(), origin.notModified.Load(); full != 2 || notModified != 1 {
		t.Fatalf("full packuments = %d, 304s = %d; want the rebound copy confirmed by a 304", full, notModified)
	}
}

// A copy that is still fresh is not served while it names a source the pool
// no longer has: its tarballs would answer 404 for the rest of the TTL.
func TestFreshPackumentOfAChangedUpstreamIsPreparedAgain(t *testing.T) {
	gin.SetMode(gin.TestMode)
	origin := newUnchangedRegistry(t)
	manager, database, _ := adaptertest.NewManager(t, cache.Options{MetadataTTL: time.Hour})
	registry := bootstrapNPMRegistry(t, database, origin.seed("mock"), nil)
	router := newRegistryRouter(manager, database, registry, time.Hour)
	requireTarball(t, router, database, "before the change")

	renameNPMUpstream(t, registry, "renamed")
	requireTarball(t, router, database, "right after the rename")
	if full := origin.full.Load(); full != 2 {
		t.Fatalf("full packuments = %d, want the copy of the old source prepared again", full)
	}
	requireTarball(t, router, database, "on the next request")
	if full := origin.full.Load(); full != 2 {
		t.Fatalf("full packuments = %d, want the rebound copy served from the cache", full)
	}
}

// First-run sequence: packages are installed before setup, setup writes the
// config, and the restarted instance imports the configured Upstream again
// with a new row ID (a built-in that setup keeps would keep its row; an
// Upstream the config lists itself does not). The next install after the TTL
// gets a 304 from the unchanged registry and must still receive tarball URLs
// that resolve.
func TestPackumentRebindsAfterSetupImportsTheUpstreamsAgain(t *testing.T) {
	gin.SetMode(gin.TestMode)
	origin := newUnchangedRegistry(t)
	const ttl = 30 * time.Millisecond
	manager, database, _ := adaptertest.NewManager(t, cache.Options{MetadataTTL: ttl})
	seed := origin.seed("official")

	beforeSetup := bootstrapNPMRegistry(t, database, nil, seed)
	requireTarball(t, newRegistryRouter(manager, database, beforeSetup, ttl), database, "before setup")
	preSetupID := onlyNPMUpstream(t, beforeSetup).ID

	afterSetup := bootstrapNPMRegistry(t, database, seed, nil)
	if id := onlyNPMUpstream(t, afterSetup).ID; id == preSetupID {
		t.Fatalf("setup kept row %d; the sequence needs the import that gives the Upstream a new row", id)
	}
	router := newRegistryRouter(manager, database, afterSetup, ttl)
	time.Sleep(2 * ttl)
	requireTarball(t, router, database, "after setup")
	if full := origin.full.Load(); full != 2 {
		t.Fatalf("full packuments = %d, want the pre-setup copy prepared again", full)
	}
}

// An Admin index refresh or a proactive update check of a copy bound to a
// changed source rebinds it and reports the refresh, not "not modified".
func TestForcedRefreshRebindsAPackumentOfAChangedUpstream(t *testing.T) {
	gin.SetMode(gin.TestMode)
	origin := newUnchangedRegistry(t)
	manager, database, _ := adaptertest.NewManager(t, cache.Options{MetadataTTL: time.Hour})
	registry := bootstrapNPMRegistry(t, database, origin.seed("mock"), nil)
	router := newRegistryRouter(manager, database, registry, time.Hour)
	requireTarball(t, router, database, "before the change")

	renameNPMUpstream(t, registry, "renamed")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	forced, tracker := cache.WithTrackedForceRefresh(ctx)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/npm/fixture", nil).WithContext(forced))
	if response.Code != http.StatusOK {
		t.Fatalf("forced refresh status = %d, body=%s", response.Code, response.Body.String())
	}
	outcome, err := tracker.Outcome(ctx)
	if err != nil || outcome.NotModified {
		t.Fatalf("forced refresh outcome = %+v, %v; want a refreshed copy", outcome, err)
	}
	requireTarball(t, router, database, "after the forced refresh")
}
