package adapter_test

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/config"
	"depsilo/internal/digest"
	"depsilo/internal/upstream"
)

// A plan's resolved checksum (a RubyGems compact-index checksum, for
// example) is verified before the file is cached; a mismatching download is
// still served, and the next request asks the Upstream again.
func TestTransparentProxyVerifiesThePlanExpectation(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var downloads atomic.Int64
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		downloads.Add(1)
		_, _ = io.WriteString(w, "swapped gem")
	}))
	t.Cleanup(origin.Close)
	manager, database, _ := adaptertest.NewManager(t)
	pool, err := upstream.NewPool([]config.UpstreamConfig{{Name: "origin", URL: origin.URL, Priority: 1, ProbeMode: "passive"}})
	if err != nil {
		t.Fatal(err)
	}
	proxy := adapter.NewTransparentProxy("rubygems", manager, upstream.NewPassiveRecoverySelector(pool), database)
	declared := sha256.Sum256([]byte("published gem"))
	expect, _ := digest.ParseHex(digest.SHA256, hex.EncodeToString(declared[:]))
	engine := gin.New()
	engine.GET("/*path", func(c *gin.Context) {
		proxy.Serve(c, adapter.TransparentPlan{Path: "gems/demo-1.0.0.gem", CacheKey: "rubygems/gems/demo-1.0.0.gem", Expect: []digest.Digest{expect}})
	})
	for range 2 {
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/gems/demo-1.0.0.gem", nil))
		if response.Code != http.StatusOK || response.Body.String() != "swapped gem" {
			t.Fatalf("response = %d %q", response.Code, response.Body.String())
		}
		time.Sleep(50 * time.Millisecond)
	}
	if got := downloads.Load(); got != 2 {
		t.Fatalf("upstream downloads = %d, want 2: the mismatching gem must not be cached", got)
	}
}
