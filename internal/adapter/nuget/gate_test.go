package nuget

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/config"
	"depsilo/internal/quarantine"
	"depsilo/internal/upstream"
)

const nupkgBytes = "PK\x03\x04nupkg"

// maliciousPackage stands in for the synced known-malicious dataset.
type maliciousPackage string

func (name maliciousPackage) Check(_ context.Context, _, pkg, _ string) (*quarantine.BlocklistMatch, bool, error) {
	if strings.EqualFold(pkg, string(name)) {
		return &quarantine.BlocklistMatch{SourceID: "MAL-2026-0001", Summary: "test malware"}, false, nil
	}
	return nil, false, nil
}

type gateFeed struct {
	router http.Handler
	mu     sync.Mutex
	paths  []string
}

func (f *gateFeed) get(target string) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	f.router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, target, nil))
	return response
}

func (f *gateFeed) fetched() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.paths...)
}

// newGateFeed serves feed below basePath of a private Upstream, through an
// adapter whose gate knows blocked as malware and, with a threshold, holds
// back young releases.
func newGateFeed(t *testing.T, basePath, threshold string, blocked maliciousPackage, feed http.HandlerFunc) *gateFeed {
	t.Helper()
	gin.SetMode(gin.TestMode)
	result := &gateFeed{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		result.mu.Lock()
		result.paths = append(result.paths, r.URL.RequestURI())
		result.mu.Unlock()
		http.StripPrefix(basePath, feed).ServeHTTP(w, r)
	}))
	t.Cleanup(server.Close)
	manager, database, _ := adaptertest.NewManager(t)
	pool, err := upstream.NewPool([]config.UpstreamConfig{{
		Name: "private", URL: server.URL + basePath, Priority: 1, ProbeMode: "passive",
	}})
	if err != nil {
		t.Fatal(err)
	}
	handler := New(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{MetadataTTL: time.Hour}, database)
	handler.SetProvenanceRequired(threshold != "")
	router := gin.New()
	handler.Register(router.Group("/nuget"))

	policyConfig := quarantine.Config{MinReleaseAgeEnabled: true}
	if threshold != "" {
		policyConfig.MinReleaseAge = map[string]string{"nuget": threshold}
	}
	policy, err := quarantine.NewPolicyWithProvenance(policyConfig, func(ecosystem string) bool { return ecosystem == "nuget" })
	if err != nil {
		t.Fatal(err)
	}
	checker, err := quarantine.NewChecker(policy, quarantine.NewStore(database))
	if err != nil {
		t.Fatal(err)
	}
	checker.SetBlocklist(blocked)
	result.router = adapter.NewRequestScope(nil, nil, quarantine.Wrap(checker), nil).Wrap(router)
	return result
}

// The package base address is the feed's own choice, so the gate must read a
// download below any of them.
func TestGateCoversEveryPackageBaseAddress(t *testing.T) {
	feed := newGateFeed(t, "", "", "evil", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, nupkgBytes)
	})
	for _, base := range []string{"v3-flatcontainer/", "v3/package/", "v3/flat/", "api/nuget/v3/team/flat2/", ""} {
		blocked := feed.get("/nuget/" + base + "evil/1.0.0/evil.1.0.0.nupkg")
		if blocked.Code != http.StatusUnavailableForLegalReasons || !strings.Contains(blocked.Body.String(), `"code":"MALICIOUS_BLOCKED"`) {
			t.Errorf("base %q: malicious package = %d %s", base, blocked.Code, blocked.Body)
		}
		clean := feed.get("/nuget/" + base + "good/1.0.0/good.1.0.0.nupkg")
		if clean.Code != http.StatusOK || clean.Body.String() != nupkgBytes {
			t.Errorf("base %q: clean package = %d %q", base, clean.Code, clean.Body)
		}
	}
}

// Some paths deliver a package without naming it in the protocol's form. The
// policy cannot be asked about those, so they are refused, whether the path or
// only the content shows that it is a package, and from the cache too.
func TestGateRefusesAPackageItCannotName(t *testing.T) {
	feed := newGateFeed(t, "", "", "evil", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, nupkgBytes)
	})
	for _, target := range []string{
		"/nuget/packages/evil.1.0.0.nupkg",               // nuget.org's legacy address
		"/nuget/api/v2/package/evil/1.0.0",               // V2 download
		"/nuget/api/v2/package/evil",                     // V2 latest version
		"/nuget/v3/package/evil/1.0.0/other.1.0.0.nupkg", // feeds that ignore the file name
		"/nuget/v3/package/evil/1.0.0/evil.1.0.0.snupkg",
		"/nuget/v3/package/evil/1.0.0%20/evil.1.0.0%20.nupkg",
		"/nuget/v3/package/evil%20/1.0.0/evil%20.1.0.0.nupkg",
		"/nuget/v3/package/evil/1.0.0/evil.1.0.0.nupkg%3Fx=1",
		"/nuget/v3/package/evil/1.0.0/evil.1.0.0.nupkg/",
		"/nuget/v3/package/evil/1.0.0/evil.1.0.0.nupkg;x",
		"/nuget/v3/package/evil;x/1.0.0/evil;x.1.0.0.nupkg",
		"/nuget/v3/package/evil./1.0.0/evil..1.0.0.nupkg",
		"/nuget/v3/package/ev%2569l/1.0.0/ev%2569l.1.0.0.nupkg",
		"/nuget/feed/evil/1.0.0",
	} {
		for _, attempt := range []string{"first", "repeated"} {
			response := feed.get(target)
			if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), `"code":"PACKAGE_UNIDENTIFIED"`) {
				t.Errorf("%s GET %s = %d %q", attempt, target, response.Code, response.Body)
			}
		}
	}
}

// An archive may have other bytes before its first entry, so the signature is
// not the only thing that gives a package away.
func TestGateRefusesABinaryItCannotName(t *testing.T) {
	feed := newGateFeed(t, "", "", "evil", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		_, _ = io.WriteString(w, "\x00"+nupkgBytes)
	})
	for target, want := range map[string]int{
		"/nuget/feed/evil/1.0.0":                         http.StatusForbidden,
		"/nuget/api/v2/package/evil/1.0.0":               http.StatusForbidden,
		"/nuget/v3-flatcontainer/good/1.0.0/icon":        http.StatusOK,
		"/nuget/v3-flatcontainer/good/index.json":        http.StatusOK, // a static feed on object storage
		"/nuget/v3-flatcontainer/good/1.0.0/good.nuspec": http.StatusOK,
	} {
		if response := feed.get(target); response.Code != want {
			t.Errorf("GET %s = %d, want %d", target, response.Code, want)
		}
	}
}

// The Upstream must be asked for exactly the path the gate read. A path that
// is escaped twice must not reach it unescaped once more.
func TestUpstreamReceivesThePathTheGateRead(t *testing.T) {
	feed := newGateFeed(t, "", "", "evil", func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "evil") {
			_, _ = io.WriteString(w, nupkgBytes)
			return
		}
		http.NotFound(w, r)
	})
	if response := feed.get("/nuget/v3/ev%2569l/index.json"); response.Code != http.StatusNotFound {
		t.Errorf("doubly escaped name = %d %q", response.Code, response.Body)
	}
	if clean := feed.get("/nuget/v3/package/good/1.0.0+build.1/index.json?a=b%20c"); clean.Code != http.StatusNotFound {
		t.Fatalf("status = %d", clean.Code)
	}
	paths := feed.fetched()
	if got := paths[len(paths)-1]; got != "/v3/package/good/1.0.0+build.1/index.json?a=b%20c" {
		t.Errorf("Upstream path = %s", got)
	}
}

// Documents that are not packages pass whatever their path.
func TestGatePassesOtherDocuments(t *testing.T) {
	feed := newGateFeed(t, "", "", "evil", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "PK")
	})
	for _, target := range []string{"/nuget/v3/search?q=x", "/nuget/v3-flatcontainer/good/1.0.0/good.nuspec"} {
		if response := feed.get(target); response.Code != http.StatusOK || response.Body.String() != "PK" {
			t.Errorf("GET %s = %d %q", target, response.Code, response.Body)
		}
	}
}

// A private feed below a base path, such as a Nexus repository, publishes its
// registrations there too. The gate must find a release's age in them,
// registration pages included, instead of refusing every package.
func TestReleaseAgeReadsAPrivateFeedBelowABasePath(t *testing.T) {
	const basePath = "/repository/nuget-group"
	now := time.Now().UTC()
	leaf := func(version string, age time.Duration) string {
		return `{"catalogEntry":{"version":"` + version + `","published":"` + now.Add(-age).Format(time.RFC3339) + `"}}`
	}
	feed := newGateFeed(t, basePath, "168h", "", func(w http.ResponseWriter, r *http.Request) {
		base := "http://" + r.Host + basePath
		switch r.URL.Path {
		case "/v3/index.json":
			_, _ = io.WriteString(w, `{"version":"3.0.0","resources":[`+
				`{"@id":"`+base+`/v3/content/","@type":"PackageBaseAddress/3.0.0"},`+
				`{"@id":"`+base+`/v3/registration/","@type":"RegistrationsBaseUrl/3.6.0"}]}`)
		case "/v3/registration/demo/index.json":
			_, _ = io.WriteString(w, `{"items":[{"@id":"`+base+`/v3/registration/demo/index.json#page/1","items":[`+leaf("1.0.0", 720*time.Hour)+`]},`+
				`{"@id":"`+base+`/v3/registration/demo/page/2.json"},{"@id":"page/3.json"}]}`)
		case "/v3/registration/demo/page/2.json":
			_, _ = io.WriteString(w, `{"items":[`+leaf("2.0.0", 720*time.Hour)+`]}`)
		case "/v3/registration/demo/page/3.json":
			_, _ = io.WriteString(w, `{"items":[`+leaf("3.0.0", time.Hour)+`]}`)
		default:
			if strings.HasSuffix(r.URL.Path, ".nupkg") {
				_, _ = io.WriteString(w, nupkgBytes)
				return
			}
			http.NotFound(w, r)
		}
	})
	for version, want := range map[string]int{
		"1.0.0": http.StatusOK,
		"2.0.0": http.StatusOK,
		"3.0.0": http.StatusUnavailableForLegalReasons,
		"4.0.0": http.StatusUnavailableForLegalReasons, // no evidence
	} {
		if response := feed.get("/nuget/v3/content/demo/" + version + "/demo." + version + ".nupkg"); response.Code != want {
			t.Errorf("demo %s = %d %s, want %d", version, response.Code, response.Body, want)
		}
	}
}

// The age gate's own documents are not addressable, so no request can fill
// them with another answer of the Upstream.
func TestClientsCannotFillTheAgeGatesDocuments(t *testing.T) {
	feed := newGateFeed(t, "", "168h", "", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{}`)
	})
	if response := feed.get("/nuget/" + registrationKeyPrefix + "index/demo.json"); response.Code != http.StatusNotFound || len(feed.fetched()) != 0 {
		t.Errorf("status = %d, Upstream requests = %v", response.Code, feed.fetched())
	}
}

// A client that leaves during the lookup proves nothing about the package, so
// the next client must not be refused for it.
func TestReleaseAgeForgetsALookupTheClientAbandoned(t *testing.T) {
	leave := make(chan context.CancelFunc, 1)
	feed := newGateFeed(t, "", "168h", "", func(w http.ResponseWriter, r *http.Request) {
		select {
		case cancel := <-leave:
			cancel()
		default:
		}
		switch base := "http://" + r.Host; r.URL.Path {
		case "/v3/index.json":
			_, _ = io.WriteString(w, `{"resources":[{"@id":"`+base+`/v3/registration/","@type":"RegistrationsBaseUrl"}]}`)
		case "/v3/registration/demo/index.json":
			_, _ = io.WriteString(w, `{"items":[{"items":[{"catalogEntry":{"version":"1.0.0","published":"2020-01-01T00:00:00Z"}}]}]}`)
		default:
			_, _ = io.WriteString(w, nupkgBytes)
		}
	})
	const target = "/nuget/v3/package/demo/1.0.0/demo.1.0.0.nupkg"
	ctx, cancel := context.WithCancel(context.Background())
	leave <- cancel
	feed.router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, target, nil).WithContext(ctx))
	if response := feed.get(target); response.Code != http.StatusOK {
		t.Errorf("next client = %d %s", response.Code, response.Body)
	}
}
