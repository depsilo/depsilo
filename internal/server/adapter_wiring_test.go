package server

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"depsilo/internal/ecosystem"
)

// adapterWiringFixture is one ecosystem's Upstream and the artifact request
// that reaches its policy gate.
type adapterWiringFixture struct {
	// files maps an Upstream path to its body. {origin} stands for the
	// Upstream's own URL and {published} for a publish time one hour ago.
	files map[string]string
	// page is the local index a client reads the artifact link from; the link
	// is the first match of link in it. Without a page, link is the path.
	page, link string
}

var adapterWiringFixtures = map[string]adapterWiringFixture{
	"pypi": {
		files: map[string]string{
			"/simple/demo/": `{"meta":{"api-version":"1.4"},"name":"demo","files":[{"filename":"demo-1.0-py3-none-any.whl",` +
				`"url":"{origin}/packages/demo-1.0-py3-none-any.whl","hashes":{"sha256":"abc123"},"upload-time":"{published}"}]}`,
		},
		page: "/pypi/simple/demo/",
		link: `/pypi/[^"#]+/demo-1\.0-py3-none-any\.whl`,
	},
	"npm": {
		files: map[string]string{
			"/demo": `{"name":"demo","time":{"1.0.0":"{published}"},` +
				`"versions":{"1.0.0":{"dist":{"tarball":"{origin}/demo/-/demo-1.0.0.tgz"}}}}`,
		},
		page: "/npm/demo",
		link: `/npm/[^"]+\.tgz`,
	},
	"composer": {
		files: map[string]string{
			"/p2/acme/demo.json": `{"packages":{"acme/demo":[{"version":"1.0.0","version_normalized":"1.0.0.0","time":"{published}",` +
				`"dist":{"url":"{origin}/files/demo-1.0.0.zip","type":"zip","reference":"ref"}}]}}`,
		},
		link: "/composer/dist/acme/demo/1.0.0.0/ref.zip",
	},
	"nuget": {
		files: map[string]string{
			"/v3/index.json": `{"resources":[{"@id":"{origin}/v3/registration5-gz-semver2/","@type":"RegistrationsBaseUrl/3.6.0"},` +
				`{"@id":"{origin}/v3-flatcontainer/","@type":"PackageBaseAddress/3.0.0"}]}`,
			"/v3/registration5-gz-semver2/demo/index.json": `{"items":[{"lower":"1.0.0","upper":"1.0.0",` +
				`"items":[{"catalogEntry":{"version":"1.0.0","published":"{published}","listed":true}}]}]}`,
		},
		link: "/nuget/v3-flatcontainer/demo/1.0.0/demo.1.0.0.nupkg",
	},
	"cargo": {
		files: map[string]string{"/de/mo/demo": `{"name":"demo","vers":"1.0.0","cksum":"aaa","pubtime":"{published}"}`},
		link:  "/crates/api/v1/crates/demo/1.0.0/download",
	},
	"rubygems": {
		files: map[string]string{"/info/demo": "1.0.0 |checksum:aaa,created_at:{published}"},
		link:  "/rubygems/gems/demo-1.0.0.gem",
	},
	// The approximate sources date an artifact by its Last-Modified.
	"conda": {
		files: map[string]string{"/pkgs/main/linux-64/demo-1.0.0-0.conda": "conda"},
		link:  "/conda/pkgs/main/linux-64/demo-1.0.0-0.conda",
	},
	"cran": {
		files: map[string]string{"/src/contrib/demo_1.0.0.tar.gz": "cran"},
		link:  "/cran/src/contrib/demo_1.0.0.tar.gz",
	},
	"maven": {
		files: map[string]string{"/com/acme/demo/1.0.0/demo-1.0.0.jar": "maven"},
		link:  "/maven/com/acme/demo/1.0.0/demo-1.0.0.jar",
	},
	"alpine": {
		files: map[string]string{"/v3.20/main/x86_64/demo-1.0.0-r0.apk": "alpine"},
		link:  "/alpine/v3.20/main/x86_64/demo-1.0.0-r0.apk",
	},
	"helm": {
		files: map[string]string{
			"/index.yaml": "apiVersion: v1\nentries:\n  demo:\n  - apiVersion: v2\n    digest: sha256:aaa\n    name: demo\n" +
				"    urls:\n    - demo-1.0.0.tgz\n    version: 1.0.0\n",
			"/demo-1.0.0.tgz": "helm",
		},
		link: "/helm/demo-1.0.0.tgz",
	},
}

// startAdapterWiringServer starts a server whose Upstream for each named
// ecosystem serves its fixture, with policy appended to the configuration.
// The returned function lists the paths an ecosystem's Upstream was asked for.
func startAdapterWiringServer(t *testing.T, policy string, ecosystems ...string) (http.Handler, func(ecosystem string) []string) {
	t.Helper()
	published := time.Now().UTC().Add(-time.Hour)
	var mu sync.Mutex
	asked := make(map[string][]string)
	origins := make(map[string]http.Handler, len(ecosystems))
	for _, name := range ecosystems {
		fixture, ok := adapterWiringFixtures[name]
		if !ok {
			t.Fatalf("%s has no adapter wiring fixture", name)
		}
		origins[name] = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			mu.Lock()
			asked[name] = append(asked[name], r.URL.Path)
			mu.Unlock()
			body, ok := fixture.files[r.URL.Path]
			if !ok {
				http.NotFound(w, r)
				return
			}
			if strings.HasPrefix(body, "{") {
				w.Header().Set("Content-Type", "application/json")
			}
			w.Header().Set("Last-Modified", published.Format(http.TimeFormat))
			_, _ = io.WriteString(w, strings.NewReplacer(
				"{origin}", "http://"+r.Host,
				"{published}", published.Format(time.RFC3339),
			).Replace(body))
		})
	}
	handler, _ := startPackageServer(t, policy, origins)
	return handler, func(name string) []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), asked[name]...)
	}
}

// startPackageServer starts a server with one Upstream for each ecosystem in
// origins and with policy appended to the configuration. It also returns the
// path of the server's database.
func startPackageServer(t *testing.T, policy string, origins map[string]http.Handler) (http.Handler, string) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	var upstreams strings.Builder
	for name, handler := range origins {
		origin := httptest.NewServer(handler)
		t.Cleanup(origin.Close)
		fmt.Fprintf(&upstreams, "\n[[%s.upstreams]]\nname = \"fixture\"\nurl = %q\npriority = 1\nprobe_mode = \"passive\"\nprobe_interval = \"30m\"\n", name, origin.URL)
	}

	directory := t.TempDir()
	databasePath := filepath.Join(directory, "server.db")
	configPath := filepath.Join(directory, "config.toml")
	document := fmt.Sprintf(`
[server]
host = "127.0.0.1"
port = 0
log_level = "error"

[database]
driver = "sqlite"
dsn = %q

[storage]
type = "local"
path = %q

[access_log]
rollup_enabled = false
backfill_on_start = false
retention_days = 0
rollup_retention_days = 0

[upstream_updates]
enabled = false

[security]
enabled = false

[auth]
jwt_secret = "integration-test-secret-with-sufficient-length"
token_ttl = "1h"

[extra_index_presets]
enabled = false
%s%s`, databasePath, filepath.Join(directory, "cache"), upstreams.String(), policy)
	if err := os.WriteFile(configPath, []byte(document), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", configPath)
	t.Setenv("DEPSILO_ADMIN_PASSWORD", "integration-Test-password-123")

	ctx, cancel := context.WithCancel(context.Background())
	server, err := StartServer(ctx, zap.NewAtomicLevel())
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cancel()
		shutdownContext, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer shutdownCancel()
		if err := Shutdown(shutdownContext, server); err != nil {
			t.Errorf("shutdown server: %v", err)
		}
	})
	return server.Handler, databasePath
}

func getAdapterWiringPath(handler http.Handler, path string) *httptest.ResponseRecorder {
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "http://depsilo.internal"+path, nil))
	return recorder
}

// A configured release age must reach the adapter of every ecosystem whose
// catalog entry records evidence for it. The refusal of a young artifact
// names the source of its publish time. An adapter that was not told to
// collect evidence gives another answer: a refusal for having no source-bound
// publish time or, where the check itself depends on that setting, as in Helm
// and RubyGems, the Upstream's own answer.
func TestReleaseAgeThresholdReachesEveryEvidenceBearingAdapter(t *testing.T) {
	var names []string
	var approximate, thresholds strings.Builder
	for _, definition := range ecosystem.StandardUpstreamDefinitions() {
		if definition.ReleaseAge == ecosystem.ReleaseAgeNone {
			continue
		}
		names = append(names, definition.Name)
		fmt.Fprintf(&thresholds, "%s = \"168h\"\n", definition.Name)
		if definition.ReleaseAge == ecosystem.ReleaseAgeApproximate {
			fmt.Fprintf(&approximate, "%q, ", definition.Name)
		}
	}
	handler, _ := startAdapterWiringServer(t, fmt.Sprintf(`
[supply_chain]
min_release_age_enabled = true
fail_closed = true
approximate_sources = [%s]

[supply_chain.min_release_age]
%s
[supply_chain.blocklist]
enabled = false
`, approximate.String(), thresholds.String()), names...)

	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			fixture := adapterWiringFixtures[name]
			artifact := fixture.link
			if fixture.page != "" {
				page := getAdapterWiringPath(handler, fixture.page)
				artifact = regexp.MustCompile(fixture.link).FindString(page.Body.String())
				if page.Code != http.StatusOK || artifact == "" {
					t.Fatalf("GET %s = %d without an artifact link: %s", fixture.page, page.Code, page.Body.String())
				}
			}
			response := getAdapterWiringPath(handler, artifact)
			if response.Code != http.StatusUnavailableForLegalReasons ||
				!strings.Contains(response.Body.String(), "younger than the configured") ||
				!strings.Contains(response.Body.String(), "(source ") {
				t.Fatalf("GET %s = %d %s, want a refusal that names the publish time's source", artifact, response.Code, response.Body.String())
			}
		})
	}
}

// The known-malicious blocklist needs an artifact's proven identity, so while
// it is on, PyPI legacy archives and gems are resolved through their index;
// while it is off, they are served without that lookup.
func TestBlocklistMakesAdaptersResolveArtifactIdentity(t *testing.T) {
	mirror := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(mirror.Close)
	lookups := []struct{ ecosystem, artifact, index string }{
		{"pypi", "/pypi/files/packages/ab/cd/demo-1.0.zip", "/simple/demo/"},
		{"rubygems", "/rubygems/gems/demo-1.0.0.gem", "/info/demo"},
	}
	for _, enabled := range []bool{true, false} {
		t.Run(fmt.Sprintf("enabled=%t", enabled), func(t *testing.T) {
			handler, asked := startAdapterWiringServer(t, fmt.Sprintf(`
[supply_chain.blocklist]
enabled = %t
mirror_url = %q
`, enabled, mirror.URL), "pypi", "rubygems")
			for _, lookup := range lookups {
				getAdapterWiringPath(handler, lookup.artifact)
				paths := asked(lookup.ecosystem)
				if resolved := containsString(paths, lookup.index); resolved != enabled {
					t.Errorf("%s asked its Upstream for %v; index lookup = %v, want %v", lookup.ecosystem, paths, resolved, enabled)
				}
			}
		})
	}
}
