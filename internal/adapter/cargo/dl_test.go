package cargo

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/upstream"
)

func TestDownloadURLFollowsCargoTemplateRules(t *testing.T) {
	handler := &Handler{}
	member := &upstream.Upstream{Name: "m", URL: "https://index.example"}
	for _, test := range []struct{ template, crate, want string }{
		{"https://static.example/crates", "serde", "https://static.example/crates/serde/1.0.0/download"},
		{"https://static.example/crates/", "serde", "https://static.example/crates/serde/1.0.0/download"},
		{"https://cdn.example/{crate}/{crate}-{version}.crate", "serde", "https://cdn.example/serde/serde-1.0.0.crate"},
		{"https://cdn.example/{prefix}/{crate}/{version}", "a", "https://cdn.example/1/a/1.0.0"},
		{"https://cdn.example/{prefix}/{crate}/{version}", "ab", "https://cdn.example/2/ab/1.0.0"},
		{"https://cdn.example/{prefix}/{crate}/{version}", "Abc", "https://cdn.example/3/A/Abc/1.0.0"},
		{"https://cdn.example/{lowerprefix}/{crate}/{version}", "Abc", "https://cdn.example/3/a/Abc/1.0.0"},
		{"https://cdn.example/{prefix}/{crate}/{version}", "SerDe", "https://cdn.example/Se/rD/SerDe/1.0.0"},
		{"https://cdn.example/{lowerprefix}/{crate}/{version}", "SerDe", "https://cdn.example/se/rd/SerDe/1.0.0"},
	} {
		got, err := handler.downloadURL(context.Background(), member, test.template, test.crate, "1.0.0")
		if err != nil || got != test.want {
			t.Errorf("downloadURL(%q, %q) = %q, %v; want %q", test.template, test.crate, got, err, test.want)
		}
	}
}

// cargoMember is a registry whose config.json declares dl, and which records
// every request.
type cargoMember struct {
	*httptest.Server
	mu       sync.Mutex
	requests []string
}

func newCargoMember(t *testing.T, serve func(member *cargoMember, w http.ResponseWriter, r *http.Request)) *cargoMember {
	t.Helper()
	member := &cargoMember{}
	member.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		member.mu.Lock()
		member.requests = append(member.requests, r.URL.Path)
		member.mu.Unlock()
		serve(member, w, r)
	}))
	t.Cleanup(member.Close)
	return member
}

func (member *cargoMember) asked() []string {
	member.mu.Lock()
	defer member.mu.Unlock()
	return append([]string(nil), member.requests...)
}

func cargoGroupRouter(t *testing.T, urls ...string) http.Handler {
	t.Helper()
	gin.SetMode(gin.TestMode)
	records := make([]db.UpstreamRecord, 0, len(urls))
	for index, rawURL := range urls {
		records = append(records, db.UpstreamRecord{
			ID: uint(index + 1), AdapterType: "cargo", Name: "member-" + string(rune('a'+index)), URL: rawURL,
			Priority: 10, ProbeMode: "passive", Healthy: true, SuccessRate: 1,
		})
	}
	pool, err := upstream.NewPoolFromRecords(records)
	if err != nil {
		t.Fatal(err)
	}
	manager, database, _ := adaptertest.NewManager(t, 72*time.Hour)
	handler := New(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{TTLIndex: time.Hour, TTLBlob: time.Hour}, database)
	router := gin.New()
	handler.Register(router.Group("/crates"))
	return router
}

func download(router http.Handler, crate, version string) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/crates/api/v1/crates/"+crate+"/"+version+"/download", nil))
	return response
}

func TestEachMemberDownloadsFromItsOwnDL(t *testing.T) {
	// The leading member's dl lives on another path prefix and answers 404
	// for this crate; the second member's dl redirects as rsproxy does.
	var cdn *httptest.Server
	cdn = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/objects/serde/1.0.0/download" {
			_, _ = io.WriteString(w, "crate from the second member")
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(cdn.Close)
	first := newCargoMember(t, func(member *cargoMember, w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/config.json":
			_, _ = io.WriteString(w, `{"dl":"`+member.URL+`/files/crates"}`)
		default:
			http.NotFound(w, r)
		}
	})
	second := newCargoMember(t, func(member *cargoMember, w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/config.json":
			_, _ = io.WriteString(w, `{"dl":"`+member.URL+`/api/v1/crates"}`)
		case strings.HasPrefix(r.URL.Path, "/api/v1/crates/"):
			http.Redirect(w, r, cdn.URL+"/objects"+strings.TrimPrefix(r.URL.Path, "/api/v1/crates"), http.StatusTemporaryRedirect)
		default:
			http.NotFound(w, r)
		}
	})
	router := cargoGroupRouter(t, first.URL, second.URL)
	response := download(router, "serde", "1.0.0")
	if response.Code != http.StatusOK || response.Body.String() != "crate from the second member" {
		t.Fatalf("download = %d %q", response.Code, response.Body.String())
	}
	if got := first.asked(); len(got) != 2 || got[0] != "/config.json" || got[1] != "/files/crates/serde/1.0.0/download" {
		t.Fatalf("first member was asked %v, want its config.json and its own dl", got)
	}
	if got := second.asked(); len(got) != 2 || got[1] != "/api/v1/crates/serde/1.0.0/download" {
		t.Fatalf("second member was asked %v", got)
	}
	// config.json is read once per member while it is fresh.
	_ = download(router, "rand", "0.8.5")
	for _, path := range first.asked()[2:] {
		if path == "/config.json" {
			t.Fatal("the first member's config.json was read again within the metadata TTL")
		}
	}
}

func TestAMemberWithoutDLDownloadsFromItsIndexURL(t *testing.T) {
	member := newCargoMember(t, func(_ *cargoMember, w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/config.json":
			_, _ = io.WriteString(w, `{"api":"https://crates.example"}`)
		case "/api/v1/crates/serde/1.0.0/download":
			_, _ = io.WriteString(w, "crate")
		default:
			http.NotFound(w, r)
		}
	})
	response := download(cargoGroupRouter(t, member.URL), "serde", "1.0.0")
	if response.Code != http.StatusOK || response.Body.String() != "crate" {
		t.Fatalf("download = %d %q", response.Code, response.Body.String())
	}
}

func TestAChecksumTemplateUsesTheMembersOwnIndex(t *testing.T) {
	const checksum = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	member := newCargoMember(t, func(member *cargoMember, w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/config.json":
			_, _ = io.WriteString(w, `{"dl":"`+member.URL+`/blobs/{sha256-checksum}"}`)
		case "/se/rd/serde":
			_, _ = io.WriteString(w, `{"name":"serde","vers":"1.0.0","cksum":"`+strings.ToUpper(checksum)+`"}`+"\n")
		case "/blobs/" + checksum:
			_, _ = io.WriteString(w, "crate by checksum")
		default:
			http.NotFound(w, r)
		}
	})
	response := download(cargoGroupRouter(t, member.URL), "serde", "1.0.0")
	if response.Code != http.StatusOK || response.Body.String() != "crate by checksum" {
		t.Fatalf("download = %d %q", response.Code, response.Body.String())
	}
}

func TestAnHTTPSRegistryCannotDowngradeDownloadsToHTTP(t *testing.T) {
	handler := &Handler{cfg: config.CacheConfig{TTLIndex: time.Hour}}
	member := &upstream.Upstream{ID: 1, Name: "m", URL: "https://index.example"}
	handler.dl.entries = map[string]dlEntry{"1\x00https://index.example": {template: "http://static.example/crates", expiresAt: time.Now().Add(time.Hour)}}
	if _, err := handler.fetchCrate(context.Background(), member, "serde", "1.0.0"); !errors.Is(err, errUnsafeDL) {
		t.Fatalf("fetchCrate with an http dl = %v, want errUnsafeDL", err)
	}
}
