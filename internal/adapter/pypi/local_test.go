package pypi

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/distribution"
)

type localFixture struct {
	store    *distribution.Store
	storage  *cache.LocalStorage
	database *gorm.DB
	origin   *adaptertest.Origin
	router   http.Handler
	set      *distribution.Set
	wheel    distribution.Object
	sidecar  distribution.Object
	wheelRaw []byte
	metaRaw  []byte
}

func testWheel(t *testing.T, project, version, requiresPython string) ([]byte, []byte, distribution.Object, distribution.Object) {
	t.Helper()
	metadata := "Metadata-Version: 2.1\nName: " + project + "\nVersion: " + version + "\nRequires-Python: " + requiresPython + "\n\nbody\n"
	var buf bytes.Buffer
	archive := zip.NewWriter(&buf)
	dist := project + "-" + version
	entry, err := archive.Create(dist + ".dist-info/METADATA")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.WriteString(entry, metadata)
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	object := func(data []byte, kind, filename string) distribution.Object {
		sum := sha256.Sum256(data)
		return distribution.Object{SHA256: hex.EncodeToString(sum[:]), Size: int64(len(data)), Kind: kind, Filename: filename, Package: project, Version: version}
	}
	wheelName := dist + "-py3-none-any.whl"
	return buf.Bytes(), []byte(metadata), object(buf.Bytes(), "wheel", wheelName), object([]byte(metadata), "metadata", wheelName+".metadata")
}

// newLocalFixture activates one set holding the "localpkg" wheel and its
// sidecar, and puts a counting Upstream behind the PyPI route.
func newLocalFixture(t *testing.T, offline bool, scope *adapter.RequestScope) *localFixture {
	t.Helper()
	gin.SetMode(gin.TestMode)
	manager, database, _ := adaptertest.NewManager(t, 72*time.Hour)
	storage, err := cache.NewPrivateLocalStorage(filepath.Join(t.TempDir(), "retained"))
	if err != nil {
		t.Fatal(err)
	}
	store, err := distribution.NewStore(database, storage, distribution.Limits{MaxObjectBytes: 1 << 20, MaxStorageBytes: 1 << 22})
	if err != nil {
		t.Fatal(err)
	}
	f := &localFixture{store: store, storage: storage, database: database, origin: &adaptertest.Origin{Status: http.StatusOK, Body: "<html><body>proxied</body></html>"}}
	f.wheelRaw, f.metaRaw, f.wheel, f.sidecar = testWheel(t, "localpkg", "1.0", ">=3.8")
	manifest, err := json.Marshal(distribution.Manifest{
		Format: distribution.ManifestFormat, Name: "python", Revision: "v1", Ecosystem: "pypi",
		Target:  distribution.Target{OS: "linux", Architecture: "amd64", PythonVersion: "3.11", PythonABI: "cp311", PipVersion: "24.0", ClientImage: "python@sha256:" + strings.Repeat("1", 64)},
		Objects: []distribution.Object{f.wheel, f.sidecar},
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if f.set, err = store.Stage(ctx, manifest, "test"); err != nil {
		t.Fatal(err)
	}
	for _, upload := range []struct {
		object distribution.Object
		data   []byte
	}{{f.wheel, f.wheelRaw}, {f.sidecar, f.metaRaw}} {
		if _, err := store.Put(ctx, f.set.ID, upload.object.SHA256, bytes.NewReader(upload.data)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := store.Activate(ctx, f.set.ID); err != nil {
		t.Fatal(err)
	}
	handler := New(manager, adaptertest.NewPoolSelector(t, f.origin), config.CacheConfig{TTLIndex: time.Hour, TTLBlob: time.Hour}, database)
	handler.SetLocalSets(store, offline)
	router := gin.New()
	handler.Register(router.Group("/pypi"))
	if scope == nil {
		scope = adapter.NewRequestScope(nil, nil, nil, nil)
	}
	f.router = scope.Wrap(router)
	return f
}

func (f *localFixture) get(path, accept string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodGet, path, nil)
	if accept != "" {
		request.Header.Set("Accept", accept)
	}
	response := httptest.NewRecorder()
	f.router.ServeHTTP(response, request)
	return response
}

func (f *localFixture) fileURL() string {
	return "/pypi/files/_dist/" + f.set.ID + "/" + f.wheel.SHA256 + "/" + f.wheel.Filename
}

func TestActiveSetProjectIsServedLocallyAndOthersAreProxied(t *testing.T) {
	f := newLocalFixture(t, false, nil)

	page := f.get("/pypi/simple/LocalPkg/", "")
	body := page.Body.String()
	if page.Code != http.StatusOK || f.origin.Requests() != 0 {
		t.Fatalf("local project page: %d upstream requests=%d %s", page.Code, f.origin.Requests(), body)
	}
	for _, want := range []string{
		`href="http://example.com` + f.fileURL() + `#sha256=` + f.wheel.SHA256 + `"`,
		`data-requires-python="&gt;=3.8"`,
		`data-core-metadata="sha256=` + f.sidecar.SHA256 + `"`,
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("project page lacks %s:\n%s", want, body)
		}
	}

	jsonPage := f.get("/pypi/simple/localpkg/", pep691JSON)
	var decoded struct {
		Name  string `json:"name"`
		Files []struct {
			URL            string            `json:"url"`
			Hashes         map[string]string `json:"hashes"`
			RequiresPython string            `json:"requires-python"`
			CoreMetadata   map[string]string `json:"core-metadata"`
		} `json:"files"`
		Versions []string `json:"versions"`
	}
	if err := json.Unmarshal(jsonPage.Body.Bytes(), &decoded); err != nil || jsonPage.Header().Get("Content-Type") != pep691JSON ||
		decoded.Name != "localpkg" || len(decoded.Files) != 1 || decoded.Files[0].Hashes["sha256"] != f.wheel.SHA256 ||
		decoded.Files[0].RequiresPython != ">=3.8" || decoded.Files[0].CoreMetadata["sha256"] != f.sidecar.SHA256 || len(decoded.Versions) != 1 {
		t.Fatalf("PEP 691 page: %v %s", err, jsonPage.Body.String())
	}

	wheel := f.get(f.fileURL(), "")
	if wheel.Code != http.StatusOK || !bytes.Equal(wheel.Body.Bytes(), f.wheelRaw) {
		t.Fatalf("wheel download: %d", wheel.Code)
	}
	metadata := f.get(f.fileURL()+".metadata", "")
	if metadata.Code != http.StatusOK || !bytes.Equal(metadata.Body.Bytes(), f.metaRaw) {
		t.Fatalf("metadata download: %d %q", metadata.Code, metadata.Body.String())
	}
	if f.origin.Requests() != 0 {
		t.Fatal("serving an active set contacted the Upstream")
	}
	rows := adaptertest.AccessRows(t, f.database)
	delivered := rows[len(rows)-2]
	if !delivered.Hit || delivered.Upstream != "distribution:python@v1" || delivered.PackageName != "localpkg" || delivered.BytesSent != f.wheel.Size {
		t.Fatalf("local wheel delivery access row: %#v", delivered)
	}

	if other := f.get("/pypi/simple/requests/", ""); other.Code != http.StatusOK || f.origin.Requests() != 1 || !strings.Contains(other.Body.String(), "proxied") {
		t.Fatalf("uncovered project was not proxied: %d %s", other.Code, other.Body.String())
	}
}

func TestDeactivatedSetFallsBackToTheProxyAndOldURLsAreRefused(t *testing.T) {
	f := newLocalFixture(t, false, nil)
	if err := f.store.Deactivate(context.Background(), "python"); err != nil {
		t.Fatal(err)
	}
	stale := f.get(f.fileURL(), "")
	if stale.Code != http.StatusNotFound || !strings.Contains(stale.Body.String(), "DISTRIBUTION_SET_INACTIVE") {
		t.Fatalf("stale file URL: %d %s", stale.Code, stale.Body.String())
	}
	if page := f.get("/pypi/simple/localpkg/", ""); page.Code != http.StatusOK || f.origin.Requests() != 1 {
		t.Fatalf("deactivated project was not proxied: %d", page.Code)
	}
	for _, path := range []string{
		"/pypi/files/_dist/" + f.set.ID + "/" + f.wheel.SHA256 + "/other.whl",
		"/pypi/files/_dist/" + f.set.ID + "/" + f.wheel.SHA256,
	} {
		if response := f.get(path, ""); response.Code != http.StatusNotFound {
			t.Fatalf("%s: %d", path, response.Code)
		}
	}
}

func TestOfflineModeNeverReachesTheUpstream(t *testing.T) {
	f := newLocalFixture(t, true, nil)
	root := f.get("/pypi/simple/", "")
	if root.Code != http.StatusOK || !strings.Contains(root.Body.String(), `/pypi/simple/localpkg/"`) {
		t.Fatalf("offline root index: %d %s", root.Code, root.Body.String())
	}
	if rootJSON := f.get("/pypi/simple/", pep691JSON); !strings.Contains(rootJSON.Body.String(), `{"name":"localpkg"}`) {
		t.Fatalf("offline PEP 691 root index: %s", rootJSON.Body.String())
	}
	for _, path := range []string{"/pypi/simple/requests/", "/pypi/files/packages/ab/cd/requests-2.0-py3-none-any.whl"} {
		if response := f.get(path, ""); response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "isolated mode") {
			t.Fatalf("offline %s: %d %s", path, response.Code, response.Body.String())
		}
	}
	if page := f.get("/pypi/simple/localpkg/", ""); page.Code != http.StatusOK {
		t.Fatalf("offline local project: %d", page.Code)
	}
	if f.origin.Requests() != 0 {
		t.Fatalf("offline mode contacted the Upstream %d times", f.origin.Requests())
	}
}

type dependencySetChecker struct {
	kind    string
	allowed bool
}

func (c *dependencySetChecker) Check(context.Context, string, string, string, string) adapter.QuarantineDecision {
	return adapter.QuarantineDecision{Allowed: c.allowed}
}

func (c *dependencySetChecker) CheckWithProvenance(_ context.Context, _, _, _, _ string, provenance adapter.QuarantineProvenance) adapter.QuarantineDecision {
	c.kind = provenance.Kind
	return adapter.QuarantineDecision{Allowed: c.allowed, Code: "MALICIOUS_BLOCKED", Reason: "blocked by test"}
}

func TestActiveSetFilesPassThroughThePolicyGate(t *testing.T) {
	checker := &dependencySetChecker{}
	f := newLocalFixture(t, false, adapter.NewRequestScope(nil, nil, checker, nil))
	for _, path := range []string{f.fileURL(), f.fileURL() + ".metadata"} {
		checker.kind = ""
		if response := f.get(path, ""); response.Code != http.StatusUnavailableForLegalReasons || checker.kind != adapter.ProvenanceKindDependencySet {
			t.Fatalf("%s: %d kind=%q", path, response.Code, checker.kind)
		}
	}
}

func TestCorruptActiveContentIsNeverDeliveredComplete(t *testing.T) {
	f := newLocalFixture(t, false, nil)
	corrupt := bytes.Repeat([]byte("x"), len(f.wheelRaw))
	key := "objects/sha256/" + f.wheel.SHA256[:2] + "/" + f.wheel.SHA256
	if err := f.storage.Put(context.Background(), key, bytes.NewReader(corrupt), int64(len(corrupt)), "application/octet-stream"); err != nil {
		t.Fatal(err)
	}
	response := f.get(f.fileURL(), "")
	if response.Body.Len() >= len(f.wheelRaw) {
		t.Fatalf("corrupt wheel delivered in full (%d bytes)", response.Body.Len())
	}
}
