package rubygems

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/config"
	"depsilo/internal/quarantine"
	"depsilo/internal/upstream"
)

// staticBlocklist stands in for the synced known-malicious dataset.
type staticBlocklist struct {
	ecosystem string
	pkg       string
	version   string
	sourceID  string
}

func (b staticBlocklist) Check(
	_ context.Context,
	ecosystem, pkg, version string,
) (*quarantine.BlocklistMatch, bool, error) {
	if ecosystem == b.ecosystem && pkg == b.pkg && version == b.version {
		return &quarantine.BlocklistMatch{SourceID: b.sourceID, Summary: "test malware"}, false, nil
	}
	return nil, false, nil
}

// newRubyGemsDatasetHandler builds the adapter with a zero release-age
// threshold and the known-malicious dataset covering RubyGems.
func newRubyGemsDatasetHandler(t *testing.T, upstreamURL string, blocklist quarantine.Blocklist) http.Handler {
	t.Helper()
	scoped, _ := newRubyGemsDatasetRoute(t, upstreamURL, blocklist)
	return scoped
}

func newRubyGemsDatasetRoute(t *testing.T, upstreamURL string, blocklist quarantine.Blocklist) (http.Handler, *Handler) {
	t.Helper()
	manager, database, _ := adaptertest.NewManager(t)
	pool, err := upstream.NewPool([]config.UpstreamConfig{{
		Name: "mock", URL: upstreamURL, Priority: 1, ProbeMode: "passive",
	}})
	if err != nil {
		t.Fatal(err)
	}
	handler := New(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{MetadataTTL: time.Hour}, database)
	handler.SetBlocklistCovered(true)
	router := gin.New()
	handler.Register(router.Group("/rubygems"))

	policy, err := quarantine.NewPolicyWithProvenance(quarantine.Config{
		MinReleaseAgeEnabled: true,
	}, nil)
	if err != nil {
		t.Fatalf("NewPolicyWithProvenance: %v", err)
	}
	store := quarantine.NewStore(database)
	checker, err := quarantine.NewChecker(policy, quarantine.NewLookup(store, nil), store)
	if err != nil {
		t.Fatalf("NewChecker: %v", err)
	}
	checker.SetBlocklist(blocklist)
	return adapter.NewRequestScope(nil, nil, quarantine.Wrap(checker), nil).Wrap(router), handler
}

func requestRubyGemsArtifact(t *testing.T, handler http.Handler, name string) *httptest.ResponseRecorder {
	t.Helper()
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/rubygems/gems/"+name+".gem", nil))
	return response
}

func TestRubyGemsDatasetBlocksMaliciousGemWithoutAgeGate(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstreamServer, _ := rubyGemsTestFixture(t, time.Now().UTC())
	scoped := newRubyGemsDatasetHandler(t, upstreamServer.URL, staticBlocklist{
		ecosystem: "rubygems",
		pkg:       "acme-demo",
		version:   "2.0.0",
		sourceID:  "MAL-2026-0001",
	})

	blocked := requestRubyGemsArtifact(t, scoped, "acme-demo-2.0.0")
	if blocked.Code != http.StatusUnavailableForLegalReasons ||
		!strings.Contains(blocked.Body.String(), `"code":"MALICIOUS_BLOCKED"`) {
		t.Fatalf("malicious gem status=%d body=%s", blocked.Code, blocked.Body.String())
	}

	clean := requestRubyGemsArtifact(t, scoped, "acme-demo-1.0.0")
	if clean.Code != http.StatusOK || clean.Body.String() != "gem-bytes" {
		t.Fatalf("clean gem status=%d body=%q", clean.Code, clean.Body.String())
	}
}

// unreachableIndexFixture serves gem files while its compact index is down,
// so no gem identity can be proven.
func unreachableIndexFixture(t *testing.T) *httptest.Server {
	t.Helper()
	upstreamServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/gems/") {
			_, _ = io.WriteString(w, "gem-bytes")
			return
		}
		http.Error(w, "index unavailable", http.StatusServiceUnavailable)
	}))
	t.Cleanup(upstreamServer.Close)
	return upstreamServer
}

// A gem the compact index cannot prove is served under the dataset alone
// unless a reading of its filename is known-malicious; the base version of a
// platform gem is the reading's version. A release-age gate keeps refusing it.
func TestRubyGemsUnprovablePlatformGem(t *testing.T) {
	gin.SetMode(gin.TestMode)
	const name = "ghost-gem-1.0.0-x86_64-linux"

	empty := newRubyGemsDatasetHandler(t, unreachableIndexFixture(t).URL, staticBlocklist{})
	if response := requestRubyGemsArtifact(t, empty, name); response.Code != http.StatusOK || response.Body.String() != "gem-bytes" {
		t.Fatalf("empty dataset status=%d body=%s", response.Code, response.Body.String())
	}

	malicious := newRubyGemsDatasetHandler(t, unreachableIndexFixture(t).URL, staticBlocklist{
		ecosystem: "rubygems",
		pkg:       "ghost-gem",
		version:   "1.0.0",
		sourceID:  "MAL-2026-0003",
	})
	blocked := requestRubyGemsArtifact(t, malicious, name)
	if blocked.Code != http.StatusUnavailableForLegalReasons ||
		!strings.Contains(blocked.Body.String(), `"code":"MALICIOUS_BLOCKED"`) ||
		!strings.Contains(blocked.Body.String(), `"package":"ghost-gem"`) ||
		!strings.Contains(blocked.Body.String(), "MAL-2026-0003") {
		t.Fatalf("malicious reading status=%d body=%s", blocked.Code, blocked.Body.String())
	}

	ageGated, handler := newRubyGemsDatasetRoute(t, unreachableIndexFixture(t).URL, staticBlocklist{})
	handler.SetProvenanceRequired(true)
	refused := requestRubyGemsArtifact(t, ageGated, name)
	if refused.Code != http.StatusUnavailableForLegalReasons ||
		!strings.Contains(refused.Body.String(), `"code":"QUARANTINED"`) ||
		!strings.Contains(refused.Body.String(), "minimum-release-age gate") {
		t.Fatalf("release-age status=%d body=%s", refused.Code, refused.Body.String())
	}
}

func TestGemIdentityCandidates(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		fullName string
		want     []adapter.PackageIdentity
	}{
		{"rack-3.1.8", []adapter.PackageIdentity{{Package: "rack", Version: "3.1.8"}}},
		{"rails-html-sanitizer-1.6.0", []adapter.PackageIdentity{{Package: "rails-html-sanitizer", Version: "1.6.0"}}},
		{"nokogiri-1.16.0-x86_64-linux", []adapter.PackageIdentity{{Package: "nokogiri", Version: "1.16.0"}}},
		{"rails-8.0.0.rc1", []adapter.PackageIdentity{{Package: "rails", Version: "8.0.0.rc1"}}},
		// A numeric name segment is a reading too; the index decides which
		// one is the gem.
		{"foo-2-bar-1.0.0", []adapter.PackageIdentity{{Package: "foo", Version: "2"}, {Package: "foo-2-bar", Version: "1.0.0"}}},
		{"noversion", nil},
	} {
		if got := gemIdentityCandidates(tc.fullName); !slices.Equal(got, tc.want) {
			t.Errorf("gemIdentityCandidates(%q) = %+v, want %+v", tc.fullName, got, tc.want)
		}
	}
}

func TestRubyGemsPlatformArtifactUsesBaseVersionForDatasetMatch(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstreamServer, _ := rubyGemsTestFixture(t, time.Now().UTC())
	// The dataset knows the platform-less release only.
	scoped := newRubyGemsDatasetHandler(t, upstreamServer.URL, staticBlocklist{
		ecosystem: "rubygems",
		pkg:       "acme-demo",
		version:   "1.0.0",
		sourceID:  "MAL-2026-0002",
	})

	blocked := requestRubyGemsArtifact(t, scoped, "acme-demo-1.0.0-x86_64-linux")
	if blocked.Code != http.StatusUnavailableForLegalReasons ||
		!strings.Contains(blocked.Body.String(), `"code":"MALICIOUS_BLOCKED"`) {
		t.Fatalf("platform gem status=%d body=%s", blocked.Code, blocked.Body.String())
	}
}

func TestBaseVersionTokenRequiresListedPrefix(t *testing.T) {
	t.Parallel()
	info := []byte("1.0.0 dep|checksum:aaa,created_at:2026-01-01T00:00:00Z\n" +
		"1.0.0-x86_64-linux dep|checksum:bbb,created_at:2026-01-01T00:00:00Z\n" +
		"2.0.0-java|checksum:ccc\n")
	if got := baseVersionToken(info, "1.0.0-x86_64-linux"); got != "1.0.0" {
		t.Fatalf("base version = %q, want 1.0.0", got)
	}
	if got := baseVersionToken(info, "2.0.0-java"); got != "2.0.0-java" {
		t.Fatalf("unlisted base version = %q, want the full token", got)
	}
	if got := baseVersionToken(info, "1.0.0"); got != "1.0.0" {
		t.Fatalf("plain version = %q, want unchanged", got)
	}
}
