package admin

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"depsilo/internal/api/contract"
	"depsilo/internal/cache"
	"depsilo/internal/db"
	"depsilo/internal/distribution"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func distributionAPIFixture(t *testing.T) (*gin.Engine, *distribution.Store, *gorm.DB, []byte, string) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "catalog.db"))
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := database.DB()
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err = db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	storage, err := cache.NewPrivateLocalStorage(filepath.Join(t.TempDir(), "objects"))
	if err != nil {
		t.Fatal(err)
	}
	store, err := distribution.NewStore(database, storage, distribution.Limits{MaxObjectBytes: 1024, MaxStorageBytes: 2048})
	if err != nil {
		t.Fatal(err)
	}
	h := NewDistributionHandler(store, database)
	router := gin.New()
	router.GET("/sets", h.List)
	router.GET("/sets/:id", h.Get)
	router.POST("/sets", h.Stage)
	router.PUT("/sets/:id/objects/:digest", h.Put)
	router.POST("/sets/:id/verify", h.Verify)
	router.DELETE("/sets/:id", h.Delete)
	router.POST("/prune", h.Prune)
	router.GET("/sets/:id/bundle", h.Export)
	router.POST("/import", h.Import)
	router.POST("/sets/:id/activate", h.Activate)
	router.DELETE("/active/:name", h.Deactivate)
	router.GET("/active", h.Active)
	sum := sha256.Sum256([]byte("wheel"))
	digest := hex.EncodeToString(sum[:])
	raw, err := json.Marshal(distribution.Manifest{Format: distribution.ManifestFormat, Name: "fixture", Revision: "v1", Ecosystem: "pypi",
		Target:  distribution.Target{OS: "linux", Architecture: "amd64", PythonVersion: "3.12.7", PythonABI: "cp312", PipVersion: "24.2", ClientImage: "python@sha256:" + strings.Repeat("a", 64)},
		Objects: []distribution.Object{{SHA256: digest, Size: 5, Kind: "wheel", Filename: "example-1.0-py3-none-any.whl", Package: "example", Version: "1.0"}}})
	if err != nil {
		t.Fatal(err)
	}
	return router, store, database, raw, digest
}

func distributionAPIRequest(router *gin.Engine, method, path string, body []byte) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, bytes.NewReader(body))
	// Exercise streamed uploads without a trustworthy Content-Length.
	if method == http.MethodPut {
		r.ContentLength = -1
		r.TransferEncoding = []string{"chunked"}
	}
	w := httptest.NewRecorder()
	router.ServeHTTP(w, r)
	return w
}

func TestDistributionAPICatalogLifecycle(t *testing.T) {
	router, _, database, raw, digest := distributionAPIFixture(t)
	created := distributionAPIRequest(router, http.MethodPost, "/sets", raw)
	if created.Code != 201 {
		t.Fatalf("stage %d: %s", created.Code, created.Body)
	}
	var set contract.DistributionSet
	if err := json.Unmarshal(created.Body.Bytes(), &set); err != nil {
		t.Fatal(err)
	}
	base := "/sets/" + set.ID
	for i := 0; i < 2; i++ {
		r := distributionAPIRequest(router, http.MethodPost, "/sets", raw)
		if r.Code != 201 || !strings.Contains(r.Body.String(), set.ID) {
			t.Fatalf("repeat stage: %d %s", r.Code, r.Body)
		}
	}
	missing := distributionAPIRequest(router, http.MethodPost, base+"/verify", nil)
	if missing.Code != 200 || !strings.Contains(missing.Body.String(), `"content_status":"incomplete"`) || !strings.Contains(missing.Body.String(), digest) {
		t.Fatalf("missing content: %d %s", missing.Code, missing.Body)
	}
	bad := distributionAPIRequest(router, http.MethodPut, base+"/objects/"+digest, []byte("wheel-extra"))
	if bad.Code != 422 {
		t.Fatalf("oversized object: %d %s", bad.Code, bad.Body)
	}
	for _, tc := range []struct {
		body   string
		reused bool
	}{{"wheel", false}, {"wheel", true}} {
		r := distributionAPIRequest(router, http.MethodPut, base+"/objects/"+digest, []byte(tc.body))
		if r.Code != 200 || !strings.Contains(r.Body.String(), fmt.Sprintf(`"reused":%t`, tc.reused)) {
			t.Fatalf("upload %d %s", r.Code, r.Body)
		}
	}
	verified := distributionAPIRequest(router, http.MethodPost, base+"/verify", nil)
	if verified.Code != 200 || !strings.Contains(verified.Body.String(), `"content_status":"content_verified"`) || !strings.Contains(verified.Body.String(), `"serving":false`) {
		t.Fatalf("verify %d %s", verified.Code, verified.Body)
	}
	listed := distributionAPIRequest(router, http.MethodGet, "/sets?per_page=10000", nil)
	if listed.Code != 200 || strings.Contains(listed.Body.String(), `"manifest"`) || !strings.Contains(listed.Body.String(), `"per_page":20`) {
		t.Fatalf("list %d %s", listed.Code, listed.Body)
	}
	detail := distributionAPIRequest(router, http.MethodGet, base, nil)
	if detail.Code != 200 || !strings.Contains(detail.Body.String(), digest) || detail.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("detail %d %s", detail.Code, detail.Body)
	}
	// Content-verified bytes that are no wheel archive cannot be served.
	if r := distributionAPIRequest(router, http.MethodPost, base+"/activate", nil); r.Code != 422 || !strings.Contains(r.Body.String(), "SET_NOT_SERVABLE") || !strings.Contains(r.Body.String(), "example-1.0-py3-none-any.whl") {
		t.Fatalf("activation of a non-wheel: %d %s", r.Code, r.Body)
	}
	if err := database.Create(&db.DistributionActiveSet{Name: set.Name, SetID: set.ID, ActivatedAt: time.Now().UTC()}).Error; err != nil {
		t.Fatal(err)
	}
	blocked := distributionAPIRequest(router, http.MethodDelete, base, nil)
	if blocked.Code != 409 || !strings.Contains(blocked.Body.String(), "SET_ACTIVE") {
		t.Fatalf("delete active %d %s", blocked.Code, blocked.Body)
	}
	if err := database.Where("set_id = ?", set.ID).Delete(&db.DistributionActiveSet{}).Error; err != nil {
		t.Fatal(err)
	}
	if r := distributionAPIRequest(router, http.MethodDelete, base, nil); r.Code != 204 {
		t.Fatalf("delete %d %s", r.Code, r.Body)
	}
	pruned := distributionAPIRequest(router, http.MethodPost, "/prune", nil)
	if pruned.Code != 200 || !strings.Contains(pruned.Body.String(), `"removed_bytes":5`) {
		t.Fatalf("prune %d %s", pruned.Code, pruned.Body)
	}
	var actions []string
	if err := database.Model(&db.AuditLog{}).Order("id").Pluck("action", &actions).Error; err != nil {
		t.Fatal(err)
	}
	for _, wanted := range []string{"dist_stage", "dist_upload", "dist_verify", "dist_delete", "dist_prune"} {
		if !strings.Contains(strings.Join(actions, ","), wanted) {
			t.Fatalf("missing audit %s in %v", wanted, actions)
		}
	}
}

func TestDistributionAPIBoundedInputAndSanitizedFailures(t *testing.T) {
	router, _, database, _, _ := distributionAPIFixture(t)
	if r := distributionAPIRequest(router, http.MethodPost, "/sets", bytes.Repeat([]byte("x"), distribution.MaxManifestBytes+1)); r.Code != 413 {
		t.Fatalf("oversize manifest %d", r.Code)
	}
	for _, path := range []string{"/sets/not-a-digest", "/sets?page=1000001"} {
		if r := distributionAPIRequest(router, http.MethodGet, path, nil); r.Code != 400 {
			t.Fatalf("invalid path %s: %d", path, r.Code)
		}
	}
	sqlDB, _ := database.DB()
	_ = sqlDB.Close()
	r := distributionAPIRequest(router, http.MethodGet, "/sets", nil)
	if r.Code != 500 || strings.Contains(r.Body.String(), "sql:") || strings.Contains(r.Body.String(), "catalog.db") {
		t.Fatalf("unsafe backend error %d %s", r.Code, r.Body)
	}
}

func TestDistributionAPITransfersSignedBundles(t *testing.T) {
	source, sourceStore, sourceDB, raw, _ := distributionAPIFixture(t)
	target, targetStore, targetDB, _, _ := distributionAPIFixture(t)
	_, signer, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	created := distributionAPIRequest(source, http.MethodPost, "/sets", raw)
	var set contract.DistributionSet
	if err := json.Unmarshal(created.Body.Bytes(), &set); err != nil {
		t.Fatal(err)
	}
	base := "/sets/" + set.ID
	if r := distributionAPIRequest(source, http.MethodGet, base+"/bundle", nil); r.Code != 503 || !strings.Contains(r.Body.String(), "TRANSFER_SIGNING_NOT_CONFIGURED") {
		t.Fatalf("export without signer %d %s", r.Code, r.Body)
	}
	sourceStore.ConfigureTransfer(distribution.TransferKeys{Signer: signer})
	if r := distributionAPIRequest(source, http.MethodGet, base+"/bundle", nil); r.Code != 409 || !strings.Contains(r.Body.String(), "SET_INCOMPLETE") {
		t.Fatalf("export of incomplete set %d %s", r.Code, r.Body)
	}
	distributionAPIRequest(source, http.MethodPut, base+"/objects/"+set.Manifest.Objects[0].SHA256, []byte("wheel"))
	distributionAPIRequest(source, http.MethodPost, base+"/verify", nil)
	exported := distributionAPIRequest(source, http.MethodGet, base+"/bundle", nil)
	if exported.Code != 200 || exported.Header().Get("Content-Type") != "application/x-tar" ||
		exported.Header().Get("Content-Length") != strconv.Itoa(exported.Body.Len()) || exported.Header().Get("X-Depsilo-Set-ID") != set.ID ||
		!strings.Contains(exported.Header().Get("Content-Disposition"), "fixture-v1.depsilo-bundle.tar") {
		t.Fatalf("export %d headers=%v", exported.Code, exported.Header())
	}
	bundle := exported.Body.Bytes()
	var exports int64
	if err := sourceDB.Model(&db.AuditLog{}).Where("action = ? AND version = ?", "dist_export", set.ID).Count(&exports).Error; err != nil || exports != 1 {
		t.Fatalf("export audit count=%d err=%v", exports, err)
	}

	untrusted := distributionAPIRequest(target, http.MethodPost, "/import", bundle)
	if untrusted.Code != 422 || !strings.Contains(untrusted.Body.String(), "UNTRUSTED_SIGNER") || strings.Contains(untrusted.Body.String(), `"import"`) {
		t.Fatalf("untrusted import %d %s", untrusted.Code, untrusted.Body)
	}
	targetStore.ConfigureTransfer(distribution.TransferKeys{Trusted: []ed25519.PublicKey{signer.Public().(ed25519.PublicKey)}})
	if r := distributionAPIRequest(target, http.MethodPost, "/import", []byte("not a bundle")); r.Code != 400 || !strings.Contains(r.Body.String(), "INVALID_BUNDLE") {
		t.Fatalf("malformed import %d %s", r.Code, r.Body)
	}
	truncated := distributionAPIRequest(target, http.MethodPost, "/import", bundle[:len(bundle)-1500])
	if truncated.Code == 200 || !strings.Contains(truncated.Body.String(), `"import"`) || !strings.Contains(truncated.Body.String(), set.ID) {
		t.Fatalf("truncated import should report the signed identity: %d %s", truncated.Code, truncated.Body)
	}
	imported := distributionAPIRequest(target, http.MethodPost, "/import", bundle)
	if imported.Code != 200 || !strings.Contains(imported.Body.String(), `"provenance_status":"preparer_attested"`) || !strings.Contains(imported.Body.String(), `"content_status":"content_verified"`) {
		t.Fatalf("import %d %s", imported.Code, imported.Body)
	}
	var actions []string
	if err := targetDB.Model(&db.AuditLog{}).Order("id").Pluck("action", &actions).Error; err != nil {
		t.Fatal(err)
	}
	counts := map[string]int{}
	for _, action := range actions {
		counts[action]++
	}
	if counts["dist_import"] != 1 || counts["dist_import_failed"] != 1 {
		t.Fatalf("want one successful and one failed import audit, got %v", actions)
	}
	var failed db.AuditLog
	if err := targetDB.Where("action = ?", "dist_import_failed").First(&failed).Error; err != nil || failed.Version != set.ID || failed.StatusCode == 200 {
		t.Fatalf("failed import audit: %+v %v", failed, err)
	}
	if r := distributionAPIRequest(target, http.MethodPost, "/import?activate=yes", bundle); r.Code != 400 {
		t.Fatalf("import with a malformed activate flag: %d %s", r.Code, r.Body)
	}
	// The bundle imports again, but its content-only object is no wheel: the
	// refusal keeps the import result so the set can be inspected.
	refused := distributionAPIRequest(target, http.MethodPost, "/import?activate=true", bundle)
	if refused.Code != 422 || !strings.Contains(refused.Body.String(), "SET_NOT_SERVABLE") || !strings.Contains(refused.Body.String(), `"import"`) || !strings.Contains(refused.Body.String(), `"activated":false`) {
		t.Fatalf("import with a refused activation: %d %s", refused.Code, refused.Body)
	}
}

// apiWheel is a minimal real wheel within the fixture's 1 KiB object limit.
func apiWheel(t *testing.T, project, version string) ([]byte, distribution.Object) {
	t.Helper()
	var buf bytes.Buffer
	archive := zip.NewWriter(&buf)
	entry, err := archive.Create(project + "-" + version + ".dist-info/METADATA")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.WriteString(entry, "Metadata-Version: 2.1\nName: "+project+"\nVersion: "+version+"\nRequires-Python: >=3.9\n")
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(buf.Bytes())
	return buf.Bytes(), distribution.Object{SHA256: hex.EncodeToString(sum[:]), Size: int64(buf.Len()), Kind: "wheel",
		Filename: project + "-" + version + "-py3-none-any.whl", Package: project, Version: version}
}

func TestDistributionAPIActivatesAndDeactivatesSets(t *testing.T) {
	router, _, database, _, _ := distributionAPIFixture(t)
	data, wheel := apiWheel(t, "example", "1.0")
	raw, err := json.Marshal(distribution.Manifest{Format: distribution.ManifestFormat, Name: "fixture", Revision: "v1", Ecosystem: "pypi",
		Target:  distribution.Target{OS: "linux", Architecture: "amd64", PythonVersion: "3.12.7", PythonABI: "cp312", PipVersion: "24.2", ClientImage: "python@sha256:" + strings.Repeat("a", 64)},
		Objects: []distribution.Object{wheel}})
	if err != nil {
		t.Fatal(err)
	}
	created := distributionAPIRequest(router, http.MethodPost, "/sets", raw)
	var set contract.DistributionSet
	if err := json.Unmarshal(created.Body.Bytes(), &set); err != nil {
		t.Fatal(err)
	}
	if r := distributionAPIRequest(router, http.MethodPut, "/sets/"+set.ID+"/objects/"+wheel.SHA256, data); r.Code != 200 {
		t.Fatalf("upload %d %s", r.Code, r.Body)
	}
	activated := distributionAPIRequest(router, http.MethodPost, "/sets/"+set.ID+"/activate", nil)
	if activated.Code != 200 || !strings.Contains(activated.Body.String(), `"serving":true`) {
		t.Fatalf("activate %d %s", activated.Code, activated.Body)
	}
	var active contract.DistributionActiveResponse
	listed := distributionAPIRequest(router, http.MethodGet, "/active", nil)
	if err := json.Unmarshal(listed.Body.Bytes(), &active); err != nil || len(active.Sets) != 1 || active.Sets[0].SetID != set.ID ||
		active.Sets[0].Files != 1 || len(active.Sets[0].Projects) != 1 || active.Sets[0].Projects[0] != "example" {
		t.Fatalf("active sets %s %v", listed.Body, err)
	}
	if r := distributionAPIRequest(router, http.MethodDelete, "/active/fixture", nil); r.Code != 204 {
		t.Fatalf("deactivate %d %s", r.Code, r.Body)
	}
	if r := distributionAPIRequest(router, http.MethodDelete, "/active/fixture", nil); r.Code != 404 {
		t.Fatalf("second deactivate %d %s", r.Code, r.Body)
	}
	if r := distributionAPIRequest(router, http.MethodGet, "/active", nil); r.Code != 200 || r.Body.String() != `{"sets":[]}` {
		t.Fatalf("active after deactivation %d %s", r.Code, r.Body)
	}
	var actions []string
	if err := database.Model(&db.AuditLog{}).Order("id").Pluck("action", &actions).Error; err != nil {
		t.Fatal(err)
	}
	if joined := strings.Join(actions, ","); !strings.Contains(joined, "dist_activate") || !strings.Contains(joined, "dist_deactivate") {
		t.Fatalf("activation audit missing: %v", actions)
	}
}

// failAfterWriter models a client that disconnects after limit body bytes.
type failAfterWriter struct {
	header  http.Header
	limit   int
	written int
}

func (w *failAfterWriter) Header() http.Header { return w.header }
func (w *failAfterWriter) WriteHeader(int)     {}
func (w *failAfterWriter) Write(p []byte) (int, error) {
	if w.written+len(p) > w.limit {
		return 0, errors.New("client disconnected")
	}
	w.written += len(p)
	return len(p), nil
}

func TestDistributionAPIMetersFreeExports(t *testing.T) {
	source, store, database, raw, digest := distributionAPIFixture(t)
	_, signer, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	store.ConfigureTransfer(distribution.TransferKeys{Signer: signer})
	var set contract.DistributionSet
	if err := json.Unmarshal(distributionAPIRequest(source, http.MethodPost, "/sets", raw).Body.Bytes(), &set); err != nil {
		t.Fatal(err)
	}
	distributionAPIRequest(source, http.MethodPut, "/sets/"+set.ID+"/objects/"+digest, []byte("wheel"))
	distributionAPIRequest(source, http.MethodPost, "/sets/"+set.ID+"/verify", nil)
	export, err := store.PrepareExport(context.Background(), set.ID)
	if err != nil {
		t.Fatal(err)
	}
	size, bundlePath := export.Size, "/sets/"+set.ID+"/bundle"

	var pro atomic.Bool
	metered := func(limits distribution.ExportLimits) *gin.Engine {
		quota, err := distribution.NewExportQuota(database, pro.Load, limits)
		if err != nil {
			t.Fatal(err)
		}
		h := NewDistributionHandler(store, database)
		h.SetExportQuota(quota)
		router := gin.New()
		router.GET("/sets/:id/bundle", h.Export)
		router.GET("/usage", h.Usage)
		return router
	}
	type refusal struct {
		Code              string    `json:"code"`
		BundleBytes       int64     `json:"bundle_bytes"`
		BundleLimitBytes  int64     `json:"bundle_limit_bytes"`
		MonthlyLimitBytes int64     `json:"monthly_limit_bytes"`
		UsedBytes         int64     `json:"used_bytes"`
		ResetsAt          time.Time `json:"resets_at"`
		Upgrade           string    `json:"upgrade"`
	}
	refused := func(r *httptest.ResponseRecorder, code string) refusal {
		t.Helper()
		var body refusal
		if r.Code != http.StatusPaymentRequired || r.Header().Get("Content-Type") == "application/x-tar" ||
			json.Unmarshal(r.Body.Bytes(), &body) != nil || body.Code != code || body.Upgrade == "" {
			t.Fatalf("want a %s refusal, got %d %s", code, r.Code, r.Body)
		}
		return body
	}
	usage := func(router *gin.Engine) contract.DistributionExportUsage {
		t.Helper()
		r := distributionAPIRequest(router, http.MethodGet, "/usage", nil)
		var body contract.DistributionExportUsage
		if r.Code != http.StatusOK || json.Unmarshal(r.Body.Bytes(), &body) != nil {
			t.Fatalf("usage %d %s", r.Code, r.Body)
		}
		return body
	}

	// A bundle over the size limit is refused before any byte streams.
	small := metered(distribution.ExportLimits{BundleBytes: size - 1, MonthlyBytes: 4 * size})
	if body := refused(distributionAPIRequest(small, http.MethodGet, bundlePath, nil), "EXPORT_BUNDLE_LIMIT"); body.BundleBytes != size || body.BundleLimitBytes != size-1 {
		t.Fatalf("bundle refusal %+v", body)
	}

	// The month allows two bundles; an interrupted download does not count.
	monthly := 2*size + size/2
	router := metered(distribution.ExportLimits{BundleBytes: size, MonthlyBytes: monthly})
	router.ServeHTTP(&failAfterWriter{header: http.Header{}, limit: int(size / 2)}, httptest.NewRequest(http.MethodGet, bundlePath, nil))
	if got := usage(router); got.Unlimited || got.UsedBytes != 0 || got.BundleLimit != size || got.MonthlyLimit != monthly {
		t.Fatalf("usage after an interrupted export %+v", got)
	}
	for i := range 2 {
		if r := distributionAPIRequest(router, http.MethodGet, bundlePath, nil); r.Code != http.StatusOK || int64(r.Body.Len()) != size {
			t.Fatalf("export %d within the allowance: %d", i+1, r.Code)
		}
	}
	if body := refused(distributionAPIRequest(router, http.MethodGet, bundlePath, nil), "EXPORT_MONTHLY_LIMIT"); body.UsedBytes != 2*size ||
		body.MonthlyLimitBytes != monthly || !body.ResetsAt.After(time.Now()) {
		t.Fatalf("monthly refusal %+v", body)
	}

	// Pro exports are neither limited nor metered.
	pro.Store(true)
	if r := distributionAPIRequest(small, http.MethodGet, bundlePath, nil); r.Code != http.StatusOK {
		t.Fatalf("Pro export %d %s", r.Code, r.Body)
	}
	if got := usage(router); !got.Unlimited || got.BundleLimit != 0 || got.MonthlyLimit != 0 || got.UsedBytes != 2*size {
		t.Fatalf("Pro usage %+v", got)
	}
}
