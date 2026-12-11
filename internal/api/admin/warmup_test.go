package admin

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	npmadapter "depsilo/internal/adapter/npm"
	"depsilo/internal/asyncruntime"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/middleware"
	"depsilo/internal/upstream"
)

func TestWarmupMissPersistsNonEmptyBodyBeforeCompleting(t *testing.T) {
	payload := strings.Repeat("<a href=\"https://files.pythonhosted.org/packages/requests-2.32.3.whl\">requests</a>", 2048)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/simple/requests/" {
			t.Errorf("upstream path = %q, want /simple/requests/", r.URL.Path)
		}
		w.Header().Set("Content-Type", "text/html")
		_, _ = io.WriteString(w, payload)
	}))
	defer server.Close()

	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "warmup.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := sqlDB.Close(); err != nil {
			t.Errorf("close warmup test DB: %v", err)
		}
	})

	storage, err := cache.NewLocalStorage(filepath.Join(t.TempDir(), "cache"))
	if err != nil {
		t.Fatal(err)
	}
	pool, err := upstream.NewPoolFromRecords([]db.UpstreamRecord{{
		ID: 1, AdapterType: "pypi", Name: "mock", URL: server.URL,
		Priority: 1, ProbeMode: "passive", ProbeInterval: "30m", Healthy: false,
	}})
	if err != nil {
		t.Fatal(err)
	}
	manager := cache.NewManager(storage, database, cache.NewEventBus(), cache.Options{})
	closeWarmupTestManager(t, manager)
	runner := &captureTaskRunner{}
	handler := NewWarmupHandler(runner, manager, map[string]*upstream.Pool{"pypi": pool}, &config.Config{
		Cache: config.CacheConfig{MetadataTTL: time.Hour},
	}, nil)

	runWarmupThroughHandler(t, handler, runner, "pypi", "requests==2.32.0")

	if calls.Load() != 1 {
		t.Fatalf("upstream calls = %d, want 1", calls.Load())
	}
	key := "pypi/simple/requests/index.html"
	reader, _, err := storage.Get(context.Background(), key)
	if err != nil {
		t.Fatalf("warmup returned before cache storage completed: %v", err)
	}
	got, err := io.ReadAll(reader)
	_ = reader.Close()
	if err != nil {
		t.Fatal(err)
	}
	want, err := rewriteWarmupIndex("pypi", []byte(payload))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(want) {
		t.Fatalf("cached body was not rewritten through the PyPI proxy: got length %d, want %d", len(got), len(want))
	}
	var entry db.CacheEntry
	if err := database.Where("key = ?", key).First(&entry).Error; err != nil {
		t.Fatalf("warmup returned before cache metadata committed: %v", err)
	}
}

func TestWarmupNPMUsesAdapterKeyAndRewritesTarballs(t *testing.T) {
	payload, err := json.Marshal(map[string]any{
		"name": "@scope/widget",
		"versions": map[string]any{
			"1.2.3": map[string]any{
				"dist": map[string]any{"tarball": "https://registry.example/@scope/widget/-/widget-1.2.3.tgz"},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/@scope/widget" {
			t.Errorf("upstream path = %q, want /@scope/widget", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(payload)
	}))
	defer server.Close()

	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "npm-warmup.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	storage, err := cache.NewLocalStorage(filepath.Join(t.TempDir(), "npm-cache"))
	if err != nil {
		t.Fatal(err)
	}
	pool, err := upstream.NewPool([]config.UpstreamConfig{{Name: "mock", URL: server.URL, Priority: 1, ProbeMode: "passive"}})
	if err != nil {
		t.Fatal(err)
	}
	manager := cache.NewManager(storage, database, cache.NewEventBus(), cache.Options{})
	closeWarmupTestManager(t, manager)
	runner := &captureTaskRunner{}
	handler := NewWarmupHandler(runner, manager, map[string]*upstream.Pool{"npm": pool}, &config.Config{Cache: config.CacheConfig{MetadataTTL: time.Hour}}, nil)

	runWarmupThroughHandler(t, handler, runner, "npm", "@scope/widget@1.2.3")

	reader, _, err := storage.Get(context.Background(), npmadapter.ScopedMetadataCacheKey("scope", "widget"))
	if err != nil {
		t.Fatalf("read npm warmup entry: %v", err)
	}
	got, err := io.ReadAll(reader)
	_ = reader.Close()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(got), `"tarball":"depsilo:npm-artifact-reference:v1:`) {
		t.Fatalf("npm tarball reference was not provenance-prepared before caching: %s", got)
	}
	// The copy records the source its tarballs are bound to, so a request
	// refreshes it once that Upstream changes instead of serving tarball URLs
	// that no longer resolve.
	var entry db.CacheEntry
	if err := database.Where("key = ?", npmadapter.ScopedMetadataCacheKey("scope", "widget")).First(&entry).Error; err != nil {
		t.Fatal(err)
	}
	if want := pool.Snapshot()[0].ProvenanceSourceID(); entry.SourceID != want {
		t.Fatalf("warmed packument source = %q, want %q", entry.SourceID, want)
	}
}

// runWarmupThroughHandler starts one warmup through the HTTP handler, runs the
// task it submitted to completion, and requires every package to succeed.
func runWarmupThroughHandler(t *testing.T, handler *WarmupHandler, runner *captureTaskRunner, ecosystem string, packages ...string) {
	t.Helper()
	body, err := json.Marshal(map[string]any{"ecosystem": ecosystem, "packages": packages})
	if err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	ginContext, _ := gin.CreateTestContext(recorder)
	ginContext.Request = httptest.NewRequest(http.MethodPost, "/api/v1/admin/cache/warmup", strings.NewReader(string(body)))
	ginContext.Request.Header.Set("Content-Type", "application/json")
	ginContext.Set(middleware.ContextKeyPrincipal, middleware.Principal{ID: 1, Role: "admin", CanWrite: true})
	handler.Warmup(ginContext)
	if recorder.Code != http.StatusAccepted || runner.task == nil {
		t.Fatalf("warmup status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var accepted struct {
		JobID string `json:"job_id"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &accepted); err != nil {
		t.Fatal(err)
	}

	done := make(chan struct{})
	go func() {
		runner.task(context.Background())
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("warmup did not complete")
	}

	handler.jobsMu.Lock()
	defer handler.jobsMu.Unlock()
	job := handler.jobs[accepted.JobID]
	if job == nil || job.Status != "succeeded" {
		t.Fatalf("warmup job = %#v, want succeeded", job)
	}
}

func closeWarmupTestManager(t *testing.T, manager *cache.Manager) {
	t.Helper()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := manager.Close(ctx); err != nil {
			t.Errorf("close cache manager: %v", err)
		}
	})
}

func TestNormalizeWarmupPackages(t *testing.T) {
	tests := []struct {
		name      string
		ecosystem string
		raw       []string
		want      []string
		wantErr   bool
	}{
		{name: "pypi specifiers and duplicates", ecosystem: "pypi", raw: []string{" Requests>=2 ", "requests==1", "# comment", "-r other.txt"}, want: []string{"Requests"}},
		{name: "npm versions and case-distinct legacy names", ecosystem: "npm", raw: []string{"react@19", "@scope/widget@1.2.3", "REACT", "legacy!pkg"}, want: []string{"react", "@scope/widget", "REACT", "legacy!pkg"}},
		{name: "unsupported ecosystem", ecosystem: "maven", raw: []string{"artifact"}, wantErr: true},
		{name: "invalid scoped npm", ecosystem: "npm", raw: []string{"@scope"}, wantErr: true},
		{name: "path injection", ecosystem: "pypi", raw: []string{"requests?source=other"}, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := normalizeWarmupPackages(tt.ecosystem, tt.raw)
			if (err != nil) != tt.wantErr {
				t.Fatalf("error = %v, wantErr %v", err, tt.wantErr)
			}
			if strings.Join(got, ",") != strings.Join(tt.want, ",") {
				t.Fatalf("packages = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestNormalizeWarmupPackagesEnforcesLimit(t *testing.T) {
	raw := make([]string, maxWarmupPackages+1)
	for index := range raw {
		raw[index] = "package"
	}
	if _, err := normalizeWarmupPackages("pypi", raw); err == nil {
		t.Fatal("oversized warmup list was accepted")
	}
}

type captureTaskRunner struct {
	task      asyncruntime.Task
	submitErr error
	submits   int
}

func (runner *captureTaskRunner) Submit(task asyncruntime.Task) error {
	runner.submits++
	if runner.submitErr != nil {
		return runner.submitErr
	}
	runner.task = task
	return nil
}

func TestWarmupRejectsUnsupportedEcosystemBeforeScheduling(t *testing.T) {
	runner := &captureTaskRunner{}
	handler := NewWarmupHandler(runner, nil, nil, &config.Config{}, nil)
	recorder := httptest.NewRecorder()
	ginContext, _ := gin.CreateTestContext(recorder)
	ginContext.Request = httptest.NewRequest(http.MethodPost, "/api/v1/admin/cache/warmup", strings.NewReader(`{"ecosystem":"maven","packages":["artifact"]}`))
	ginContext.Request.Header.Set("Content-Type", "application/json")

	ginContext.Set(middleware.ContextKeyPrincipal, middleware.Principal{ID: 1, Role: "admin", CanWrite: true})
	handler.Warmup(ginContext)

	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if runner.task != nil {
		t.Fatal("unsupported warmup was scheduled")
	}
}

func TestWarmupReportsUnavailableWhenRuntimeRejects(t *testing.T) {
	runner := &captureTaskRunner{submitErr: asyncruntime.ErrClosed}
	pool, err := upstream.NewPool([]config.UpstreamConfig{{Name: "mock", URL: "https://example.test", ProbeMode: "passive"}})
	if err != nil {
		t.Fatal(err)
	}
	handler := NewWarmupHandler(runner, nil, map[string]*upstream.Pool{"pypi": pool}, &config.Config{}, nil)
	recorder := httptest.NewRecorder()
	ginContext, _ := gin.CreateTestContext(recorder)
	ginContext.Request = httptest.NewRequest(http.MethodPost, "/api/v1/admin/cache/warmup", strings.NewReader(`{"ecosystem":"pypi","packages":["requests"]}`))
	ginContext.Request.Header.Set("Content-Type", "application/json")

	ginContext.Set(middleware.ContextKeyPrincipal, middleware.Principal{ID: 1, Role: "admin", CanWrite: true})
	handler.Warmup(ginContext)

	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if runner.task != nil {
		t.Fatal("rejected warmup retained a task")
	}

	runner.submitErr = nil
	recorder = httptest.NewRecorder()
	ginContext, _ = gin.CreateTestContext(recorder)
	ginContext.Request = httptest.NewRequest(http.MethodPost, "/api/v1/admin/cache/warmup", strings.NewReader(`{"ecosystem":"pypi","packages":["requests"]}`))
	ginContext.Request.Header.Set("Content-Type", "application/json")
	ginContext.Set(middleware.ContextKeyPrincipal, middleware.Principal{ID: 1, Role: "admin", CanWrite: true})
	handler.Warmup(ginContext)
	if recorder.Code != http.StatusAccepted {
		t.Fatalf("retry status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
}

func TestWarmupAllowsOnlyOneInFlightTaskAndReleasesOnCompletion(t *testing.T) {
	runner := &captureTaskRunner{}
	pool, err := upstream.NewPool([]config.UpstreamConfig{{Name: "mock", URL: "https://example.test", ProbeMode: "passive"}})
	if err != nil {
		t.Fatal(err)
	}
	handler := NewWarmupHandler(runner, nil, map[string]*upstream.Pool{"pypi": pool}, &config.Config{}, nil)
	request := func() *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		ginContext, _ := gin.CreateTestContext(recorder)
		ginContext.Request = httptest.NewRequest(http.MethodPost, "/api/v1/admin/cache/warmup", strings.NewReader(`{"ecosystem":"pypi","packages":["requests"]}`))
		ginContext.Request.Header.Set("Content-Type", "application/json")
		ginContext.Set(middleware.ContextKeyPrincipal, middleware.Principal{ID: 1, Role: "admin", CanWrite: true})
		handler.Warmup(ginContext)
		return recorder
	}

	if recorder := request(); recorder.Code != http.StatusAccepted {
		t.Fatalf("first status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	firstTask := runner.task
	if recorder := request(); recorder.Code != http.StatusConflict || !strings.Contains(recorder.Body.String(), "WARMUP_RUNNING") {
		t.Fatalf("concurrent status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if runner.submits != 1 {
		t.Fatalf("runtime submissions = %d, want 1", runner.submits)
	}

	taskContext, cancelTask := context.WithCancel(context.Background())
	cancelTask()
	firstTask(taskContext)
	if recorder := request(); recorder.Code != http.StatusAccepted {
		t.Fatalf("post-completion status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
}

func TestWarmupCancellationSettlesPendingItems(t *testing.T) {
	handler := &WarmupHandler{}
	now := time.Now().UTC()
	job := &warmupJob{
		ID: "cancelled", Status: "cancelling", CreatedAt: now,
		UpdatedAt: now, Items: []warmupItem{{Package: "requests", Status: "queued"}},
	}
	handler.jobsMu.Lock()
	handler.finishWarmupJobLocked(job, "cancelled")
	status, item := job.Status, job.Items[0]
	handler.jobsMu.Unlock()
	if status != "cancelled" || item.Status != "cancelled" || item.Detail == "" {
		t.Fatalf("cancelled job = %#v item=%#v", status, item)
	}
}

func TestWarmupJobRetentionPrunesOnlyOldTerminalJobs(t *testing.T) {
	old := time.Now().UTC().Add(-warmupJobRetention - time.Minute)
	fresh := time.Now().UTC()
	oldJob := &warmupJob{Status: "succeeded", UpdatedAt: old}
	runningJob := &warmupJob{Status: "running", UpdatedAt: old}
	freshJob := &warmupJob{Status: "failed", UpdatedAt: fresh}
	handler := &WarmupHandler{jobs: map[string]*warmupJob{"old": oldJob, "running": runningJob, "fresh": freshJob}}
	handler.jobsMu.Lock()
	handler.pruneWarmupJobs(time.Now().UTC())
	handler.jobsMu.Unlock()
	if _, ok := handler.jobs["old"]; ok {
		t.Fatal("old terminal job was retained")
	}
	if _, ok := handler.jobs["running"]; !ok {
		t.Fatal("running job was pruned")
	}
	if _, ok := handler.jobs["fresh"]; !ok {
		t.Fatal("fresh terminal job was pruned")
	}
}

func TestWarmupTerminalStatusDistinguishesAllFailureFromPartial(t *testing.T) {
	allFailed := &warmupJob{Items: []warmupItem{{Status: "failed"}, {Status: "failed"}}}
	handler := &WarmupHandler{}
	handler.finishWarmupJobLocked(allFailed, "succeeded")
	if allFailed.Status != "failed" {
		t.Fatalf("all failed status = %q, want failed", allFailed.Status)
	}
	partial := &warmupJob{Items: []warmupItem{{Status: "succeeded"}, {Status: "failed"}}}
	handler.finishWarmupJobLocked(partial, "succeeded")
	if partial.Status != "partial" {
		t.Fatalf("partial status = %q, want partial", partial.Status)
	}
}

func TestWarmupPrunesOldestTerminalWhenHistoryIsFull(t *testing.T) {
	jobs := make(map[string]*warmupJob, maxWarmupJobs)
	base := time.Now().UTC().Add(-time.Hour)
	for i := 0; i < maxWarmupJobs; i++ {
		jobs[string(rune('a'+i))] = &warmupJob{Status: "succeeded", UpdatedAt: base.Add(time.Duration(i) * time.Minute)}
	}
	handler := &WarmupHandler{jobs: jobs}
	if !handler.pruneWarmupJobs(time.Now().UTC()) {
		t.Fatal("full terminal history was not pruned")
	}
	if len(handler.jobs) != maxWarmupJobs-1 {
		t.Fatalf("history size = %d, want %d", len(handler.jobs), maxWarmupJobs-1)
	}
	if _, ok := handler.jobs[string(rune('a'))]; ok {
		t.Fatal("oldest terminal job was retained")
	}
}

func TestWarmupHistoryMarksInterruptedJobsAfterRestart(t *testing.T) {
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "warmup-history.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.AutoMigrate(&db.ControlPlaneState{}); err != nil {
		t.Fatal(err)
	}
	if sqlDB, err := database.DB(); err == nil {
		t.Cleanup(func() { _ = sqlDB.Close() })
	}
	handler := NewWarmupHandler(nil, nil, nil, &config.Config{}, database)
	handler.jobs["0123456789abcdef01234567"] = &warmupJob{ID: "0123456789abcdef01234567", Principal: 7, Ecosystem: "pypi", Status: "running", CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(), Items: []warmupItem{{Package: "requests", Status: "queued"}}}
	handler.jobsMu.Lock()
	err = handler.saveHistoryLocked()
	handler.jobsMu.Unlock()
	if err != nil {
		t.Fatalf("persist warmup history: %v", err)
	}
	restarted := NewWarmupHandler(nil, nil, nil, &config.Config{}, database)
	if restarted.historyErr != nil {
		t.Fatalf("load warmup history: %v", restarted.historyErr)
	}
	job, ok := restarted.jobs["0123456789abcdef01234567"]
	if !ok {
		t.Fatal("persisted warmup job was not loaded")
	}
	restarted.jobsMu.Lock()
	status, item := job.Status, job.Items[0]
	restarted.jobsMu.Unlock()
	if status != "interrupted" || item.Status != "interrupted" {
		t.Fatalf("restarted job = %q item=%q", status, item.Status)
	}
}

func TestWarmupHistoryCorruptionFailsClosed(t *testing.T) {
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "warmup-history-corrupt.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.AutoMigrate(&db.ControlPlaneState{}); err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := database.Create(&db.ControlPlaneState{Key: warmupStateKey, Value: "not-json", UpdatedAt: time.Now().UTC()}).Error; err != nil {
		t.Fatal(err)
	}

	handler := NewWarmupHandler(nil, nil, nil, &config.Config{}, database)
	if handler.historyErr == nil {
		t.Fatal("corrupt warmup history was accepted")
	}

	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Params = gin.Params{{Key: "id", Value: "0123456789abcdef01234567"}}
	c.Set(middleware.ContextKeyPrincipal, middleware.Principal{ID: 1, CanWrite: true})
	handler.Status(c)
	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("status code = %d, want %d", recorder.Code, http.StatusServiceUnavailable)
	}
	var response map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response["code"] != "WARMUP_HISTORY_UNAVAILABLE" {
		t.Fatalf("response code = %v", response["code"])
	}
	var state db.ControlPlaneState
	if err := database.First(&state, "key = ?", warmupStateKey).Error; err != nil {
		t.Fatal(err)
	}
	if state.Value != "not-json" {
		t.Fatalf("corrupt history was overwritten with %q", state.Value)
	}
}
