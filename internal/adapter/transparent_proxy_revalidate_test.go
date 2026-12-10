package adapter_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/upstream"
)

// Expired metadata revalidates with the cached copy's validators. A 304 is
// the pool's answer: the copy is served and extended, and no other member is
// asked.
func TestTransparentProxyRevalidatesMetadataConditionally(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var conditional, secondCalls atomic.Int64
	first := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("If-None-Match") == `"index-v1"` {
			conditional.Add(1)
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", `"index-v1"`)
		_, _ = io.WriteString(w, "index v1")
	}))
	t.Cleanup(first.Close)
	second := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		secondCalls.Add(1)
		_, _ = io.WriteString(w, "other mirror")
	}))
	t.Cleanup(second.Close)

	const ttl = 20 * time.Millisecond
	manager, database, _ := adaptertest.NewManager(t, cache.Options{MetadataTTL: ttl})
	pool, err := upstream.NewPool([]config.UpstreamConfig{
		{Name: "first", URL: first.URL, Priority: 1, ProbeMode: "passive"},
		{Name: "second", URL: second.URL, Priority: 2, ProbeMode: "passive"},
	})
	if err != nil {
		t.Fatal(err)
	}
	proxy := adapter.NewTransparentProxy("apt", manager, upstream.NewPassiveRecoverySelector(pool), database)
	proxy.RetryMissingArtifacts = true
	const key = "apt/debian/debian/dists/bookworm/InRelease"
	engine := gin.New()
	engine.GET("/*path", func(c *gin.Context) {
		proxy.Serve(c, adapter.TransparentPlan{Path: "debian/dists/bookworm/InRelease", CacheKey: key})
	})
	get := func() string {
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/InRelease", nil))
		if response.Code != http.StatusOK {
			t.Fatalf("status = %d %q", response.Code, response.Body.String())
		}
		return response.Body.String()
	}
	if body := get(); body != "index v1" {
		t.Fatalf("first fill = %q", body)
	}
	time.Sleep(2 * ttl)
	if body := get(); body != "index v1" {
		t.Fatalf("revalidated copy = %q", body)
	}
	if conditional.Load() != 1 || secondCalls.Load() != 0 {
		t.Fatalf("conditional requests = %d, second member calls = %d; want 1 and 0", conditional.Load(), secondCalls.Load())
	}
	var entry db.CacheEntry
	if err := database.Where("key = ?", key).First(&entry).Error; err != nil {
		t.Fatal(err)
	}
	if entry.ExpiresAt == nil || !entry.ExpiresAt.After(time.Now()) {
		t.Fatalf("304 did not extend the entry: %v", entry.ExpiresAt)
	}
}
