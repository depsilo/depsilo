package cargo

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

	"depsilo/internal/config"
)

// The index declares each crate's SHA-256. A download that does not match it
// still reaches cargo, which checks the same checksum, but is not cached, so
// the next request asks the Upstream again.
func TestCrateDownloadIsVerifiedAgainstTheIndexChecksum(t *testing.T) {
	gin.SetMode(gin.TestMode)
	pubtime := time.Now().UTC().Add(-30 * 24 * time.Hour).Format(time.RFC3339)
	good := sha256.Sum256([]byte("crate-bytes"))
	for _, test := range []struct {
		name      string
		served    string
		downloads int64
	}{
		{name: "matching crate is cached", served: "crate-bytes", downloads: 1},
		{name: "mismatching crate is not cached", served: "other-bytes", downloads: 2},
	} {
		t.Run(test.name, func(t *testing.T) {
			var downloads atomic.Int64
			origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/ac/me/acme-demo":
					_, _ = io.WriteString(w, `{"name":"acme-demo","vers":"2.0.0","cksum":"`+hex.EncodeToString(good[:])+`","pubtime":"`+pubtime+`"}`)
				case "/api/v1/crates/acme-demo/2.0.0/download":
					downloads.Add(1)
					_, _ = io.WriteString(w, test.served)
				default:
					http.NotFound(w, r)
				}
			}))
			t.Cleanup(origin.Close)
			handler, _ := newCargoTestHandler(t, origin.URL, config.CacheConfig{MetadataTTL: time.Hour})
			for range 2 {
				response := requestCrate(t, handler, "2.0.0")
				if response.Code != http.StatusOK || response.Body.String() != test.served {
					t.Fatalf("download = %d %q", response.Code, response.Body.String())
				}
				time.Sleep(50 * time.Millisecond)
			}
			if got := downloads.Load(); got != test.downloads {
				t.Fatalf("upstream downloads = %d, want %d", got, test.downloads)
			}
		})
	}
}
