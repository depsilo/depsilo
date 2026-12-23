package admin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/api/contract"
	"depsilo/internal/cacheindex"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/upstreamupdates"
)

func TestCacheIndexesListsMetadataAndSummarizesByEcosystem(t *testing.T) {
	gin.SetMode(gin.TestMode)
	database, err := db.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	rows := []db.CacheEntry{
		{Key: "pypi/simple/av/index.html", AdapterType: "pypi", CacheKind: db.CacheKindMetadata, PackageName: "av", ETag: `"av-v1"`, ExpiresAt: new(now.Add(time.Hour)), LastAccessed: now, UpdatedAt: now},
		{Key: "npm-exact-v1/react/metadata.json", AdapterType: "npm", CacheKind: db.CacheKindMetadata, PackageName: "react", ExpiresAt: new(now.Add(-time.Hour)), LastAccessed: now, UpdatedAt: now.Add(-time.Minute)},
		{Key: "huggingface/__query__/metadata/hash/api/models/acme/model/tree/main", AdapterType: "huggingface", CacheKind: db.CacheKindMetadata, ExpiresAt: new(now.Add(time.Hour))},
		{Key: "pypi/files/av.whl", AdapterType: "pypi", CacheKind: db.CacheKindArtifact, PackageName: "av", ExpiresAt: new(now.Add(time.Hour)), LastAccessed: now},
	}
	if err := database.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}

	h := NewCacheHandler(database, nil, 1<<30, 90)
	router := gin.New()
	router.GET("/cache/indexes", h.ListIndexes)

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/cache/indexes?page=1&page_size=10", nil)
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var response contract.CacheIndexListResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.Total != 2 || len(response.Items) != 2 || len(response.Summary) != 2 {
		t.Fatalf("response = %+v", response)
	}
	statuses := map[string]string{}
	for _, item := range response.Items {
		statuses[item.PackageName] = string(item.Status)
	}
	if statuses["av"] != "fresh" || statuses["react"] != "stale" {
		t.Fatalf("statuses = %#v", statuses)
	}
	for _, item := range response.Items {
		if item.PackageName == "av" && item.ETag != `"av-v1"` {
			t.Fatalf("av ETag = %q", item.ETag)
		}
	}
}

// The relayed Go checksum database is cached as metadata, but it is
// verification data and no package index: it is neither listed nor counted.
func TestCacheIndexesLeaveOutTheGoChecksumDatabase(t *testing.T) {
	gin.SetMode(gin.TestMode)
	database, err := db.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	rows := []db.CacheEntry{
		{Key: "go/example.com/sumdb/@v/list", AdapterType: "go", CacheKind: db.CacheKindMetadata, PackageName: "example.com/sumdb", ExpiresAt: new(now.Add(time.Hour))},
		// The Go handler matches "sumdb" exactly: this spelling is a module.
		{Key: "go/Sumdb/x/@v/list", AdapterType: "go", CacheKind: db.CacheKindMetadata, PackageName: "Sumdb/x", ExpiresAt: new(now.Add(time.Hour))},
		{Key: "go/sumdb/sum.golang.org/supported", AdapterType: "go", CacheKind: db.CacheKindMetadata, ExpiresAt: new(now.Add(time.Hour))},
		{Key: "go/sumdb/sum.golang.org/latest", AdapterType: "go", CacheKind: db.CacheKindMetadata, ExpiresAt: new(now.Add(-time.Hour))},
		{Key: "go/sumdb/sum.golang.org/lookup/example.com/mod@v1.0.0", AdapterType: "go", CacheKind: db.CacheKindMetadata, ExpiresAt: new(now.Add(time.Hour))},
		{Key: "go/sumdb/sum.golang.org/tile/8/0/x001/234", AdapterType: "go", CacheKind: db.CacheKindMetadata, ExpiresAt: new(now.Add(time.Hour))},
	}
	if err := database.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	h := NewCacheHandler(database, nil, 1<<30, 90)
	router := gin.New()
	router.GET("/cache/indexes", h.ListIndexes)

	for path, want := range map[string]int{
		"/cache/indexes":                   2,
		"/cache/indexes?adapter_type=go":   2,
		"/cache/indexes?status=stale":      0,
		"/cache/indexes?search=sum.golang": 0,
	} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d, body = %s", path, rec.Code, rec.Body.String())
		}
		var response contract.CacheIndexListResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		if response.Total != int64(want) || len(response.Items) != want {
			t.Errorf("%s lists %d of %d entries, want %d: %s", path, len(response.Items), response.Total, want, rec.Body.String())
		}
		for _, item := range response.Items {
			if item.Key != rows[0].Key && item.Key != rows[1].Key {
				t.Errorf("%s lists %q, want only the module version lists", path, item.Key)
			}
		}
		// The summary ignores the filters; the ecosystem counts keep all but
		// the ecosystem one.
		if len(response.Summary) != 1 || response.Summary[0].AdapterType != "go" ||
			response.Summary[0].Total != 2 || response.Summary[0].Fresh != 2 || response.Summary[0].Stale != 0 {
			t.Errorf("%s summary = %+v, want two fresh go indexes", path, response.Summary)
		}
		if want == 0 {
			if len(response.Ecosystems) != 0 {
				t.Errorf("%s ecosystem counts = %+v, want none", path, response.Ecosystems)
			}
		} else if len(response.Ecosystems) != 1 || response.Ecosystems[0].ID != "go" || response.Ecosystems[0].Count != 2 {
			t.Errorf("%s ecosystem counts = %+v, want go: 2", path, response.Ecosystems)
		}
	}
}

func TestCacheIndexesFiltersAndRejectsBadStatus(t *testing.T) {
	gin.SetMode(gin.TestMode)
	database, err := db.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	rows := []db.CacheEntry{
		{Key: "pypi/simple/av/index.html", AdapterType: "pypi", CacheKind: db.CacheKindMetadata, PackageName: "av", ExpiresAt: new(now.Add(time.Hour))},
		{Key: "npm-exact-v1/react/metadata.json", AdapterType: "npm", CacheKind: db.CacheKindMetadata, PackageName: "react", ExpiresAt: new(now.Add(-time.Hour))},
	}
	if err := database.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	h := NewCacheHandler(database, nil, 1<<30, 90)
	router := gin.New()
	router.GET("/cache/indexes", h.ListIndexes)

	for _, path := range []string{
		"/cache/indexes?adapter_type=pypi",
		"/cache/indexes?status=fresh",
		"/cache/indexes?search=av",
	} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d, body = %s", path, rec.Code, rec.Body.String())
		}
		var response contract.CacheIndexListResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		if response.Total != 1 || len(response.Items) != 1 || response.Items[0].PackageName != "av" {
			t.Fatalf("%s response = %+v", path, response)
		}
	}

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/cache/indexes?status=unknown", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("bad status code = %d, body = %s", rec.Code, rec.Body.String())
	}
}

func TestRefreshIndexValidationAndResult(t *testing.T) {
	gin.SetMode(gin.TestMode)
	database, err := db.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	entries := []db.CacheEntry{
		{Key: "pypi/simple/av/index.html", AdapterType: "pypi", CacheKind: db.CacheKindMetadata, PackageName: "av"},
		{Key: "pypi/files/av.whl", AdapterType: "pypi", CacheKind: db.CacheKindArtifact, PackageName: "av"},
		{Key: "go/sumdb/sum.golang.org/latest", AdapterType: "go", CacheKind: db.CacheKindMetadata},
	}
	if err := database.Create(&entries).Error; err != nil {
		t.Fatal(err)
	}

	h := NewCacheHandler(database, nil, 1<<30, 90)
	router := gin.New()
	router.POST("/cache/indexes/:id/refresh", h.RefreshIndex)
	request := func(id string) *httptest.ResponseRecorder {
		t.Helper()
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/cache/indexes/"+id+"/refresh", nil))
		return recorder
	}

	tests := []struct {
		name string
		id   string
		want int
		code string
	}{
		{name: "malformed id", id: "bad", want: http.StatusBadRequest, code: "BAD_REQUEST"},
		{name: "zero id", id: "0", want: http.StatusBadRequest, code: "BAD_REQUEST"},
		{name: "missing entry", id: "99999", want: http.StatusNotFound, code: "NOT_FOUND"},
		{name: "artifact", id: strconv.FormatUint(uint64(entries[1].ID), 10), want: http.StatusUnprocessableEntity, code: "NOT_REFRESHABLE"},
		{name: "callback unavailable", id: strconv.FormatUint(uint64(entries[0].ID), 10), want: http.StatusServiceUnavailable, code: "INDEX_REFRESH_UNAVAILABLE"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			recorder := request(tt.id)
			if recorder.Code != tt.want {
				t.Fatalf("status = %d, want %d; body = %s", recorder.Code, tt.want, recorder.Body.String())
			}
			var body struct {
				Code string `json:"code"`
			}
			if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body.Code != tt.code {
				t.Fatalf("code = %q, want %q; body = %s", body.Code, tt.code, recorder.Body.String())
			}
		})
	}

	refreshErr := errors.New("https://alice:secret@example.test/private?token=hidden")
	h.SetIndexRefresher(func(context.Context, db.CacheEntry) (upstreamupdates.RefreshOutcome, error) {
		return upstreamupdates.RefreshOutcome{}, refreshErr
	}, cacheindex.Routes{})
	recorder := request(strconv.FormatUint(uint64(entries[0].ID), 10))
	if recorder.Code != http.StatusBadGateway {
		t.Fatalf("failed refresh status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var failure struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &failure); err != nil {
		t.Fatal(err)
	}
	if failure.Code != "INDEX_REFRESH_FAILED" || failure.Message != "index refresh failed; inspect server logs" {
		t.Fatalf("failed refresh response = %+v", failure)
	}
	for _, secret := range []string{"alice", "secret", "private", "token", "hidden"} {
		if strings.Contains(recorder.Body.String(), secret) {
			t.Fatalf("failed refresh response disclosed %q: %s", secret, recorder.Body.String())
		}
	}

	var refreshed db.CacheEntry
	h.SetIndexRefresher(func(ctx context.Context, entry db.CacheEntry) (upstreamupdates.RefreshOutcome, error) {
		if ctx == nil {
			t.Fatal("refresh context is nil")
		}
		refreshed = entry
		return upstreamupdates.RefreshOutcome{}, nil
	}, cacheindex.Routes{})
	recorder = request(strconv.FormatUint(uint64(entries[0].ID), 10))
	if recorder.Code != http.StatusOK {
		t.Fatalf("successful refresh status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if refreshed.ID != entries[0].ID || refreshed.Key != entries[0].Key {
		t.Fatalf("refresher entry = %+v, want ID %d key %q", refreshed, entries[0].ID, entries[0].Key)
	}
	var success struct {
		ID      uint   `json:"id"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &success); err != nil {
		t.Fatal(err)
	}
	if success.ID != entries[0].ID || success.Message != "index refreshed" {
		t.Fatalf("successful refresh response = %+v", success)
	}

	// Checksum database data is cached as metadata but is no index: it is
	// refused like an artifact, without reaching the refresher.
	refreshed = db.CacheEntry{}
	recorder = request(strconv.FormatUint(uint64(entries[2].ID), 10))
	if recorder.Code != http.StatusUnprocessableEntity || !strings.Contains(recorder.Body.String(), `"NOT_REFRESHABLE"`) {
		t.Fatalf("checksum database refresh = %d %s, want 422 NOT_REFRESHABLE", recorder.Code, recorder.Body.String())
	}
	if refreshed.ID != 0 {
		t.Fatalf("checksum database entry %q reached the refresher", refreshed.Key)
	}
}

// An index whose route depends on the configuration is refreshable like any
// other; one that names no route is not.
func TestCacheIndexesReportWhichCanBeRefreshed(t *testing.T) {
	gin.SetMode(gin.TestMode)
	database, err := db.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{
		"pypi/simple/av/index.html":                             true,
		"extra:internal/simple/av/index.html":                   true,
		"extra:removed/simple/av/index.html":                    false,
		"docker/dockerhub/tags/library/alpine/list":             true,
		"docker/dockerhub/manifests/library/alpine/3.20":        true,
		"docker/dockerhub/manifests/library/alpine/sha256__abc": false,
		"docker/removed/tags/library/alpine/list":               false,
	}
	for key := range want {
		adapterType, _, _ := strings.Cut(key, "/")
		if err := database.Create(&db.CacheEntry{
			Key: key, AdapterType: adapterType, CacheKind: db.CacheKindMetadata, ExpiresAt: new(time.Now().Add(time.Hour)),
		}).Error; err != nil {
			t.Fatal(err)
		}
	}
	h := NewCacheHandler(database, nil, 1<<30, 90)
	h.SetIndexRefresher(func(context.Context, db.CacheEntry) (upstreamupdates.RefreshOutcome, error) {
		return upstreamupdates.RefreshOutcome{}, nil
	}, cacheindex.Routes{
		ExtraIndexes: []config.ExtraIndexConfig{{Name: "internal", Path: "/internal"}},
		Docker: config.DockerConfig{
			DefaultRegistry: "dockerhub",
			Registries:      []config.RegistryConfig{{Name: "dockerhub", URL: "https://registry-1.docker.io"}},
		},
	})
	router := gin.New()
	router.GET("/cache/indexes", h.ListIndexes)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/cache/indexes?page_size=50", nil))
	var response contract.CacheIndexListResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if len(response.Items) != len(want) {
		t.Fatalf("listed %d indexes, want %d: %s", len(response.Items), len(want), rec.Body.String())
	}
	for _, item := range response.Items {
		if item.RefreshSupported != want[item.Key] {
			t.Errorf("%s refresh_supported = %t, want %t", item.Key, item.RefreshSupported, want[item.Key])
		}
	}
}
