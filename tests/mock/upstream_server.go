// Package mock holds the local stand-ins for package Upstreams and the OSV
// export that the integration tests start.
package mock

import (
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/mod/sumdb"
	"golang.org/x/mod/sumdb/note"
)

// RecordedRequest stores details of an HTTP request received by the mock.
// IfNoneMatch is the validator a conditional request carried.
type RecordedRequest struct {
	Method      string
	Path        string
	RawQuery    string
	IfNoneMatch string
	Time        time.Time
	// Authorization is the request's Authorization header, so a test can
	// prove which upstream received a client credential.
	Authorization string
}

// MockUpstream is a configurable mock HTTP server for testing upstream interactions.
type MockUpstream struct {
	server     *httptest.Server
	mux        *http.ServeMux
	mu         sync.Mutex
	requests   []RecordedRequest
	tamperBody atomic.Value // string; the current bytes served at /tamperpkg/-/tamperpkg-1.0.0.tgz
	mavenJar   atomic.Value // string; the current bytes of org.example:swapped's jar
	goSumDBKey string
	osv        *OSVBucket
	// delay holds every answer back, in nanoseconds, so selection tests
	// can make one member measurably slower than another.
	delay atomic.Int64
	// status, when set, is the answer to every request, as from an origin
	// that is down.
	status atomic.Int32
}

// NewMockUpstream creates and starts a new mock upstream server.
func NewMockUpstream() *MockUpstream {
	m := &MockUpstream{
		mux: http.NewServeMux(),
	}
	m.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The OSV bucket counts its own requests: the blocklist sync runs in
		// the background, and its requests are not package traffic, so they
		// never reach the list that tests count upstream contacts in.
		if handler, _ := m.mux.Handler(r); m.osv == nil || handler != http.Handler(m.osv) {
			m.mu.Lock()
			m.requests = append(m.requests, RecordedRequest{
				Method: r.Method, Path: r.URL.Path, RawQuery: r.URL.RawQuery,
				IfNoneMatch: r.Header.Get("If-None-Match"), Time: time.Now(),
				Authorization: r.Header.Get("Authorization"),
			})
			m.mu.Unlock()
		}
		if delay := time.Duration(m.delay.Load()); delay > 0 {
			time.Sleep(delay)
		}
		if status := int(m.status.Load()); status != 0 {
			w.WriteHeader(status)
			return
		}
		m.mux.ServeHTTP(w, r)
	}))
	return m
}

// URL returns the base URL of the mock server.
func (m *MockUpstream) URL() string { return m.server.URL }

// SetDelay holds every later answer back by delay.
func (m *MockUpstream) SetDelay(delay time.Duration) { m.delay.Store(int64(delay)) }

// SetStatus answers every later request with status; 0 serves normally.
func (m *MockUpstream) SetStatus(status int) { m.status.Store(int32(status)) }

// HandleFunc adds a test-specific endpoint.
func (m *MockUpstream) HandleFunc(pattern string, handler http.HandlerFunc) {
	m.mux.HandleFunc(pattern, handler)
}

// Close shuts down the mock server.
func (m *MockUpstream) Close() { m.server.Close() }

// Requests returns a copy of all recorded requests, which exclude the OSV
// bucket's (see OSVBucket.Requests).
func (m *MockUpstream) Requests() []RecordedRequest {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := make([]RecordedRequest, len(m.requests))
	copy(cp, m.requests)
	return cp
}

// RequestCount returns the number of recorded requests.
func (m *MockUpstream) RequestCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.requests)
}

// MetadataETag is the ETag the mock sends with a revalidatable metadata body.
func MetadataETag(body string) string {
	sum := sha256.Sum256([]byte(body))
	return `"` + hex.EncodeToString(sum[:8]) + `"`
}

// serveRevalidatable answers like a mirror that sends validators: an ETag and
// a Last-Modified time, and 304 Not Modified without a body when the request's
// If-None-Match names the current ETag.
func serveRevalidatable(w http.ResponseWriter, r *http.Request, contentType, body string) {
	etag := MetadataETag(body)
	w.Header().Set("ETag", etag)
	w.Header().Set("Last-Modified", "Mon, 07 Dec 2026 00:00:00 GMT")
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", contentType)
	_, _ = io.WriteString(w, body)
}

// NpmDigests returns the dist.integrity (SRI SHA-512) and dist.shasum (SHA-1
// hex) a registry declares for an npm tarball body.
func NpmDigests(body string) (integrity, shasum string) {
	sha512Sum := sha512.Sum512([]byte(body))
	sha1Sum := sha1.Sum([]byte(body))
	return "sha512-" + base64.StdEncoding.EncodeToString(sha512Sum[:]), hex.EncodeToString(sha1Sum[:])
}

// MavenMetadataBody is the maven-metadata.xml the mock serves for
// org.example:test.
const MavenMetadataBody = `<metadata><groupId>org.example</groupId><artifactId>test</artifactId><versioning><latest>1.0.0</latest><versions><version>1.0.0</version></versions></versioning></metadata>`

// AptReleaseBody is the Release file the mock serves for jammy.
const AptReleaseBody = "Origin: Ubuntu\nLabel: Ubuntu\nSuite: jammy\nCodename: jammy\n"

// --- Register mock responses for each ecosystem ---

// RegisterPyPI adds PyPI-compatible endpoints.
func (m *MockUpstream) RegisterPyPI() {
	m.mux.HandleFunc("/simple/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<!DOCTYPE html><html><body><a href="https://files.pythonhosted.org/packages/ab/cd/testpkg-1.0.0.tar.gz#sha256=abcd1234">testpkg-1.0.0.tar.gz</a></body></html>`)
	})
	m.mux.HandleFunc("/packages/", func(w http.ResponseWriter, r *http.Request) {
		// Like many mirrors, this index does not publish PEP 658 core metadata.
		if strings.HasSuffix(r.URL.Path, ".metadata") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/gzip")
		w.Write([]byte("FAKE_PACKAGE_DATA_1234567890"))
	})
}

// RegisterPyPICoreMetadata models the official index behind such a mirror:
// it serves PEP 658 core metadata files and nothing else.
func (m *MockUpstream) RegisterPyPICoreMetadata() {
	m.mux.HandleFunc("/packages/", func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, ".metadata") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/plain")
		fmt.Fprint(w, "Metadata-Version: 2.1\nName: testpkg\nVersion: 1.0.0\n")
	})
}

// RegisterAPT adds APT repository endpoints.
func (m *MockUpstream) RegisterAPT() {
	m.mux.HandleFunc("/ubuntu/dists/jammy/Release", func(w http.ResponseWriter, r *http.Request) {
		serveRevalidatable(w, r, "text/plain", AptReleaseBody)
	})
	m.mux.HandleFunc("/ubuntu/dists/jammy/main/binary-amd64/Packages.gz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/gzip")
		w.Write([]byte("FAKE_PACKAGES_GZ"))
	})
	m.mux.HandleFunc("/ubuntu/pool/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/vnd.debian.binary-package")
		w.Write([]byte("FAKE_DEB_PACKAGE"))
	})
}

// RegisterNpm adds npm registry endpoints.
func (m *MockUpstream) RegisterNpm() {
	const tarball = "FAKE_NPM_TARBALL"
	integrity, shasum := NpmDigests(tarball)
	m.mux.HandleFunc("/testpkg", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"name":"testpkg","dist-tags":{"latest":"1.0.0"},"versions":{"1.0.0":{"name":"testpkg","version":"1.0.0","dist":{"tarball":"%s/testpkg/-/testpkg-1.0.0.tgz","shasum":%q,"integrity":%q}}}}`, m.URL(), shasum, integrity)
	})
	m.mux.HandleFunc("/accept-fixture", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		variant := "full"
		if strings.Contains(r.Header.Get("Accept"), "application/vnd.npm.install-v1+json") {
			variant = "install"
			w.Header().Set("Content-Type", "application/vnd.npm.install-v1+json")
		}
		fmt.Fprintf(w, `{"name":"accept-fixture","variant":%q,"versions":{}}`, variant)
	})
	m.mux.HandleFunc("/testpkg/-/testpkg-1.0.0.tgz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/gzip")
		_, _ = io.WriteString(w, tarball)
	})
	// Deliberately map several declared versions to one arbitrary archive name.
	// Depsilo must carry the versions map key into its authenticated tarball
	// route; the filename itself provides no version evidence.
	m.mux.HandleFunc("/malicious-pkg", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"name":"malicious-pkg","versions":{`+
			`"1.0.0":{"dist":{"tarball":"%[1]s/malicious-pkg/-/pkg-custom.tgz"}},`+
			`"2.0.0":{"dist":{"tarball":"%[1]s/malicious-pkg/-/pkg-custom.tgz"}},`+
			`"9.9.9":{"dist":{"tarball":"%[1]s/malicious-pkg/-/pkg-custom.tgz"}}}}`, m.URL())
	})
	m.mux.HandleFunc("/malicious-pkg/-/pkg-custom.tgz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/gzip")
		_, _ = w.Write([]byte("FAKE_MALICIOUS_NPM_TARBALL"))
	})
	// retracted-pkg is malicious in the initial OSV dataset and
	// fresh-malware is not; the blocklist tests withdraw the one and add the
	// other at runtime.
	for _, name := range []string{"retracted-pkg", "fresh-malware"} {
		m.mux.HandleFunc("/"+name, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"name":%q,"versions":{"1.0.0":{"name":%q,"version":"1.0.0","dist":{"tarball":"%s/%s/-/%s-1.0.0.tgz"}}}}`, name, name, m.URL(), name, name)
		})
		m.mux.HandleFunc("/"+name+"/-/"+name+"-1.0.0.tgz", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/gzip")
			_, _ = w.Write([]byte("FAKE_NPM_TARBALL_" + name))
		})
	}
	m.mux.HandleFunc("/onboarding-fixture", func(w http.ResponseWriter, r *http.Request) {
		versions := make(map[string]any, 64)
		for patch := 1; patch <= 64; patch++ {
			version := fmt.Sprintf("1.0.%d", patch)
			versions[version] = map[string]any{
				"name":    "onboarding-fixture",
				"version": version,
				"dist": map[string]string{
					"tarball": fmt.Sprintf("%s/onboarding-fixture/-/onboarding-fixture-%s.tgz", m.URL(), version),
				},
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"name":     "onboarding-fixture",
			"versions": versions,
		})
	})
	m.mux.HandleFunc("/onboarding-error", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"name":"onboarding-error","versions":{"1.0.0":{"name":"onboarding-error","version":"1.0.0","dist":{"tarball":"%s/onboarding-error/-/onboarding-error-1.0.0.tgz"}}}}`, m.URL())
	})
	// Dedicated onboarding fixtures must stay isolated from the ordinary npm
	// cases because the integration suite shares one server and cache. The
	// success artifact therefore always starts as a real miss in the onboarding
	// test, while the failure endpoint exercises the proxy's upstream-error
	// observation path without relying on public network behavior.
	m.mux.HandleFunc("/onboarding-fixture/", func(w http.ResponseWriter, r *http.Request) {
		const prefix = "/onboarding-fixture/-/onboarding-fixture-1.0."
		patch := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, prefix), ".tgz")
		if !strings.HasPrefix(r.URL.Path, prefix) || !strings.HasSuffix(r.URL.Path, ".tgz") ||
			patch == "" || strings.Trim(patch, "0123456789") != "" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/gzip")
		_, _ = w.Write([]byte("FAKE_ONBOARDING_NPM_TARBALL"))
	})
	m.mux.HandleFunc("/onboarding-error/-/onboarding-error-1.0.0.tgz", func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "onboarding upstream unavailable", http.StatusServiceUnavailable)
	})
}

// RegisterGoModules adds Go module proxy endpoints.
func (m *MockUpstream) RegisterGoModules() {
	m.mux.HandleFunc("/github.com/test/mod/@v/list", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "v1.0.0\nv1.1.0\n")
	})
	m.mux.HandleFunc("/github.com/test/mod/@v/v1.0.0.info", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"Version":"v1.0.0","Time":"2024-01-01T00:00:00Z"}`)
	})
	m.mux.HandleFunc("/github.com/test/mod/@v/v1.0.0.mod", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "module github.com/test/mod\n\ngo 1.21\n")
	})
	m.mux.HandleFunc("/github.com/test/mod/@v/v1.0.0.zip", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("FAKE_GO_ZIP"))
	})
	m.mux.HandleFunc("/github.com/test/mod/@latest", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"Version":"v1.1.0","Time":"2024-06-01T00:00:00Z"}`)
	})
	// A module only the miss-then-hit test fetches: with the integration
	// server's 2s blob TTL, a zip another test cached earlier would be served
	// stale and refreshed in the background during that test.
	m.mux.HandleFunc("/github.com/test/cachehit/@v/v1.0.0.zip", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("FAKE_CACHEHIT_GO_ZIP"))
	})
	// A module one test downloads once, so that its audit row is told apart
	// from the downloads of every other test sharing the server.
	m.mux.HandleFunc("/github.com/test/audited/@v/v1.0.0.zip", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("FAKE_AUDITED_GO_ZIP"))
	})
}

// GoSumDBName names the checksum database RegisterGoSumDB mirrors.
const GoSumDBName = "sum.depsilo.test"

// RegisterGoSumDB makes the Go module proxy mirror a checksum database under
// /sumdb/<GoSumDBName>/, the way goproxy.cn mirrors sum.golang.org. It is a
// real transparency log: a client holding GoSumDBKey verifies every answer.
func (m *MockUpstream) RegisterGoSumDB() {
	signer, verifier, err := note.GenerateKey(rand.Reader, GoSumDBName)
	if err != nil {
		panic(err)
	}
	m.goSumDBKey = verifier
	database := sumdb.NewServer(sumdb.NewTestServer(signer, func(path, version string) ([]byte, error) {
		if !strings.HasPrefix(path, "github.com/test/") {
			return nil, os.ErrNotExist
		}
		return []byte(GoSumLines(path, version)), nil
	}))
	prefix := "/sumdb/" + GoSumDBName
	m.mux.HandleFunc(prefix+"/supported", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	m.mux.Handle(prefix+"/", http.StripPrefix(prefix, database))
}

// GoSumDBKey returns the verifier key of the mirrored checksum database.
func (m *MockUpstream) GoSumDBKey() string { return m.goSumDBKey }

// GoSumLines returns the go.sum lines the mirrored checksum database records
// for a module version.
func GoSumLines(path, version string) string {
	digest := func(what string) string {
		sum := sha256.Sum256([]byte(path + "@" + version + what))
		return "h1:" + base64.StdEncoding.EncodeToString(sum[:])
	}
	return fmt.Sprintf("%s %s %s\n%s %s/go.mod %s\n", path, version, digest(""), path, version, digest("/go.mod"))
}

// RegisterCargo adds Cargo registry endpoints.
func (m *MockUpstream) RegisterCargo() {
	m.mux.HandleFunc("/config.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		// Like crates.io, the mock serves crate files under another prefix
		// than the index, so Depsilo must follow dl.
		fmt.Fprintf(w, `{"dl":"%s/static/crates","api":"%s"}`, m.URL(), m.URL())
	})
	m.mux.HandleFunc("/se/rd/serde", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"name":"serde","vers":"1.0.0","cksum":"abc123","deps":[],"features":{},"yanked":false}`)
	})
	m.mux.HandleFunc("/static/crates/serde/1.0.0/download", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("FAKE_CRATE"))
	})
}

// RegisterMaven adds Maven repository endpoints.
func (m *MockUpstream) RegisterMaven() {
	m.mux.HandleFunc("/org/example/test/1.0.0/test-1.0.0.pom", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/xml")
		fmt.Fprint(w, `<project><groupId>org.example</groupId><artifactId>test</artifactId><version>1.0.0</version></project>`)
	})
	m.mux.HandleFunc("/org/example/test/1.0.0/test-1.0.0.jar", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("FAKE_JAR"))
	})
	m.mux.HandleFunc("/org/example/test/maven-metadata.xml", func(w http.ResponseWriter, r *http.Request) {
		serveRevalidatable(w, r, "application/xml", MavenMetadataBody)
	})
	// A release that no other test touches, for the immutability test.
	m.mux.HandleFunc("/org/example/immutable/1.0.0/immutable-1.0.0.jar", func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "IMMUTABLE_JAR")
	})
}

// RegisterRubyGems adds RubyGems repository endpoints.
func (m *MockUpstream) RegisterRubyGems() {
	m.mux.HandleFunc("/specs.4.8.gz", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("FAKE_SPECS"))
	})
	m.mux.HandleFunc("/info/testgem", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "---\n1.0.0 |checksum:abc123\n")
	})
	m.mux.HandleFunc("/gems/testgem-1.0.0.gem", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("FAKE_GEM"))
	})
}

// RegisterComposer adds Composer/Packagist endpoints.
func (m *MockUpstream) RegisterComposer() {
	m.mux.HandleFunc("/packages.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"packages":{},"metadata-url":"/p2/%package%.json"}`))
	})
	m.mux.HandleFunc("/p2/test/pkg.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		// dist.url points back at this mock (resolved per-request
		// from the Host header) so the proxy's absolute dist fetch
		// stays inside the test sandbox.
		fmt.Fprintf(w, `{"packages":{"test/pkg":[{"name":"test/pkg","version":"1.0.0","version_normalized":"1.0.0.0","dist":{"url":"http://%s/composer-dist/test.zip","type":"zip","reference":"abc"}}]}}`, r.Host)
	})
	m.mux.HandleFunc("/composer-dist/test.zip", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("FAKE_COMPOSER_DIST"))
	})
}

// RegisterNuGet adds NuGet V3 endpoints.
func (m *MockUpstream) RegisterNuGet() {
	m.mux.HandleFunc("/v3/index.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		// One resource names the feed's own origin, as custom feeds do; the
		// other names api.nuget.org, as a gateway serving nuget.org's index
		// unchanged does. The proxy maps both back onto this Upstream.
		fmt.Fprintf(w, `{"version":"3.0.0","resources":[{"@id":"http://%s/v3/search","@type":"SearchQueryService"},{"@id":"https://api.nuget.org/v3/registration","@type":"RegistrationsBaseUrl"}]}`, r.Host)
	})
	m.mux.HandleFunc("/v3/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	})
}

// RegisterConda adds Conda repository endpoints.
func (m *MockUpstream) RegisterConda() {
	m.mux.HandleFunc("/pkgs/main/linux-64/repodata.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"info":{"subdir":"linux-64"},"packages":{"testpkg-1.0.0-0.tar.bz2":{"name":"testpkg","version":"1.0.0"}}}`)
	})
	m.mux.HandleFunc("/pkgs/main/linux-64/testpkg-1.0.0-0.tar.bz2", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("FAKE_CONDA_PKG"))
	})
}

// RegisterCRAN adds CRAN repository endpoints.
func (m *MockUpstream) RegisterCRAN() {
	m.mux.HandleFunc("/src/contrib/PACKAGES", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "Package: testpkg\nVersion: 1.0.0\n\n")
	})
	m.mux.HandleFunc("/src/contrib/testpkg_1.0.0.tar.gz", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("FAKE_CRAN_PKG"))
	})
}

// RegisterAlpine adds the signed repository index path requested by apk.
func (m *MockUpstream) RegisterAlpine() {
	m.mux.HandleFunc("/v3.23/main/x86_64/APKINDEX.tar.gz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		_, _ = w.Write([]byte("FAKE_ALPINE_SIGNED_APKINDEX"))
	})
}

// RegisterHelm adds Helm chart repository endpoints.
func (m *MockUpstream) RegisterHelm() {
	m.mux.HandleFunc("/index.yaml", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "apiVersion: v1\nentries:\n  testchart:\n  - name: testchart\n    version: 1.0.0\n    urls:\n    - %s/testchart-1.0.0.tgz\n", m.URL())
	})
	m.mux.HandleFunc("/testchart-1.0.0.tgz", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("FAKE_HELM_CHART"))
	})
}

// RegisterHuggingFace adds HuggingFace Hub endpoints — model metadata,
// tree listing, and the resolve flow with a 302 redirect to a tracked
// "CDN" path served by the same mock server.
func (m *MockUpstream) RegisterHuggingFace() {
	const commit = "abc1234abc1234abc1234abc1234abc1234abc12"
	var xetReadTokens atomic.Int64

	// Model metadata endpoint
	m.mux.HandleFunc("/api/models/bert-base-uncased", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(200)
		fmt.Fprintf(w, `{"modelId":"bert-base-uncased","sha":"%s","siblings":[{"rfilename":"config.json"},{"rfilename":"pytorch_model.bin"}]}`, commit)
	})

	// Tree listing
	m.mux.HandleFunc("/api/models/bert-base-uncased/tree/main", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(200)
		fmt.Fprint(w, `[{"path":"config.json","type":"file","size":645},{"path":"pytorch_model.bin","type":"file","size":11}]`)
	})

	// Dataset metadata (proves the datasets branch works too)
	m.mux.HandleFunc("/api/datasets/squad", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(200)
		fmt.Fprint(w, `{"id":"squad","sha":"def5678"}`)
	})

	// Xet connection credentials are short-lived and must never be served from
	// Depsilo's shared metadata cache. A changing token makes cache reuse visible
	// to the public integration test.
	m.mux.HandleFunc("/api/models/acme/model/xet-read-token/main", func(w http.ResponseWriter, r *http.Request) {
		sequence := xetReadTokens.Add(1)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=3600")
		w.Header().Set("X-Origin-Secret", "must-not-pass")
		fmt.Fprintf(w, `{"accessToken":"mock-xet-token-%d","exp":1848535668,"casUrl":"https://cas.example.test"}`, sequence)
	})

	// Direct 200 file (config.json — not LFS)
	smallFile := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Repo-Commit", commit)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(200)
		fmt.Fprint(w, `{"hidden":false}`)
	}
	m.mux.HandleFunc("/bert-base-uncased/resolve/main/config.json", smallFile)
	m.mux.HandleFunc("/bert-base-uncased/resolve/"+commit+"/config.json", smallFile)

	// LFS file (pytorch_model.bin) — 302 redirects to mock CDN path
	lfsFile := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Linked-Etag", "deadbeefcafe")
		w.Header().Set("X-Linked-Size", "11")
		w.Header().Set("X-Repo-Commit", commit)
		w.Header().Set("Location", m.URL()+"/cdn-lfs/pytorch_model.bin?sig=mock-sig")
		w.WriteHeader(302)
	}
	m.mux.HandleFunc("/bert-base-uncased/resolve/main/pytorch_model.bin", lfsFile)
	m.mux.HandleFunc("/bert-base-uncased/resolve/"+commit+"/pytorch_model.bin", lfsFile)

	// "CDN" path serving the actual bytes
	m.mux.HandleFunc("/cdn-lfs/pytorch_model.bin", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Length", "11")
		w.WriteHeader(200)
		w.Write([]byte("FAKE_WEIGHT"))
	})
}

// RegisterDocker adds Docker Registry V2 endpoints with Bearer token auth.
func (m *MockUpstream) RegisterDocker() {
	const mockToken = "mock-docker-token-12345"

	// Token endpoint — accepts any credentials, returns fixed token
	m.mux.HandleFunc("/auth/token", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"token":"%s","expires_in":300}`, mockToken)
	})

	// /v2/ — returns 401 with WWW-Authenticate to trigger token flow
	m.mux.HandleFunc("/v2/", func(w http.ResponseWriter, r *http.Request) {
		// Check if authenticated
		auth := r.Header.Get("Authorization")
		if auth == "Bearer "+mockToken {
			// Authenticated — serve registry endpoints
			path := strings.TrimPrefix(r.URL.Path, "/v2/")
			if path == "" || path == "/" {
				w.Header().Set("Content-Type", "application/json")
				fmt.Fprint(w, `{}`)
				return
			}

			if strings.Contains(path, "/manifests/") {
				w.Header().Set("Content-Type", "application/vnd.docker.distribution.manifest.v2+json")
				w.Header().Set("Docker-Content-Digest", "sha256:fakedigest")
				fmt.Fprint(w, `{"schemaVersion":2,"mediaType":"application/vnd.docker.distribution.manifest.v2+json","config":{"digest":"sha256:fakeconfig"}}`)
				return
			}
			if strings.Contains(path, "/blobs/") {
				w.Header().Set("Content-Type", "application/octet-stream")
				w.Write([]byte("FAKE_DOCKER_BLOB_DATA"))
				return
			}
			if strings.HasSuffix(path, "/tags/list") {
				w.Header().Set("Content-Type", "application/json")
				fmt.Fprint(w, `{"name":"library/testimg","tags":["latest","v1.0"]}`)
				return
			}
			http.NotFound(w, r)
			return
		}

		// Not authenticated — send challenge
		w.Header().Set("WWW-Authenticate", fmt.Sprintf(`Bearer realm="%s/auth/token",service="mock-registry"`, m.URL()))
		w.WriteHeader(http.StatusUnauthorized)
		fmt.Fprint(w, `{"errors":[{"code":"UNAUTHORIZED"}]}`)
	})
}

// TamperOriginalBytes are the bytes tamperpkg's metadata declares digests for.
const TamperOriginalBytes = "ORIGINAL-BYTES"

// SetTamperBody swaps the bytes tamperpkg's tarball serves while its metadata
// keeps declaring the digests of TamperOriginalBytes, as a mirror serving
// corrupt or substituted bytes would.
func (m *MockUpstream) SetTamperBody(s string) { m.tamperBody.Store(s) }

// SetMavenJarBody swaps the bytes of org.example:swapped's 1.0.0 jar, a
// name-addressed file without a declared digest, as an upstream republishing
// a release in place would.
func (m *MockUpstream) SetMavenJarBody(s string) { m.mavenJar.Store(s) }

// RegisterTamper serves the swappable artifacts: an npm package whose
// metadata declares digests, and a Maven release whose does not.
func (m *MockUpstream) RegisterTamper() {
	m.tamperBody.Store(TamperOriginalBytes)
	m.mavenJar.Store("ORIGINAL-JAR")
	integrity, shasum := NpmDigests(TamperOriginalBytes)
	m.mux.HandleFunc("/tamperpkg", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"name":"tamperpkg","dist-tags":{"latest":"1.0.0"},"versions":{"1.0.0":{"name":"tamperpkg","version":"1.0.0","dist":{"tarball":"%s/tamperpkg/-/tamperpkg-1.0.0.tgz","shasum":%q,"integrity":%q}}}}`, m.URL(), shasum, integrity)
	})
	m.mux.HandleFunc("/tamperpkg/-/tamperpkg-1.0.0.tgz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/gzip")
		_, _ = w.Write([]byte(m.tamperBody.Load().(string)))
	})
	m.mux.HandleFunc("/org/example/swapped/1.0.0/swapped-1.0.0.jar", func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, m.mavenJar.Load().(string))
	})
}

// RegisterAll registers mock responses for all supported ecosystems.
func (m *MockUpstream) RegisterAll() {
	m.RegisterPyPI()
	m.RegisterAPT()
	m.RegisterNpm()
	m.RegisterGoModules()
	m.RegisterGoSumDB()
	m.RegisterCargo()
	m.RegisterMaven()
	m.RegisterRubyGems()
	m.RegisterComposer()
	m.RegisterNuGet()
	m.RegisterConda()
	m.RegisterCRAN()
	m.RegisterAlpine()
	m.RegisterHelm()
	m.RegisterHuggingFace()
	m.RegisterDocker()
	m.RegisterOSVBlocklist()
	m.RegisterTamper()
}

// RegisterOSVBlocklist serves the OSV bucket layout the blocklist sync reads
// (see OSVBucket) under /{Ecosystem}/ for the eight dataset ecosystems. It
// marks npm's malicious-pkg and retracted-pkg and Go's github.com/evil/module
// malicious in every version, which drives the end-to-end 451
// MALICIOUS_BLOCKED tests, and OSV() changes the dataset at runtime.
func (m *MockUpstream) RegisterOSVBlocklist() {
	m.osv = newOSVBucket()
	for _, directory := range osvDirectories {
		m.mux.Handle("/"+directory+"/", m.osv)
	}
}

// OSV is the bucket RegisterOSVBlocklist serves.
func (m *MockUpstream) OSV() *OSVBucket { return m.osv }
