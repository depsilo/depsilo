package huggingface

import (
	"crypto/sha1"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/db"
)

// A commit-pinned file is cached only when its bytes match the digest the Hub
// declared in X-Linked-Etag: the SHA-256 of an LFS file, or the Git blob SHA-1
// of a regular file with X-Linked-Size. Mismatching bytes still reach the
// client, which checks only their size.
func TestCommitPinnedFileIsVerifiedAgainstTheLinkedEtag(t *testing.T) {
	gin.SetMode(gin.TestMode)
	const (
		commit  = "abcdefabcdefabcdefabcdefabcdefabcdefabcd"
		content = `{"model_type":"gpt2"}`
	)
	lfs := sha256.Sum256([]byte(content))
	blob := sha1.Sum([]byte("blob " + strconv.Itoa(len(content)) + "\x00" + content))
	for _, test := range []struct {
		name       string
		linkedEtag string
		served     string
		cached     bool
	}{
		{name: "lfs sha256 matches", linkedEtag: hex.EncodeToString(lfs[:]), served: content, cached: true},
		{name: "git blob matches", linkedEtag: hex.EncodeToString(blob[:]), served: content, cached: true},
		{name: "lfs sha256 differs", linkedEtag: hex.EncodeToString(lfs[:]), served: strings.ToUpper(content), cached: false},
		{name: "malformed declaration is ignored", linkedEtag: "not-a-digest", served: content, cached: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			var requests atomic.Int64
			origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("Content-Length", strconv.Itoa(len(test.served)))
				w.Header().Set("X-Repo-Commit", commit)
				w.Header().Set("X-Linked-Etag", `"`+test.linkedEtag+`"`)
				w.Header().Set("X-Linked-Size", strconv.Itoa(len(content)))
				if r.Method != http.MethodHead {
					_, _ = io.WriteString(w, test.served)
				}
			}))
			t.Cleanup(origin.Close)
			handler, _, database := newCachingTestHandler(t, origin.URL)
			router := gin.New()
			handler.Register(router.Group("/huggingface"))
			path := "/huggingface/gpt2/resolve/" + commit + "/config.json"
			response := httptest.NewRecorder()
			router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
			if response.Code != http.StatusOK || response.Body.String() != test.served {
				t.Fatalf("response = %d %q", response.Code, response.Body.String())
			}
			key := "huggingface/gpt2/resolve/" + commit + "/config.json"
			if test.cached {
				waitForCacheEntry(t, database, key)
				return
			}
			time.Sleep(100 * time.Millisecond)
			var count int64
			if err := database.Model(&db.CacheEntry{}).Where("key = ?", key).Count(&count).Error; err != nil {
				t.Fatal(err)
			}
			if count != 0 {
				t.Fatal("bytes that failed the linked digest were cached")
			}
		})
	}
}
