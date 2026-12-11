package admin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"depsilo/internal/api/contract"
	"depsilo/internal/cache"
	"depsilo/internal/db"
)

type fakePurger struct {
	ecosystem, pkg string
	result         cache.PackageInvalidationResult
	err            error
	marked         []string
}

func (f *fakePurger) InvalidatePackage(_ context.Context, ecosystem, pkg string) (cache.PackageInvalidationResult, error) {
	f.ecosystem, f.pkg = ecosystem, pkg
	return f.result, f.err
}

func (f *fakePurger) MarkRevalidateParents(keys []string) { f.marked = append(f.marked, keys...) }

func newPurgeTestRouter(t *testing.T, purger *fakePurger) (*gin.Engine, *CacheHandler) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	database, err := db.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	handler := NewCacheHandler(database, nil, 20<<30, 90)
	handler.SetPackagePurger(purger, []string{"pypi", "extra:pytorch"})
	router := gin.New()
	router.POST("/cache/packages/purge", handler.PurgePackage)
	return router, handler
}

func postPurge(router http.Handler, body string) *httptest.ResponseRecorder {
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/cache/packages/purge", strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(recorder, request)
	return recorder
}

// A purge removes one package, asks cascade parents to revalidate its keys,
// and is audited.
func TestCachePurgeRemovesThePackageMarksParentsAndAudits(t *testing.T) {
	purger := &fakePurger{result: cache.PackageInvalidationResult{
		Entries: 2, SafeToRestore: true, Keys: []string{"extra:pytorch/simple/torch/index.html", "extra:pytorch/files/x"},
	}}
	router, handler := newPurgeTestRouter(t, purger)
	recorder := postPurge(router, `{"ecosystem":"extra:pytorch","package":"torch"}`)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var response contract.CachePurgeResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Entries != 2 || !response.SafeToRestore || purger.ecosystem != "extra:pytorch" || purger.pkg != "torch" {
		t.Fatalf("response = %+v, purged %s/%s", response, purger.ecosystem, purger.pkg)
	}
	if len(purger.marked) != 2 {
		t.Fatalf("revalidation marks = %v", purger.marked)
	}
	var audit db.AuditLog
	if err := handler.db.Where("action = ?", "cache_purge").First(&audit).Error; err != nil {
		t.Fatalf("purge was not audited: %v", err)
	}
	if audit.Ecosystem != "extra:pytorch" || audit.PackageName != "torch" || audit.StatusCode != http.StatusOK {
		t.Fatalf("audit = %+v", audit)
	}
}

func TestCachePurgeRejectsUnservedEcosystemsAndBadNames(t *testing.T) {
	purger := &fakePurger{}
	router, _ := newPurgeTestRouter(t, purger)
	for _, body := range []string{
		`{"ecosystem":"maven","package":"x"}`,
		`{"ecosystem":"pypi","package":""}`,
		`{"ecosystem":"pypi","package":"bad\u0000name"}`,
		`{"ecosystem":"pypi","package":"not a pypi name"}`,
		`{"ecosystem":"pypi"`,
	} {
		if recorder := postPurge(router, body); recorder.Code != http.StatusBadRequest {
			t.Fatalf("%s = %d, want 400", body, recorder.Code)
		}
	}
	if purger.pkg != "" {
		t.Fatalf("a rejected request reached the cache: %q", purger.pkg)
	}
	// The refusal of an ecosystem names the ones this instance can purge, so
	// "depsilo flush extra:torch torch" says that the index is extra:pytorch.
	var refusal struct{ Code, Message string }
	recorder := postPurge(router, `{"ecosystem":"extra:torch","package":"torch"}`)
	if err := json.Unmarshal(recorder.Body.Bytes(), &refusal); err != nil {
		t.Fatal(err)
	}
	if recorder.Code != http.StatusBadRequest || refusal.Code != "BAD_REQUEST" ||
		refusal.Message != "ecosystem is not served by this instance; it serves extra:pytorch, pypi" {
		t.Fatalf("unserved ecosystem = %d %+v", recorder.Code, refusal)
	}
}

func TestCachePurgeReportsAnIncompletePurge(t *testing.T) {
	purger := &fakePurger{
		result: cache.PackageInvalidationResult{Entries: 3, Keys: []string{"pypi/files/a", "pypi/files/b", "pypi/simple/six/"}},
		err:    errors.New("storage unavailable"),
	}
	router, _ := newPurgeTestRouter(t, purger)
	recorder := postPurge(router, `{"ecosystem":"pypi","package":"six"}`)
	var response contract.CachePurgeResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if recorder.Code != http.StatusOK || response.SafeToRestore || response.Message != "partially purged" || response.Entries != 3 {
		t.Fatalf("incomplete purge = %d %+v", recorder.Code, response)
	}
	if len(purger.marked) != 3 {
		t.Fatalf("revalidation marks = %v", purger.marked)
	}
}

func TestCachePurgeFailureIsReportedWithoutDetails(t *testing.T) {
	purger := &fakePurger{err: errors.New("database is locked at /secret/path")}
	router, _ := newPurgeTestRouter(t, purger)
	recorder := postPurge(router, `{"ecosystem":"pypi","package":"six"}`)
	if recorder.Code != http.StatusInternalServerError || strings.Contains(recorder.Body.String(), "secret") {
		t.Fatalf("failure = %d %s", recorder.Code, recorder.Body.String())
	}
}
