package pypi

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"gorm.io/gorm"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/quarantine"
	"depsilo/internal/snapshot"
	"depsilo/internal/upstream"
)

// recordingArtifactChecker captures the identity the adapter passes to the
// quarantine gate, and the readings of an unprovable artifact, and can be
// switched into "block" mode.
type recordingArtifactChecker struct {
	calls      []artifactIdentity
	ecosystem  []string
	unprovable [][]adapter.PackageIdentity
	block      bool
}

func (checker *recordingArtifactChecker) CheckUnprovable(
	_ context.Context,
	ecosystem string,
	candidates []adapter.PackageIdentity,
	_ string,
) adapter.QuarantineDecision {
	checker.unprovable = append(checker.unprovable, candidates)
	checker.ecosystem = append(checker.ecosystem, ecosystem)
	if checker.block && len(candidates) > 0 {
		return adapter.QuarantineDecision{
			Allowed: false, Code: "MALICIOUS_BLOCKED", Reason: "blocked by test dataset",
			Package: candidates[0].Package, Version: candidates[0].Version,
		}
	}
	return adapter.QuarantineDecision{Allowed: true}
}

func (checker *recordingArtifactChecker) Check(
	_ context.Context,
	ecosystem, pkg, version, _ string,
) adapter.QuarantineDecision {
	checker.calls = append(checker.calls, artifactIdentity{pkg: pkg, version: version})
	checker.ecosystem = append(checker.ecosystem, ecosystem)
	if checker.block {
		return adapter.QuarantineDecision{Allowed: false, Code: "MALICIOUS_BLOCKED", Reason: "blocked by test dataset"}
	}
	return adapter.QuarantineDecision{Allowed: true}
}

const pypiIdentityJSONIndex = `{
  "meta": {"api-version": "1.0"},
  "name": "acme-demo",
  "files": [
    {"filename": "acme-demo-1.0.0.zip", "url": "https://files.example.com/packages/ab/cd/acme-demo-1.0.0.zip", "hashes": {}},
    {"filename": "acme-demo-1.0.0-2.zip", "url": "https://files.example.com/packages/ab/cd/acme-demo-1.0.0-2.zip", "hashes": {}}
  ]
}`

const pypiAmbiguousIndex = `{
  "files": [
    {"filename": "acme-demo-1.0.0-2.zip", "url": "https://files.example.com/packages/ab/cd/acme-demo-1.0.0-2.zip"}
  ]
}`

const pypiIdentityHTMLIndex = `<!DOCTYPE html>
<html><body>
<h1>Links for zope.interface</h1>
<a href="../../packages/ab/cd/zope.interface-4.0.0.zip#sha256=abc">zope.interface-4.0.0.zip</a><br/>
</body></html>`

func pypiIdentityFixture(t *testing.T) (*httptest.Server, *atomic.Int64) {
	t.Helper()
	var indexHits atomic.Int64
	upstreamServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/simple/acme-demo/":
			indexHits.Add(1)
			w.Header().Set("Content-Type", "application/vnd.pypi.simple.v1+json")
			_, _ = io.WriteString(w, pypiIdentityJSONIndex)
		// Candidate projects are requested by their normalized name.
		case r.URL.Path == "/simple/acme-demo-1.0.0/", r.URL.Path == "/simple/acme-demo-1-0-0/":
			indexHits.Add(1)
			w.Header().Set("Content-Type", "application/vnd.pypi.simple.v1+json")
			_, _ = io.WriteString(w, pypiAmbiguousIndex)
		case r.URL.Path == "/simple/zope.interface/", r.URL.Path == "/simple/zope-interface/":
			indexHits.Add(1)
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = io.WriteString(w, pypiIdentityHTMLIndex)
		case strings.HasPrefix(r.URL.Path, "/packages/"):
			_, _ = io.WriteString(w, "pypi-bytes:"+lastPathSegment(r.URL.Path))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstreamServer.Close)
	return upstreamServer, &indexHits
}

func newIdentityTestHandler(t *testing.T, upstreamURL string) (*Handler, http.Handler, *recordingArtifactChecker) {
	t.Helper()
	handler, scoped, checker, _ := newPoolTestHandler(t, Options{PathPrefix: "/pypi", AdapterID: "pypi"},
		config.UpstreamConfig{Name: "mock", URL: upstreamURL, Priority: 1, ProbeMode: "passive"})
	return handler, scoped, checker
}

// newPoolTestHandler serves /pypi through a passive-recovery pool of members
// behind the request-scoped policy gate.
func newPoolTestHandler(t *testing.T, options Options, members ...config.UpstreamConfig) (*Handler, http.Handler, *recordingArtifactChecker, *upstream.Pool) {
	t.Helper()
	manager, database, _ := adaptertest.NewManager(t)
	pool, err := upstream.NewPool(members)
	if err != nil {
		t.Fatal(err)
	}
	handler, err := NewWithOptions(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{
		MetadataTTL: time.Hour,
	}, database, options)
	if err != nil {
		t.Fatal(err)
	}
	checker := &recordingArtifactChecker{}
	router := gin.New()
	handler.Register(router.Group(options.PathPrefix))
	return handler, adapter.NewRequestScope(nil, nil, checker, nil).Wrap(router), checker, pool
}

func requestPypiFile(t *testing.T, handler http.Handler, path string) *httptest.ResponseRecorder {
	t.Helper()
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/pypi/files/"+path, nil))
	return response
}

func TestPypiLegacyArtifactResolvesIdentityFromJSONIndex(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstreamServer, indexHits := pypiIdentityFixture(t)
	handler, scoped, checker := newIdentityTestHandler(t, upstreamServer.URL)
	handler.SetBlocklistCovered(true)

	response := requestPypiFile(t, scoped, "packages/ab/cd/acme-demo-1.0.0.zip")
	if response.Code != http.StatusOK || response.Body.String() != "pypi-bytes:acme-demo-1.0.0.zip" {
		t.Fatalf("legacy zip status=%d body=%q", response.Code, response.Body.String())
	}
	if len(checker.calls) != 1 || checker.calls[0] != (artifactIdentity{pkg: "acme-demo", version: "1.0.0"}) {
		t.Fatalf("gate identities = %+v", checker.calls)
	}
	if got := indexHits.Load(); got != 1 {
		t.Fatalf("index fetches = %d, want 1", got)
	}
}

func TestPypiLegacyArtifactResolvesIdentityFromHTMLIndex(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstreamServer, _ := pypiIdentityFixture(t)
	handler, scoped, checker := newIdentityTestHandler(t, upstreamServer.URL)
	handler.SetBlocklistCovered(true)

	response := requestPypiFile(t, scoped, "packages/ab/cd/zope.interface-4.0.0.zip")
	if response.Code != http.StatusOK {
		t.Fatalf("legacy HTML zip status=%d body=%s", response.Code, response.Body.String())
	}
	// The index page is addressed by the normalized name, but the reported
	// identity keeps the declared coordinate used by the dataset rows.
	if len(checker.calls) != 1 || checker.calls[0] != (artifactIdentity{pkg: "zope-interface", version: "4.0.0"}) {
		t.Fatalf("gate identities = %+v", checker.calls)
	}
}

// An ambiguous legacy filename is declared by two candidate projects, so its
// index proves no identity. Under the known-malicious dataset alone it is
// checked by every reading of its filename and served unless one is refused.
func TestPypiAmbiguousLegacyFilenameIsCheckedByEveryReading(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstreamServer, _ := pypiIdentityFixture(t)
	handler, scoped, checker := newIdentityTestHandler(t, upstreamServer.URL)
	handler.SetBlocklistCovered(true)

	const path = "packages/ab/cd/acme-demo-1.0.0-2.zip"
	response := requestPypiFile(t, scoped, path)
	if response.Code != http.StatusOK || response.Body.String() != "pypi-bytes:acme-demo-1.0.0-2.zip" {
		t.Fatalf("ambiguous status=%d body=%s", response.Code, response.Body.String())
	}
	if len(checker.calls) != 0 {
		t.Fatalf("gate identities = %+v, want none", checker.calls)
	}
	want := []adapter.PackageIdentity{
		{Package: "acme-demo", Version: "1.0.0.post2"},
		{Package: "acme-demo", Version: "1.0.0"},
		{Package: "acme-demo-1-0-0", Version: "2"},
	}
	if len(checker.unprovable) != 1 || !slices.Equal(checker.unprovable[0], want) {
		t.Fatalf("unprovable readings = %+v, want %+v", checker.unprovable, want)
	}

	checker.block = true
	blocked := requestPypiFile(t, scoped, path)
	if blocked.Code != http.StatusUnavailableForLegalReasons ||
		!strings.Contains(blocked.Body.String(), `"code":"MALICIOUS_BLOCKED"`) ||
		!strings.Contains(blocked.Body.String(), `"package":"acme-demo"`) {
		t.Fatalf("blocked ambiguous status=%d body=%s", blocked.Code, blocked.Body.String())
	}
}

func TestPypiUndeclaredLegacyFilenameIsServedUnderTheDatasetAlone(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstreamServer, _ := pypiIdentityFixture(t)
	handler, scoped, checker := newIdentityTestHandler(t, upstreamServer.URL)
	handler.SetBlocklistCovered(true)

	response := requestPypiFile(t, scoped, "packages/ab/cd/rogue-1.0.0.zip")
	if response.Code != http.StatusOK || response.Body.String() != "pypi-bytes:rogue-1.0.0.zip" {
		t.Fatalf("undeclared status=%d body=%s", response.Code, response.Body.String())
	}
	if len(checker.calls) != 0 {
		t.Fatalf("gate identities = %+v, want none", checker.calls)
	}
	if len(checker.unprovable) != 1 || !slices.Equal(checker.unprovable[0], []adapter.PackageIdentity{{Package: "rogue", Version: "1.0.0"}}) {
		t.Fatalf("unprovable readings = %+v", checker.unprovable)
	}
}

// pypiDataset stands in for the synced known-malicious dataset.
type pypiDataset map[artifactIdentity]string

func (dataset pypiDataset) Check(_ context.Context, ecosystem, pkg, version string) (*quarantine.BlocklistMatch, bool, error) {
	if ecosystem != "pypi" {
		return nil, false, nil
	}
	if sourceID, ok := dataset[artifactIdentity{pkg: pkg, version: version}]; ok {
		return &quarantine.BlocklistMatch{SourceID: sourceID, Summary: "test malware"}, false, nil
	}
	return nil, false, nil
}

// newUnreachableIndexHandler serves /pypi with the dataset covering PyPI, the
// real checker with no release age and, as in production, the snapshot
// store's gate with no active snapshot, and an upstream whose package index
// is down while its files still download.
func newUnreachableIndexHandler(t *testing.T, dataset pypiDataset) (*Handler, http.Handler) {
	handler, router, _, _ := newUnreachableIndexHandlerWithSnapshots(t, dataset)
	return handler, router
}

// newUnreachableIndexHandlerWithSnapshots is newUnreachableIndexHandler that
// also returns the snapshot store and its database.
func newUnreachableIndexHandlerWithSnapshots(t *testing.T, dataset pypiDataset) (*Handler, http.Handler, *snapshot.Store, *gorm.DB) {
	t.Helper()
	upstreamServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/packages/") {
			_, _ = io.WriteString(w, "pypi-bytes:"+lastPathSegment(r.URL.Path))
			return
		}
		http.Error(w, "index unavailable", http.StatusServiceUnavailable)
	}))
	t.Cleanup(upstreamServer.Close)
	manager, database, _ := adaptertest.NewManager(t)
	pool, err := upstream.NewPool([]config.UpstreamConfig{{
		Name: "mock", URL: upstreamServer.URL, Priority: 1, ProbeMode: "passive",
	}})
	if err != nil {
		t.Fatal(err)
	}
	handler := New(manager, upstream.NewPassiveRecoverySelector(pool), config.CacheConfig{MetadataTTL: time.Hour}, database)
	handler.SetBlocklistCovered(true)
	router := gin.New()
	handler.Register(router.Group("/pypi"))

	policy, err := quarantine.NewPolicy(quarantine.Config{})
	if err != nil {
		t.Fatal(err)
	}
	store := quarantine.NewStore(database)
	checker, err := quarantine.NewChecker(policy, store)
	if err != nil {
		t.Fatal(err)
	}
	checker.SetBlocklist(dataset)
	snapshots := snapshot.NewStore(database)
	checker.SetSnapshotGate(snapshots.QuarantineBridge())
	return handler, adapter.NewRequestScope(nil, nil, quarantine.Wrap(checker), nil).Wrap(router), snapshots, database
}

// A legacy archive whose package index is unreachable cannot prove its
// identity. The dataset alone serves it unless a reading of its filename is
// known-malicious; a release-age gate keeps refusing it.
func TestPypiUnprovableLegacyArtifact(t *testing.T) {
	gin.SetMode(gin.TestMode)
	const path = "packages/ab/cd/Acme-Demo-1.0.0.tar.gz.metadata"

	_, empty := newUnreachableIndexHandler(t, pypiDataset{})
	if response := requestPypiFile(t, empty, path); response.Code != http.StatusOK ||
		response.Body.String() != "pypi-bytes:Acme-Demo-1.0.0.tar.gz.metadata" {
		t.Fatalf("empty dataset status=%d body=%s", response.Code, response.Body.String())
	}

	_, malicious := newUnreachableIndexHandler(t, pypiDataset{{pkg: "acme-demo", version: "1.0.0"}: "MAL-2026-0007"})
	blocked := requestPypiFile(t, malicious, path)
	if blocked.Code != http.StatusUnavailableForLegalReasons ||
		!strings.Contains(blocked.Body.String(), `"code":"MALICIOUS_BLOCKED"`) ||
		!strings.Contains(blocked.Body.String(), `"package":"acme-demo"`) ||
		!strings.Contains(blocked.Body.String(), `"version":"1.0.0"`) ||
		!strings.Contains(blocked.Body.String(), "MAL-2026-0007") {
		t.Fatalf("malicious reading status=%d body=%s", blocked.Code, blocked.Body.String())
	}

	aged, ageGated := newUnreachableIndexHandler(t, pypiDataset{})
	if err := aged.SetArtifactSigningKey([]byte(strings.Repeat("k", 32)), true); err != nil {
		t.Fatal(err)
	}
	refused := requestPypiFile(t, ageGated, path)
	if refused.Code != http.StatusUnavailableForLegalReasons ||
		!strings.Contains(refused.Body.String(), `"code":"QUARANTINED"`) ||
		!strings.Contains(refused.Body.String(), "minimum-release-age gate") {
		t.Fatalf("release-age status=%d body=%s", refused.Code, refused.Body.String())
	}
}

// Snapshot-only mode is off until an operator activates a snapshot, so a
// file whose index cannot prove it and whose filename yields no reading,
// such as a Windows installer, is served while the blocklist covers PyPI.
// With a snapshot active nothing can show that it is in the snapshot, and
// it is refused.
func TestPypiUnreadableFilenameIsRefusedOnlyInSnapshotOnlyMode(t *testing.T) {
	gin.SetMode(gin.TestMode)
	files := []string{
		"numpy-1.9.2.win32-py2.7.exe",
		"lxml-3.4.4.win-amd64-py2.7.msi",
		"pytz-2006p.tar.bz2",
		"Twisted-Web-0.7.0-py2-none-any.whl",
	}
	_, router, snapshots, database := newUnreachableIndexHandlerWithSnapshots(t, pypiDataset{})
	for _, filename := range files {
		if response := requestPypiFile(t, router, "packages/ab/cd/"+filename); response.Code != http.StatusOK ||
			response.Body.String() != "pypi-bytes:"+filename {
			t.Fatalf("%s without a snapshot: status=%d body=%s", filename, response.Code, response.Body.String())
		}
	}

	if err := database.Create(&db.TamperRecord{
		Key: "pypi/files/pinned", Ecosystem: "pypi", Package: "pinned", Version: "1.0",
		SHA256: strings.Repeat("a", 64), Size: 1,
	}).Error; err != nil {
		t.Fatal(err)
	}
	pinned, err := snapshots.CreateFromCache(context.Background(), "golden", "", "test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := snapshots.Activate(context.Background(), pinned.ID); err != nil {
		t.Fatal(err)
	}
	for _, filename := range files {
		response := requestPypiFile(t, router, "packages/ab/cd/"+filename)
		if response.Code != http.StatusUnavailableForLegalReasons ||
			!strings.Contains(response.Body.String(), `"code":"SNAPSHOT_BLOCKED"`) ||
			!strings.Contains(response.Body.String(), "golden") {
			t.Fatalf("%s in snapshot-only mode: status=%d body=%s", filename, response.Code, response.Body.String())
		}
	}
}

func TestFilenameIdentityCandidates(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		filename string
		want     []adapter.PackageIdentity
	}{
		{"Foo_Bar-1.0.tar.gz", []adapter.PackageIdentity{{Package: "foo-bar", Version: "1.0"}}},
		{"foo-bar-1.0.zip", []adapter.PackageIdentity{{Package: "foo-bar", Version: "1.0"}}},
		// An egg's release is the segment before its Python tag.
		{"foo-1.0-py2.7.egg", []adapter.PackageIdentity{{Package: "foo", Version: "1.0"}}},
		{"foo-1.0rc1.tar.bz2", []adapter.PackageIdentity{{Package: "foo", Version: "1.0rc1"}}},
		{"foo.tar.gz", nil},
		// A wheel comes here only when its name breaks PEP 427. pip installs
		// this one as 1.0.
		{"foo-v1.0-py3-none-any.whl", []adapter.PackageIdentity{{Package: "foo", Version: "1.0"}}},
		{"foo-1.0.whl.txt", nil},
		// Projects, whose pages must not be taken for files.
		{"zc.recipe.egg", nil},
		{"swh.loader.tar", nil},
		// The platform archives of distutils, and every type that pip installs.
		{"foo-1.0.win32-py2.7.exe", []adapter.PackageIdentity{{Package: "foo", Version: "1.0"}}},
		{"foo-1.0.win-amd64-py3.7.msi", []adapter.PackageIdentity{{Package: "foo", Version: "1.0"}}},
		{"foo-1.0.linux-x86_64.tar.gz", []adapter.PackageIdentity{{Package: "foo", Version: "1.0"}}},
		{"foo-1.0.tar.lzma", []adapter.PackageIdentity{{Package: "foo", Version: "1.0"}}},
		{"foo-1.0.tar", []adapter.PackageIdentity{{Package: "foo", Version: "1.0"}}},
		{"foo-1.0.TBZ", []adapter.PackageIdentity{{Package: "foo", Version: "1.0"}}},
	} {
		if got := filenameIdentityCandidates(tc.filename); !slices.Equal(got, tc.want) {
			t.Errorf("filenameIdentityCandidates(%q) = %+v, want %+v", tc.filename, got, tc.want)
		}
	}
}

func TestPypiStrictWheelIdentitySkipsTheIndex(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstreamServer, indexHits := pypiIdentityFixture(t)
	handler, scoped, checker := newIdentityTestHandler(t, upstreamServer.URL)
	handler.SetBlocklistCovered(true)

	response := requestPypiFile(t, scoped, "packages/ab/cd/acme_demo-1.0.0-py3-none-any.whl")
	if response.Code != http.StatusOK {
		t.Fatalf("wheel status=%d body=%s", response.Code, response.Body.String())
	}
	if len(checker.calls) != 1 || checker.calls[0] != (artifactIdentity{pkg: "acme-demo", version: "1.0.0"}) {
		t.Fatalf("gate identities = %+v", checker.calls)
	}
	if got := indexHits.Load(); got != 0 {
		t.Fatalf("index fetches = %d, want 0", got)
	}
}

func TestPypiLegacyArtifactWithoutCoverageKeepsServing(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstreamServer, indexHits := pypiIdentityFixture(t)
	_, scoped, checker := newIdentityTestHandler(t, upstreamServer.URL)

	response := requestPypiFile(t, scoped, "packages/ab/cd/acme-demo-1.0.0.zip")
	if response.Code != http.StatusOK {
		t.Fatalf("uncovered legacy status=%d body=%s", response.Code, response.Body.String())
	}
	if len(checker.calls) != 0 {
		t.Fatalf("gate identities = %+v, want none", checker.calls)
	}
	if got := indexHits.Load(); got != 0 {
		t.Fatalf("index fetches = %d, want 0", got)
	}
}

func TestPypiDatasetBlockStopsLegacyArtifact(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstreamServer, _ := pypiIdentityFixture(t)
	handler, scoped, checker := newIdentityTestHandler(t, upstreamServer.URL)
	handler.SetBlocklistCovered(true)
	checker.block = true

	response := requestPypiFile(t, scoped, "packages/ab/cd/acme-demo-1.0.0.zip")
	if response.Code != http.StatusUnavailableForLegalReasons ||
		!strings.Contains(response.Body.String(), `"code":"MALICIOUS_BLOCKED"`) {
		t.Fatalf("blocked status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestSimpleIndexDeclaresFileShape(t *testing.T) {
	t.Parallel()
	jsonBody := []byte(`{"files":[{"filename":"pkg-1.0.0.zip","url":"https://x/packages/pkg-1.0.0.zip"}]}`)
	declared, err := simpleIndexDeclaresFile(jsonBody, "application/vnd.pypi.simple.v1+json", "pkg-1.0.0.zip")
	if err != nil || !declared {
		t.Fatalf("json declared=%v err=%v", declared, err)
	}
	declared, err = simpleIndexDeclaresFile(jsonBody, "", "pkg-1.0.0.zip")
	if err != nil || !declared {
		t.Fatalf("sniffed json declared=%v err=%v", declared, err)
	}
	htmlBody := []byte(`<a href="../../packages/ab/cd/pkg-1.0.0.tar.gz#sha256=abc">pkg-1.0.0.tar.gz</a>`)
	declared, err = simpleIndexDeclaresFile(htmlBody, "text/html", "pkg-1.0.0.tar.gz")
	if err != nil || !declared {
		t.Fatalf("html declared=%v err=%v", declared, err)
	}
	declared, err = simpleIndexDeclaresFile(htmlBody, "text/html", "other-1.0.0.tar.gz")
	if err != nil || declared {
		t.Fatalf("html other declared=%v err=%v", declared, err)
	}
}

// PEP 658 serves an artifact's core metadata at the artifact URL plus
// ".metadata". The file shares the artifact's identity, so installers that
// read metadata first (pip, uv) keep working while the dataset covers PyPI,
// and a blocked release cannot be read through its metadata either.
func TestPypiCoreMetadataSharesArtifactIdentity(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, tc := range []struct {
		name, path string
		want       artifactIdentity
	}{
		{"wheel", "packages/ab/cd/acme_demo-1.0.0-py3-none-any.whl.metadata", artifactIdentity{pkg: "acme-demo", version: "1.0.0"}},
		{"legacy archive", "packages/ab/cd/acme-demo-1.0.0.zip.metadata", artifactIdentity{pkg: "acme-demo", version: "1.0.0"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstreamServer, _ := pypiIdentityFixture(t)
			handler, scoped, checker := newIdentityTestHandler(t, upstreamServer.URL)
			handler.SetBlocklistCovered(true)

			response := requestPypiFile(t, scoped, tc.path)
			if response.Code != http.StatusOK || response.Body.String() != "pypi-bytes:"+lastPathSegment(tc.path) {
				t.Fatalf("metadata status=%d body=%q", response.Code, response.Body.String())
			}
			if len(checker.calls) != 1 || checker.calls[0] != tc.want {
				t.Fatalf("gate identities = %+v", checker.calls)
			}
			// The gate runs before the cache, so cached metadata stays covered.
			checker.block = true
			if blocked := requestPypiFile(t, scoped, tc.path); blocked.Code != http.StatusUnavailableForLegalReasons ||
				!strings.Contains(blocked.Body.String(), `"code":"MALICIOUS_BLOCKED"`) {
				t.Fatalf("blocked metadata status=%d body=%s", blocked.Code, blocked.Body.String())
			}
		})
	}
}

// After a restart without network, the cached project index still proves a
// legacy artifact's identity, so the cached artifact keeps being served.
func TestPypiLegacyArtifactIdentityComesFromTheCachedIndexOffline(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstreamServer, indexHits := pypiIdentityFixture(t)
	handler, scoped, checker := newIdentityTestHandler(t, upstreamServer.URL)
	handler.SetBlocklistCovered(true)
	const path = "packages/ab/cd/acme-demo-1.0.0.zip"
	if response := requestPypiFile(t, scoped, path); response.Code != http.StatusOK {
		t.Fatalf("online legacy zip status=%d body=%s", response.Code, response.Body.String())
	}

	handler.identityMemo.mu.Lock()
	handler.identityMemo.cache = nil
	handler.identityMemo.mu.Unlock()
	upstreamServer.Close()

	response := requestPypiFile(t, scoped, path)
	if response.Code != http.StatusOK || response.Body.String() != "pypi-bytes:acme-demo-1.0.0.zip" {
		t.Fatalf("offline legacy zip status=%d body=%q", response.Code, response.Body.String())
	}
	if got := indexHits.Load(); got != 1 {
		t.Fatalf("index fetches = %d, want the cached index to answer offline", got)
	}
	if len(checker.calls) != 2 || checker.calls[1] != (artifactIdentity{pkg: "acme-demo", version: "1.0.0"}) {
		t.Fatalf("gate identities = %+v", checker.calls)
	}
}
