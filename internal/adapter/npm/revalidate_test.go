package npm

import (
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/cache"
	"depsilo/internal/config"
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
