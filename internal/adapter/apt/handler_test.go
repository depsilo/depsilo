package apt

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/upstream"
)

// recordingOrigin answers every path with its name and records the paths.
type recordingOrigin struct {
	*httptest.Server
	mu    sync.Mutex
	paths []string
}

func newRecordingOrigin(t *testing.T, name string) *recordingOrigin {
	t.Helper()
	origin := &recordingOrigin{}
	origin.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin.mu.Lock()
		origin.paths = append(origin.paths, r.URL.Path)
		origin.mu.Unlock()
		_, _ = w.Write([]byte(name))
	}))
	t.Cleanup(origin.Close)
	return origin
}

func (origin *recordingOrigin) requested() []string {
	origin.mu.Lock()
	defer origin.mu.Unlock()
	return append([]string(nil), origin.paths...)
}

func aptRouter(t *testing.T, records ...db.UpstreamRecord) (*gin.Engine, *upstream.Pool) {
	t.Helper()
	router, pool, _ := aptRouterWithDatabase(t, records...)
	return router, pool
}

func aptRouterWithDatabase(t *testing.T, records ...db.UpstreamRecord) (*gin.Engine, *upstream.Pool, *gorm.DB) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	for index := range records {
		records[index].ID = uint(index + 1)
		records[index].AdapterType = "apt"
		records[index].Priority = 10
		records[index].ProbeMode = "passive"
		records[index].Healthy = true
		records[index].SuccessRate = 1
	}
	pool, err := upstream.NewPoolFromRecords(records)
	if err != nil {
		t.Fatal(err)
	}
	manager, database, _ := adaptertest.NewManager(t, 72*time.Hour)
	handler := New(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{TTLIndex: time.Minute, TTLBlob: time.Hour}, database)
	router := gin.New()
	handler.Register(router.Group("/apt"))
	return router, pool, database
}

func get(router *gin.Engine, path string) *httptest.ResponseRecorder {
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
	return recorder
}

func TestRepositoryScopesKeepRequestsOnTheMembersThatServeThem(t *testing.T) {
	debian := newRecordingOrigin(t, "debian")
	ubuntu := newRecordingOrigin(t, "ubuntu")
	router, _ := aptRouter(t,
		db.UpstreamRecord{Name: "debian", URL: debian.URL, Repos: `["debian","debian-security"]`},
		db.UpstreamRecord{Name: "ubuntu", URL: ubuntu.URL, Repos: `["ubuntu"]`},
	)
	for _, test := range []struct{ path, want string }{
		{"/apt/ubuntu/dists/noble/InRelease", "ubuntu"},
		{"/apt/debian/dists/trixie/InRelease", "debian"},
		{"/apt/debian-security/dists/trixie-security/InRelease", "debian"},
	} {
		response := get(router, test.path)
		if response.Code != http.StatusOK || response.Body.String() != test.want {
			t.Fatalf("GET %s = %d %q, want %q", test.path, response.Code, response.Body.String(), test.want)
		}
	}
	for _, path := range debian.requested() {
		if strings.HasPrefix(path, "/ubuntu/") {
			t.Fatalf("the debian-scoped member was asked for %s", path)
		}
	}
	if got := ubuntu.requested(); len(got) != 1 || got[0] != "/ubuntu/dists/noble/InRelease" {
		t.Fatalf("the ubuntu member was asked for %v", got)
	}
}

func TestAnUnscopedMemberFailsOverToAScopedOne(t *testing.T) {
	debian := newRecordingOrigin(t, "debian")
	down := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	downURL := down.URL
	down.Close() // connections are refused: a transport error
	router, _ := aptRouter(t,
		db.UpstreamRecord{Name: "mirror", URL: downURL},
		db.UpstreamRecord{Name: "debian", URL: debian.URL, Repos: `["debian"]`},
	)
	response := get(router, "/apt/debian/pool/main/c/curl/curl_8.1.0-1_amd64.deb")
	if response.Code != http.StatusOK || response.Body.String() != "debian" {
		t.Fatalf("GET = %d %q, want the scoped member's answer", response.Code, response.Body.String())
	}
}

func TestARepositoryNoMemberServesIsNotServed(t *testing.T) {
	debian := newRecordingOrigin(t, "debian")
	router, _ := aptRouter(t, db.UpstreamRecord{Name: "debian", URL: debian.URL, Repos: `["debian"]`})
	response := get(router, "/apt/kali/dists/kali-rolling/InRelease")
	if response.Code != http.StatusNotFound {
		t.Fatalf("GET unknown repository = %d %s, want 404", response.Code, response.Body.String())
	}
	var body struct{ Code string }
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || body.Code != "APT_REPOSITORY_NOT_SERVED" {
		t.Fatalf("body = %s, want code APT_REPOSITORY_NOT_SERVED", response.Body.String())
	}
	if got := debian.requested(); len(got) != 0 {
		t.Fatalf("an out-of-scope member was asked for %v", got)
	}
}

func TestRepositoryScopesKeepCacheKeys(t *testing.T) {
	debian := newRecordingOrigin(t, "debian")
	router, _, database := aptRouterWithDatabase(t, db.UpstreamRecord{Name: "debian", URL: debian.URL, Repos: `["debian"]`})
	if response := get(router, "/apt/debian/dists/trixie/InRelease"); response.Code != http.StatusOK {
		t.Fatalf("GET = %d", response.Code)
	}
	var keys []string
	for deadline := time.Now().Add(2 * time.Second); len(keys) == 0 && time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if err := database.Model(&db.CacheEntry{}).Pluck("key", &keys).Error; err != nil {
			t.Fatal(err)
		}
	}
	if want := CacheKey("debian", "/debian/dists/trixie/InRelease"); len(keys) != 1 || keys[0] != want {
		t.Fatalf("cache keys = %v, want [%s]", keys, want)
	}
}
