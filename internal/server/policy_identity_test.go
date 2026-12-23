package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"depsilo/internal/db"
)

const packagePayload = "PACKAGE BYTES"

// lenientOrigin serves the files of a repository and forgives an address as
// some servers do: a query, a ";" parameter and a trailing slash are ignored.
// It is what a request that passed policy under another name would reach.
func lenientOrigin(files map[string]string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.EscapedPath()
		if at := strings.IndexByte(path, ';'); at >= 0 {
			path = path[:at]
		}
		request, err := http.NewRequest(http.MethodGet, "http://origin"+path, nil)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		body, ok := files[strings.TrimRight(request.URL.Path, "/")]
		if !ok {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, body)
	})
}

// policyRepository is one ecosystem's repository in the bypass test. In every
// path {pkg} is a package name: "evil" is refused, "good" is not.
type policyRepository struct {
	// artifact is where clients download the package. Below the Upstream it
	// has the same path unless origin names another.
	artifact, origin string
	// also lists further addresses that name the package, like artifact.
	also []string
	// index holds further files of the Upstream.
	index map[string]string
	// other lists addresses that lead to the package on a lenient Upstream, or
	// on one that keeps it there too (aliases, below the Upstream).
	other   []string
	aliases []string
}

// "%2565vil" is "evil" to a server that decodes the address twice.
var policyRepositories = map[string]policyRepository{
	"pypi": {
		artifact: "/pypi/files/packages/{pkg}-1.0-py3-none-any.whl",
		other: []string{
			"/pypi/files/packages/%2565vil-1.0-py3-none-any.whl",
			"/pypi/files/packages/evil-1.0-py3-none-any.whl%3F/good-1.0-py3-none-any.whl",
			"/pypi/files/packages/evil-1.0-py3-none-any.whl%23/good-1.0-py3-none-any.whl",
			"/pypi/files/packages/evil-1.0-py3-none-any.whl%3F.metadata",
			"/pypi/files/packages/evil-1.0-py3-none-any.whl;/good-1.0-py3-none-any.whl",
			"/pypi/files/packages/evil-1.0-py3-none-any.whl/",
			"/pypi/files/packages/evil-1.0-py3-none-any.whl%3F/",
			"/pypi/files/packages/evil-v1.0-py3-none-any.whl",
			"/pypi/files/packages/evil-1.0-py3-none-any.whl;%20/good-1.0-py3-none-any.whl",
			"/pypi/files/packages/evil-1.0-py3-none-any.whl;%C3%A9/good-1.0-py3-none-any.whl",
			"/pypi/files/packages/evil-1.0-py3-none-any.whl;%20",
			"/pypi/simple/evil-1.0-py3-none-any.whl/",
			"/pypi/simple/evil-1.0.tar.bz2/",
			"/pypi/simple/evil-1.0.tgz/",
			"/pypi/files/packages/evil-1.0-py3-none-any.whl.",
			"/pypi/files/packages/evil-1.0.tar.gz%20",
			"/pypi/files/packages/evil-1.0.win32-py2.7.exe",
			"/pypi/files/packages/evil-1.0.linux-x86_64.tar.gz",
			"/pypi/files/packages/evil-1.0.tar.lzma",
		},
		aliases: []string{
			"/packages/evil-v1.0-py3-none-any.whl", "/simple/evil-1.0-py3-none-any.whl", "/simple/evil-1.0.tar.bz2", "/simple/evil-1.0.tgz",
			"/packages/evil-1.0.win32-py2.7.exe", "/packages/evil-1.0.linux-x86_64.tar.gz", "/packages/evil-1.0.tar.lzma",
		},
	},
	"go": {
		artifact: "/go/example.com/{pkg}/@v/v1.0.0.zip",
		also: []string{
			"/go/cached-only/example.com/{pkg}/@v/v1.0.0.zip",
			"/go/repository/go-group/example.com/{pkg}/@v/v1.0.0.zip",
		},
		other: []string{
			"/go//example.com/evil/@v/v1.0.0.zip",
			"/go/example.com/%2565vil/@v/v1.0.0.zip",
			"/go/example.com/evil/@v/v1.0.0.zip%3F/@v/v1.0.0.zip",
			"/go/example.com/evil/@v/master.zip",
			"/go/example.com/EVIL/@v/v1.0.0.zip",
		},
		aliases: []string{"/example.com/evil/@v/master.zip", "/example.com/EVIL/@v/v1.0.0.zip"},
	},
	"cargo": {
		artifact: "/crates/api/v1/crates/{pkg}/1.0.0/download",
		other: []string{
			"/crates/dl/evil/1.0.0/download",
			"/crates/crates/evil/evil-1.0.0.crate",
			"/crates/%2561pi/v1/crates/evil/1.0.0/download",
			"/crates//api/v1/crates/evil/1.0.0/download",
			"/crates/api/v1/crates/%2565vil/1.0.0/download",
			"/crates/evil-1.0.0.crate",
		},
		aliases: []string{"/dl/evil/1.0.0/download", "/crates/evil/evil-1.0.0.crate", "/evil-1.0.0.crate"},
	},
	"rubygems": {
		artifact: "/rubygems/gems/{pkg}-1.0.0.gem",
		also:     []string{"/rubygems/team/gems/{pkg}-1.0.0.gem"},
		other: []string{
			"/rubygems//gems/evil-1.0.0.gem",
			"/rubygems/gems//evil-1.0.0.gem",
			"/rubygems/gems/%2565vil-1.0.0.gem",
			"/rubygems/gems/evil-1.0.0.gem%3F",
			"/rubygems/gems/evil-1.0.0.gem%23x",
			"/rubygems/gems/evil-1.0.0.gem/",
			"/rubygems/gems/evil-1.0.0.gem;x",
			"/rubygems/downloads/evil-1.0.0.gem",
		},
		aliases: []string{"/downloads/evil-1.0.0.gem"},
	},
	"maven": {
		artifact: "/maven/org/{pkg}/app/1.0/app-1.0.jar",
		also: []string{
			"/maven/org/{pkg}/app/1.0/app-1.0-8u202.jar",
			"/maven/org/{pkg}/app/1.0/app-1.0-release.jar",
			"/maven/org/{pkg}/app/1.0/renamed.jar",
			"/maven/org/{pkg}/app/1.0/app-1.0.pom",
			"/maven/org/{pkg}/app/1.0/app-1.0-bin.tar.gz",
			"/maven/org.{pkg}/app/scala_2.12/1.0/jars/app.jar",
			"/maven/org.{pkg}/app/1.0/tgzs/app.tgz",
			"/maven/org/{pkg}/app/1.0/app-1.0-1.rpm",
		},
		other: []string{
			"/maven//org/evil/app/1.0/app-1.0.jar",
			"/maven/org/%2565vil/app/1.0/app-1.0.jar",
			"/maven/org/evil/app/1.0/app-1.0.jar%3Fx",
			"/maven/org/evil/app/1.0/app-1.0.jar;a=b",
			"/maven/org/evil/app/1.0/app-1.0.jar/",
			"/maven/org/evil/app/1.0/app-1.0.pom/",
			"/maven/org/evil/app/1.0/app-1.0-bin.tar.gz/",
			"/maven/evil.jar",
			"/maven/evil.tar.gz",
			"/maven/evil.exe/",
		},
		aliases: []string{"/evil.jar", "/evil.tar.gz", "/evil.exe"},
	},
	"composer": {
		artifact: "/composer/dist/{pkg}/demo/1.0.0.0/ref.zip",
		origin:   "/files/{pkg}.zip",
		index: map[string]string{
			"/p2/evil/demo.json": `{"packages":{"evil/demo":[{"version":"1.0.0","version_normalized":"1.0.0.0","dist":{"url":"{origin}/files/evil.zip","type":"zip","reference":"ref"}}]}}`,
			"/p2/good/demo.json": `{"packages":{"good/demo":[{"version":"1.0.0","version_normalized":"1.0.0.0","dist":{"url":"{origin}/files/good.zip","type":"zip","reference":"ref"}}]}}`,
		},
		other: []string{
			"/composer/files/evil.zip",
			"/composer/files/evil",
			"/composer/files/evil.zip%3F.json",
			"/composer/files/evil.zip%23.json",
			"/composer/%2566iles/evil.zip",
			"/composer/p2/evil.zip",
			"/composer//dist/evil/demo/1.0.0.0/ref.zip",
			"/composer/dist/evil/demo/1.0.0.0+x/ref.zip",
			"/composer/dist/evil/demo/1.0.0.0%20/ref.zip",
			"/composer/dist/evil/demo/./ref.zip",
		},
		aliases: []string{"/files/evil", "/p2/evil.zip"},
	},
	"conda": {
		artifact: "/conda/forge/noarch/{pkg}-1.0-0.conda",
		also: []string{
			"/conda/forge/label/main/noarch/{pkg}-1.0-0.conda",
			"/conda/forge/channel/main/noarch/{pkg}-1.0-0.conda",
			"/conda/t/token/forge/noarch/{pkg}-1.0-0.conda",
			"/conda/Forge/noarch/{pkg}-1.0-0.conda",
			"/conda/forge/noarch/{pkg}-1.0-0.tar.bz2",
		},
		other: []string{
			"/conda//forge/noarch/evil-1.0-0.conda",
			"/conda/forge/noarch/%2565vil-1.0-0.conda",
			"/conda/forge/noarch/evil-1.0-0.conda%3F",
			"/conda/forge/noarch/evil-1.0-0.conda/",
			"/conda/noarch/evil-1.0-0.conda",
			"/conda/label/main/noarch/evil-1.0-0.conda",
			"/conda/forge/noarch/evil.conda",
		},
		aliases: []string{"/label/main/noarch/evil-1.0-0.conda", "/noarch/evil-1.0-0.conda", "/forge/noarch/evil.conda"},
	},
	"cran": {
		artifact: "/cran/src/contrib/{pkg}_1.0.tar.gz",
		also: []string{
			"/cran/src/contrib/4.4.0/Recommended/{pkg}_1.0.tar.gz",
			"/cran/latest/src/contrib/{pkg}_1.0.tar.gz",
			"/cran/src/contrib/Archive/other/{pkg}_1.0.tar.gz",
			"/cran/src/contrib/{pkg}_1.0.tar.xz",
			"/cran/src/contrib/{pkg}_1.0.tar.zst",
			"/cran/src/contrib/{pkg}_1.0_R_x86_64-pc-linux-gnu.tar.gz",
			"/cran/packages/{pkg}_1.0.tar.gz",
		},
		other: []string{
			"/cran//src/contrib/evil_1.0.tar.gz",
			"/cran/src/contrib/%2565vil_1.0.tar.gz",
			"/cran/src/contrib/evil_1.0.tar.gz%3F",
			"/cran/src/contrib/evil_1.0.tar.gz/",
			"/cran/src/contrib/evil_1.0.tar.gz;%20/good_1.0.tar.gz",
			"/cran/packages/evil_1.0.tar.gz/",
			"/cran/packages/evil_1.0.tar.gz.",
			"/cran/src/contrib/evil.tar.gz",
		},
		aliases: []string{"/src/contrib/evil.tar.gz"},
	},
	"alpine": {
		artifact: "/alpine/v3.20/main/x86_64/{pkg}-1.0-r0.apk",
		also:     []string{"/alpine/mirror/v3.20/main/x86_64/{pkg}-1.0-r0.apk"},
		other: []string{
			"/alpine//v3.20/main/x86_64/evil-1.0-r0.apk",
			"/alpine/v3.20/main/x86_64/%2565vil-1.0-r0.apk",
			"/alpine/v3.20/main/x86_64/evil-1.0-r0.apk%3F",
			"/alpine/v3.20/main/x86_64/evil-1.0-r0.apk/",
			"/alpine/v3.20/main/x86_64/evil-1.0-r0.apk;%20/a/b/c/good-1.0-r0.apk",
			"/alpine/x86_64/evil-1.0-r0.apk",
			"/alpine/v3.20/main/x86_64/evil.apk",
		},
		aliases: []string{"/x86_64/evil-1.0-r0.apk", "/v3.20/main/x86_64/evil.apk"},
	},
	"nuget": {
		artifact: "/nuget/v3-flatcontainer/{pkg}/1.0.0/{pkg}.1.0.0.nupkg",
		also:     []string{"/nuget/feed/v3/package/{pkg}/1.0.0/{pkg}.1.0.0.nupkg"},
		other: []string{
			"/nuget//v3-flatcontainer/evil/1.0.0/evil.1.0.0.nupkg",
			"/nuget/v3-flatcontainer/evil/1.0.0/evil.1.0.0.nupkg;x/good/1.0.0/good.1.0.0.nupkg",
			"/nuget/v3-flatcontainer/evil/1.0.0/evil.1.0.0.nupkg%3F/good/1.0.0/good.1.0.0.nupkg",
			"/nuget/packages/evil.1.0.0.nupkg",
		},
		aliases: []string{"/packages/evil.1.0.0.nupkg"},
	},
	"apt": {
		artifact: "/apt/debian/pool/main/d/demo/{pkg}_1.0_amd64.deb",
		also: []string{
			"/apt/debian/pool/main/d/demo/{pkg}_1.0_amd64.ddeb",
			"/apt/debian/pool/main/d/demo/{pkg}-8.0.0-amd64.deb",
			"/apt/debian/dists/jammy/pool/stable/amd64/{pkg}_1.0_amd64.deb",
		},
		other: []string{
			"/apt/debian/pool/main/d/demo/%2565vil_1.0_amd64.deb",
			"/apt/debian/pool/main/d/demo/evil_1.0_amd64.deb%3F",
			"/apt/debian/pool/main/d/demo/evil_1.0_amd64.deb/",
			"/apt/debian/pool/main/d/demo/evil_1.0_amd64.deb;%20/good_1.0_amd64.deb",
		},
	},
}

// routes maps ecosystems to their route where it differs from the name.
var policyRoutes = map[string]string{"cargo": "/crates", "pypi": "/pypi/files"}

func startPolicyServer(t *testing.T, policy string) (http.Handler, string) {
	t.Helper()
	origins := make(map[string]http.Handler, len(policyRepositories))
	for ecosystem, repository := range policyRepositories {
		files := make(map[string]string)
		for path, body := range repository.index {
			files[path] = body
		}
		for _, alias := range repository.aliases {
			files[alias] = packagePayload
		}
		route, ok := policyRoutes[ecosystem]
		if !ok {
			route = "/" + ecosystem
		}
		locations := []string{repository.origin}
		if repository.origin == "" {
			locations = []string{strings.TrimPrefix(repository.artifact, route)}
		}
		for _, address := range repository.also {
			locations = append(locations, strings.TrimPrefix(address, route))
		}
		for _, location := range locations {
			for _, name := range []string{"evil", "good"} {
				files[strings.ReplaceAll(location, "{pkg}", name)] = packagePayload
			}
		}
		origin := lenientOrigin(files)
		origins[ecosystem] = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			answer := httptest.NewRecorder()
			origin.ServeHTTP(answer, r)
			w.WriteHeader(answer.Code)
			_, _ = io.WriteString(w, strings.ReplaceAll(answer.Body.String(), "{origin}", "http://"+r.Host))
		})
	}
	return startPackageServer(t, policy, origins)
}

func adminToken(t *testing.T, handler http.Handler) string {
	t.Helper()
	var session struct {
		Token string `json:"token"`
	}
	adminCall(t, handler, "", http.MethodPost, "/api/v1/auth/login",
		map[string]string{"username": "admin", "password": "integration-Test-password-123"}, &session)
	return session.Token
}

func adminCall(t *testing.T, handler http.Handler, token, method, path string, body, answer any) {
	t.Helper()
	encoded, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(method, "http://depsilo.internal"+path, bytes.NewReader(encoded))
	request.Header.Set("Content-Type", "application/json")
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code/100 != 2 {
		t.Fatalf("%s %s = %d %s", method, path, response.Code, response.Body)
	}
	if answer != nil {
		if err := json.Unmarshal(response.Body.Bytes(), answer); err != nil {
			t.Fatal(err)
		}
	}
}

func checkPolicyRepositories(t *testing.T, handler http.Handler, ecosystems []string, refusal string) {
	t.Helper()
	// NOT_FOUND answers an address that no package has, also when the lenient
	// origin was asked for exactly that name.
	refusals := []string{refusal, "PACKAGE_UNIDENTIFIED", "PACKAGE_POLICY_UNEVALUABLE", "NOT_FOUND"}
	for _, ecosystem := range ecosystems {
		t.Run(ecosystem, func(t *testing.T) {
			repository := policyRepositories[ecosystem]
			for _, address := range append([]string{repository.artifact}, repository.also...) {
				for _, target := range []string{address, "/p/team" + address} {
					good, evil := strings.ReplaceAll(target, "{pkg}", "good"), strings.ReplaceAll(target, "{pkg}", "evil")
					if response := getAdapterWiringPath(handler, good); response.Code != http.StatusOK || response.Body.String() != packagePayload {
						t.Errorf("GET %s = %d %s, want the package", good, response.Code, response.Body)
					}
					if response := getAdapterWiringPath(handler, evil); !strings.Contains(response.Body.String(), refusal) {
						t.Errorf("GET %s = %d %s, want %s", evil, response.Code, response.Body, refusal)
					}
				}
			}
			for _, address := range repository.other {
				for _, target := range []string{address, "/p/team" + address} {
					response := getAdapterWiringPath(handler, target)
					refused := slices.ContainsFunc(refusals, func(code string) bool {
						return strings.Contains(response.Body.String(), `"code":"`+code+`"`)
					})
					if response.Code < 400 || !refused {
						t.Errorf("GET %s = %d %s, want one of %v", target, response.Code, response.Body, refusals)
					}
				}
			}
		})
	}
}

// No address of a package that Package Rules deny delivers it.
func TestPackageRulesHoldUnderEveryAddress(t *testing.T) {
	handler, _ := startPolicyServer(t, "\n[supply_chain.blocklist]\nenabled = false\n")
	token := adminToken(t, handler)
	adminCall(t, handler, token, http.MethodPost, "/api/v1/admin/projects", map[string]string{"name": "Team", "slug": "team"}, nil)
	denied := map[string]string{
		"pypi": "evil", "go": "example.com/evil", "cargo": "evil", "maven": "org.evil:*", "composer": "evil/*",
		"conda": "forge/evil", "cran": "evil", "alpine": "v3.20/main/x86_64/evil", "apt": "evil", "nuget": "evil",
	}
	var ecosystems []string
	for ecosystem, name := range denied {
		ecosystems = append(ecosystems, ecosystem)
		adminCall(t, handler, token, http.MethodPost, "/api/v1/admin/rules", map[string]string{
			"ecosystem": ecosystem, "package_name": name, "version": "*", "action": "deny", "reason": "test",
		}, nil)
	}
	checkPolicyRepositories(t, handler, ecosystems, "PACKAGE_DENIED")
}

// Nor does any address of a known-malicious package.
func TestBlocklistHoldsUnderEveryAddress(t *testing.T) {
	mirror := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(mirror.Close)
	handler, databasePath := startPolicyServer(t, fmt.Sprintf("\n[supply_chain.blocklist]\nenabled = true\nmirror_url = %q\n", mirror.URL))
	database, err := db.Open("sqlite", databasePath)
	if err != nil {
		t.Fatal(err)
	}
	adminCall(t, handler, adminToken(t, handler), http.MethodPost, "/api/v1/admin/projects", map[string]string{"name": "Team", "slug": "team"}, nil)
	var ecosystems []string
	for ecosystem, name := range map[string]string{
		"pypi": "evil", "go": "example.com/evil", "cargo": "evil", "rubygems": "evil", "maven": "org.evil:app", "composer": "evil/demo", "nuget": "evil",
	} {
		ecosystems = append(ecosystems, ecosystem)
		if err := database.Create(&db.MaliciousPackage{SourceID: "MAL-2026-0001", Ecosystem: ecosystem, Package: name, Versions: "[]"}).Error; err != nil {
			t.Fatal(err)
		}
	}
	checkPolicyRepositories(t, handler, ecosystems, "MALICIOUS_BLOCKED")
}

// Snapshot-only mode serves what the snapshot pins and nothing else. A path
// with "pinned" is in the snapshot, unless another repository or version holds
// it. npm and Composer packages, whose metadata names the files, and Docker
// images have tests of their own beside their adapters.
func TestSnapshotOnlyModeServesExactlyThePinnedPackages(t *testing.T) {
	const gemInfo = "---\n1.0.0-java |checksum:aaa\n"
	files := map[string]map[string]string{
		"conda":  {"/forge/noarch/pinned-1.0-0.conda": "", "/forge/noarch/other-1.0-0.conda": "", "/another/noarch/pinned-1.0-0.conda": ""},
		"alpine": {"/v3.20/main/x86_64/pinned-1.0-r0.apk": "", "/v3.20/main/x86_64/other-1.0-r0.apk": "", "/v3.21/main/x86_64/pinned-1.0-r0.apk": ""},
		"cran":   {"/src/contrib/pinned_1.0.tar.gz": "", "/src/contrib/pinned_1.1.tar.gz": "", "/__linux__/jammy/latest/src/contrib/pinned_1.0.tar.gz": ""},
		"maven":  {"/org/acme/pinned/1.0/pinned-1.0-8u202.jar": "", "/org/acme/other/1.0/other-1.0-8u202.jar": ""},
		// Some names establish no package version: the snapshot has the file.
		"helm": {"/pinned-1.0.0.tgz": "", "/pinned-latest.tgz": "", "/pinned-1.0.0.tar.gz": "", "/another/pinned-1.0.0.tgz": "", "/other-1.0.0.tgz": "", "/other.tgz": "", "/charts/other-1.0.0": ""},
		"apt": {
			"/debian/pool/main/p/pinned/pinned_1.0_amd64.deb": "", "/debian/pool/main/p/pinned/pinned-8.0.0-amd64.deb": "",
			"/debian/pool/main/p/pinned/pinned_1.0.orig.tar.gz": "", "/debian/pool/main/o/other/other_1.0_amd64.deb": "",
			"/debian/pool/main/o/other/other_1.0.dsc": "", "/another/pool/main/p/pinned/pinned_1.0_amd64.deb": "",
			"/debian/dists/jammy/pool/stable/amd64/pinned-ce_24.0_amd64.deb": "",
		},
		"go":       {"/example.com/pinned/@v/v1.0.0.zip": "", "/another/example.com/pinned/@v/v1.0.0.zip": "", "/example.com/other/@v/v1.0.0.zip": ""},
		"cargo":    {"/api/v1/crates/pinned/1.0.0/download": "", "/api/v1/crates/other/1.0.0/download": ""},
		"rubygems": {"/gems/pinned-1.0.0-java.gem": "", "/gems/other-1.0.0-java.gem": "", "/info/pinned": gemInfo, "/info/other": gemInfo},
		"pypi":     {"/packages/pinned-1.0-py3-none-any.whl": "", "/packages/pinned-legacy-1.0.tar.gz": "", "/packages/other-1.0.exe": ""},
	}
	origins := make(map[string]http.Handler, len(files))
	for ecosystem, contents := range files {
		for path, body := range contents {
			if body == "" {
				contents[path] = packagePayload
			}
		}
		origins[ecosystem] = lenientOrigin(contents)
	}
	for _, blocklist := range []bool{true, false} {
		t.Run(fmt.Sprintf("blocklist=%t", blocklist), func(t *testing.T) {
			mirror := httptest.NewServer(http.NotFoundHandler())
			t.Cleanup(mirror.Close)
			handler, databasePath := startPackageServer(t, fmt.Sprintf("\n[supply_chain.blocklist]\nenabled = %t\nmirror_url = %q\n", blocklist, mirror.URL), origins)
			address := func(ecosystem, path string) string {
				if route, ok := policyRoutes[ecosystem]; ok {
					return route + path
				}
				return "/" + ecosystem + path
			}
			pinned := func(path string) bool {
				return strings.Contains(path, "pinned") && !strings.Contains(path, "/another/") &&
					!strings.Contains(path, "v3.21") && !strings.Contains(path, "1.1")
			}
			records := 0
			for ecosystem, contents := range files {
				for path := range contents {
					if strings.HasPrefix(path, "/info/") || !pinned(path) {
						continue
					}
					records++
					if response := getAdapterWiringPath(handler, address(ecosystem, path)); response.Code != http.StatusOK {
						t.Fatalf("GET %s = %d %s", path, response.Code, response.Body)
					}
				}
			}
			database, err := db.Open("sqlite", databasePath)
			if err != nil {
				t.Fatal(err)
			}
			waitForTamperRecords(t, func() (count int64) {
				database.Model(&db.TamperRecord{}).Count(&count)
				return count
			}, int64(records))

			token := adminToken(t, handler)
			var created struct {
				ID uint `json:"id"`
			}
			adminCall(t, handler, token, http.MethodPost, "/api/v1/admin/snapshots", map[string]string{"name": "golden"}, &created)
			adminCall(t, handler, token, http.MethodPut, "/api/v1/admin/snapshots/active", map[string]uint{"snapshot_id": created.ID}, nil)

			for ecosystem, contents := range files {
				for path := range contents {
					if strings.HasPrefix(path, "/info/") {
						continue
					}
					response := getAdapterWiringPath(handler, address(ecosystem, path))
					if pinned(path) && response.Code != http.StatusOK {
						t.Errorf("%s: pinned %s = %d %s", ecosystem, path, response.Code, response.Body)
					}
					if !pinned(path) && !strings.Contains(response.Body.String(), "SNAPSHOT_BLOCKED") {
						t.Errorf("%s: %s outside the snapshot = %d %s", ecosystem, path, response.Code, response.Body)
					}
				}
			}
		})
	}
}

func waitForTamperRecords(t *testing.T, count func() int64, want int64) {
	t.Helper()
	for range 200 {
		if count() >= want {
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("%d artifact records, want %d", count(), want)
}

// Maven fetches a checksum beside every file. Only the file is a download of
// the package.
func TestProjectRecordsCountMavenPackagesOnly(t *testing.T) {
	const jar = "/org/acme/app/1.0/app-1.0.jar"
	files := map[string]string{jar: packagePayload, jar + ".sha1": "aaa", "/org/acme/app/1.0/app-1.0.pom.sha1": "bbb", "/org/acme/boot/app": "listing"}
	handler, databasePath := startPackageServer(t, "", map[string]http.Handler{"maven": lenientOrigin(files)})
	adminCall(t, handler, adminToken(t, handler), http.MethodPost, "/api/v1/admin/projects", map[string]string{"name": "Team", "slug": "team"}, nil)
	for path := range files {
		if response := getAdapterWiringPath(handler, "/p/team/maven"+path); response.Code != http.StatusOK {
			t.Fatalf("GET %s = %d %s", path, response.Code, response.Body)
		}
	}
	database, err := db.Open("sqlite", databasePath)
	if err != nil {
		t.Fatal(err)
	}
	var records []db.ProjectPackage
	waitForTamperRecords(t, func() int64 {
		database.Find(&records)
		return int64(len(records))
	}, 1)
	time.Sleep(100 * time.Millisecond)
	database.Find(&records)
	if len(records) != 1 || records[0].PackageName != "org.acme:app" || records[0].Version != "1.0" || records[0].DownloadCount != 1 {
		t.Fatalf("records = %+v, want one download of org.acme:app 1.0", records)
	}
}
