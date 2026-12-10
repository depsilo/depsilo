package admin

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/api/contract"
	"depsilo/internal/blocklist"
	"depsilo/internal/config"
	"depsilo/internal/db"
)

func blocklistTestStore(t *testing.T) *blocklist.Store {
	t.Helper()
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "blocklist-status.db"))
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	return blocklist.NewStore(database)
}

// seedBlocklistStates records npm as current, pypi as importing, maven as
// failing and go as never activated.
func seedBlocklistStates(t *testing.T, store *blocklist.Store, checkedAt time.Time) {
	t.Helper()
	ctx := context.Background()
	imported := checkedAt.Add(-time.Hour)
	for _, state := range []db.BlocklistFeed{
		{Ecosystem: "npm", ActivatedAt: &imported, ImportedAt: &imported, DataAsOf: &imported, CheckedAt: &checkedAt, Layout: "full", BytesLastRun: 300, BytesTotal: 196_000_000},
		{Ecosystem: "pypi", ActivatedAt: &imported, BulkState: "running", Layout: "full"},
		{Ecosystem: "maven", ActivatedAt: &imported, LastError: "GET Maven/all.zip: dial failed", ErrorKind: "egress_fake_ip", Failures: 2, Layout: "full"},
	} {
		if err := store.SaveFeedState(ctx, state); err != nil {
			t.Fatal(err)
		}
	}
}

func getBlocklistStatus(t *testing.T, handler *BlocklistHandler) contract.BlocklistStatus {
	t.Helper()
	r := gin.New()
	r.GET("/status", handler.Status)
	response := httptest.NewRecorder()
	r.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/status", nil))
	var status contract.BlocklistStatus
	if err := json.Unmarshal(response.Body.Bytes(), &status); err != nil || response.Code != http.StatusOK {
		t.Fatalf("status = %d %s (%v)", response.Code, response.Body.String(), err)
	}
	return status
}

func TestBlocklistStatusReportsEachEcosystemsState(t *testing.T) {
	store := blocklistTestStore(t)
	seedBlocklistStates(t, store, time.Now().UTC())
	status := getBlocklistStatus(t, NewBlocklistHandler(store, nil, "block", false, []string{"npm", "pypi", "maven", "go"}))
	if !status.Enabled || status.Offline || status.Mode != "block" || len(status.Ecosystems) != len(blocklist.SyncedEcosystems()) {
		t.Fatalf("status = %+v", status)
	}
	byName := make(map[string]contract.BlocklistEcosystem)
	for _, ecosystem := range status.Ecosystems {
		byName[ecosystem.Ecosystem] = ecosystem
	}
	for name, want := range map[string]contract.BlocklistEcosystemState{
		"npm":   contract.BlocklistEcosystemStateCurrent,
		"pypi":  contract.BlocklistEcosystemStateImporting,
		"maven": contract.BlocklistEcosystemStateFailing,
		"go":    contract.BlocklistEcosystemStateWaiting,
		"cargo": contract.BlocklistEcosystemStateNotServed,
	} {
		if got := byName[name].State; got != want {
			t.Errorf("%s state = %q, want %q", name, got, want)
		}
	}
	if maven := byName["maven"]; maven.ErrorKind != contract.BlocklistErrorKindEgressFakeIP || maven.LastError == "" {
		t.Errorf("maven = %+v, want the failure and its kind for the hint", maven)
	}
	if npm := byName["npm"]; npm.BytesTotal != 196_000_000 || npm.Layout != contract.BlocklistSourceLayoutFull || npm.ImportedAt == nil {
		t.Errorf("npm = %+v", npm)
	}

	offline := getBlocklistStatus(t, NewBlocklistHandler(store, nil, "warn", true, []string{"pypi"}))
	if !offline.Offline || offline.Mode != "warn" {
		t.Fatalf("offline status = %+v", offline)
	}
	for _, ecosystem := range offline.Ecosystems {
		if ecosystem.State != contract.BlocklistEcosystemStateOffline || ecosystem.NextCheckAt != nil {
			t.Fatalf("offline %s = %+v", ecosystem.Ecosystem, ecosystem)
		}
	}

	disabled := httptest.NewRecorder()
	r := gin.New()
	r.GET("/status", NewBlocklistHandler(nil, nil, "", false, nil).Status)
	r.ServeHTTP(disabled, httptest.NewRequest(http.MethodGet, "/status", nil))
	if disabled.Code != http.StatusOK || strings.TrimSpace(disabled.Body.String()) != `{"enabled":false}` {
		t.Fatalf("disabled status = %d %s", disabled.Code, disabled.Body.String())
	}
}

func TestBlocklistProgressMapsToTheContract(t *testing.T) {
	out := toBlocklistEcosystem(blocklist.EcosystemStatus{
		Ecosystem: "npm", State: blocklist.StateImporting, Layout: "full",
		Progress: &blocklist.Progress{Phase: "archive", Done: 50, Total: 200},
	})
	if out.Progress == nil || out.Progress.Phase != contract.BlocklistImportPhaseArchive || out.Progress.Done != 50 || out.Progress.Total != 200 {
		t.Fatalf("progress = %+v", out.Progress)
	}
	if out := toBlocklistEcosystem(blocklist.EcosystemStatus{Ecosystem: "npm"}); out.Progress != nil {
		t.Fatalf("no progress = %+v", out.Progress)
	}
}

func TestBlocklistTriggerSyncAnswers(t *testing.T) {
	store := blocklistTestStore(t)
	idle := httptest.NewServer(http.NotFoundHandler())
	defer idle.Close()
	syncer, err := blocklist.NewSyncer(store, blocklist.Options{Source: idle.URL, Client: idle.Client(), Served: []string{"npm", "pypi"}})
	if err != nil {
		t.Fatal(err)
	}
	post := func(handler *BlocklistHandler, body string) *httptest.ResponseRecorder {
		r := gin.New()
		r.POST("/sync", handler.TriggerSync)
		request := httptest.NewRequest(http.MethodPost, "/sync", strings.NewReader(body))
		if body != "" {
			request.Header.Set("Content-Type", "application/json")
		}
		response := httptest.NewRecorder()
		r.ServeHTTP(response, request)
		return response
	}
	serving := NewBlocklistHandler(store, syncer, "block", false, []string{"npm", "pypi"})
	for _, test := range []struct {
		name    string
		handler *BlocklistHandler
		body    string
		status  int
		code    string
	}{
		{"every served ecosystem", serving, "", http.StatusAccepted, ""},
		{"one ecosystem with a full check", serving, `{"ecosystem":"pypi","full":true}`, http.StatusAccepted, ""},
		{"a second request coalesces", serving, `{}`, http.StatusAccepted, ""},
		{"an ecosystem without a dataset", serving, `{"ecosystem":"huggingface"}`, http.StatusBadRequest, "UNKNOWN_ECOSYSTEM"},
		{"an unserved ecosystem", serving, `{"ecosystem":"cargo"}`, http.StatusConflict, "NOT_SERVED"},
		{"a malformed body", serving, `{"full":"yes"}`, http.StatusBadRequest, "BAD_REQUEST"},
		{"isolated mode", NewBlocklistHandler(store, nil, "block", true, []string{"pypi"}), "", http.StatusConflict, "OFFLINE"},
		{"no served dataset", NewBlocklistHandler(store, nil, "block", false, nil), "", http.StatusConflict, "NOT_SERVED"},
		{"a disabled blocklist", NewBlocklistHandler(nil, nil, "", false, nil), "", http.StatusConflict, "BLOCKLIST_DISABLED"},
	} {
		response := post(test.handler, test.body)
		if response.Code != test.status || test.code != "" && !strings.Contains(response.Body.String(), `"code":"`+test.code+`"`) {
			t.Errorf("%s: %d %s, want %d %s", test.name, response.Code, response.Body.String(), test.status, test.code)
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		syncer.Start(ctx)
	}()
	cancel()
	<-done
	if response := post(serving, ""); response.Code != http.StatusServiceUnavailable || !strings.Contains(response.Body.String(), "SERVER_SHUTTING_DOWN") {
		t.Fatalf("after shutdown: %d %s", response.Code, response.Body.String())
	}
}

func TestBlocklistCapabilityFactsFollowEachEcosystemsData(t *testing.T) {
	store := blocklistTestStore(t)
	seedBlocklistStates(t, store, time.Now().UTC())
	ctx := context.Background()
	stale := time.Now().UTC().Add(-10 * time.Hour)
	if err := store.SaveFeedState(ctx, db.BlocklistFeed{Ecosystem: "cargo", ActivatedAt: &stale, ImportedAt: &stale, CheckedAt: &stale}); err != nil {
		t.Fatal(err)
	}
	failingAfterImport := time.Now().UTC()
	if err := store.SaveFeedState(ctx, db.BlocklistFeed{Ecosystem: "nuget", ActivatedAt: &failingAfterImport, ImportedAt: &failingAfterImport, CheckedAt: &failingAfterImport, LastError: "timeout"}); err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	r.GET("/capabilities", NewCapabilityHandler(nil, &config.Config{}, nil, []string{"npm", "maven", "go", "cargo", "nuget"}, nil, store, "block", nil).Summary)
	response := httptest.NewRecorder()
	r.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/capabilities", nil))
	var summary contract.CapabilitySummary
	if err := json.Unmarshal(response.Body.Bytes(), &summary); err != nil || response.Code != http.StatusOK {
		t.Fatalf("capabilities = %d %s (%v)", response.Code, response.Body.String(), err)
	}
	facts := make(map[string]contract.CapabilityFact)
	for _, fact := range summary.Capabilities {
		if fact.Name == "malicious_blocklist" {
			facts[fact.Ecosystem] = fact
		}
	}
	for name, want := range map[string]contract.CapabilityDataStatus{
		"npm":   contract.CapabilityDataStatusFresh,
		"maven": contract.CapabilityDataStatusError,
		"go":    contract.CapabilityDataStatusNeverSynced,
		"cargo": contract.CapabilityDataStatusStale,
		"nuget": contract.CapabilityDataStatusStale,
	} {
		if got := facts[name].DataStatus; got != want {
			t.Errorf("%s data status = %q, want %q (%+v)", name, got, want, facts[name])
		}
	}
	if facts["maven"].RecentFailure == "" || facts["npm"].LastSuccessAt == nil {
		t.Errorf("facts = %+v", facts)
	}
}
