package server

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"depsilo/internal/api/contract"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/distribution"
	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
)

// seedActiveSet stages, uploads and activates one wheel in the database and
// retained storage the server will open.
func seedActiveSet(t *testing.T, databasePath string, cfg config.DistributionConfig) ([]byte, distribution.Object, string) {
	t.Helper()
	var buf bytes.Buffer
	archive := zip.NewWriter(&buf)
	entry, err := archive.Create("localpkg-1.0.dist-info/METADATA")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.WriteString(entry, "Metadata-Version: 2.1\nName: localpkg\nVersion: 1.0\n")
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(buf.Bytes())
	wheel := distribution.Object{SHA256: hex.EncodeToString(sum[:]), Size: int64(buf.Len()), Kind: "wheel",
		Filename: "localpkg-1.0-py3-none-any.whl", Package: "localpkg", Version: "1.0"}
	manifest, err := json.Marshal(distribution.Manifest{Format: distribution.ManifestFormat, Name: "python", Revision: "v1", Ecosystem: "pypi",
		Target:  distribution.Target{OS: "linux", Architecture: "amd64", PythonVersion: "3.11", PythonABI: "cp311", PipVersion: "24.0", ClientImage: "python@sha256:" + strings.Repeat("1", 64)},
		Objects: []distribution.Object{wheel}})
	if err != nil {
		t.Fatal(err)
	}
	database, err := db.Open("sqlite", databasePath)
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	storage, err := distribution.NewStorage(cfg, config.StorageConfig{}, config.StorageConfig{})
	if err != nil {
		t.Fatal(err)
	}
	store, err := distribution.NewStore(database, storage, distribution.Limits{MaxObjectBytes: cfg.MaxObjectBytes, MaxStorageBytes: cfg.MaxSizeBytes})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	set, err := store.Stage(ctx, manifest, "test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Put(ctx, set.ID, wheel.SHA256, bytes.NewReader(buf.Bytes())); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Activate(ctx, set.ID); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes(), wheel, set.ID
}

// addProject records a project so that its /p/<slug>/ routes resolve.
func addProject(t *testing.T, databasePath, slug string) {
	t.Helper()
	database, err := db.Open("sqlite", databasePath)
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	if err := database.Create(&db.Project{Name: slug, Slug: slug, TokenHash: "unused-" + slug}).Error; err != nil {
		t.Fatal(err)
	}
}

func TestOfflineModeServesActiveSetsWithoutContactingAnyUpstream(t *testing.T) {
	for name, upstreams := range map[string]bool{"with Upstreams configured": true, "without any Upstream": false} {
		t.Run(name, func(t *testing.T) { checkOfflineMode(t, upstreams) })
	}
}

func checkOfflineMode(t *testing.T, withUpstreams bool) {
	gin.SetMode(gin.TestMode)
	var outbound atomic.Int64
	internet := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		outbound.Add(1)
		t.Errorf("isolated instance contacted %s", r.URL.Path)
		http.NotFound(w, r)
	}))
	defer internet.Close()

	dir := t.TempDir()
	if err := os.Chmod(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	databasePath := filepath.Join(dir, "server.db")
	retained := config.DistributionConfig{Enabled: true, MaxSizeBytes: 1 << 22, MaxObjectBytes: 1 << 20,
		Storage: config.StorageConfig{Type: "local", Path: filepath.Join(dir, "retained")}}
	wheelData, wheel, setID := seedActiveSet(t, databasePath, retained)
	addProject(t, databasePath, "app")

	upstreams := ""
	if withUpstreams {
		upstreams = fmt.Sprintf(`
[[pypi.upstreams]]
name = "internet"
url = %[1]q
priority = 1
probe_mode = "active"
probe_interval = "1s"

[[npm.upstreams]]
name = "internet"
url = %[1]q
priority = 1
probe_mode = "active"
probe_interval = "1s"
`, internet.URL)
	}
	configDocument := fmt.Sprintf(`
[server]
host = "127.0.0.1"
port = 0
log_level = "error"

[database]
driver = "sqlite"
dsn = %[1]q

[storage]
type = "local"
path = %[2]q

[distribution]
enabled = true
max_size_bytes = 4194304
max_object_bytes = 1048576

[distribution.storage]
type = "local"
path = %[3]q

[offline]
enabled = true

[access_log]
rollup_enabled = false
backfill_on_start = false

[upstream_updates]
enabled = true
check_interval = "10ms"

[security]
enabled = true
osv_api_url = %[4]q
scan_interval = "10ms"

[supply_chain.blocklist]
enabled = true
mirror_url = %[4]q
sync_interval = "15m"

[auth]
jwt_secret = "integration-test-secret-with-sufficient-length"
token_ttl = "1h"
`, databasePath, filepath.Join(dir, "cache"), retained.Storage.Path, internet.URL) + upstreams
	configPath := filepath.Join(dir, "config.toml")
	if err := os.WriteFile(configPath, []byte(configDocument), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", configPath)
	t.Setenv("DEPSILO_ADMIN_PASSWORD", "integration-Test-password-123")

	ctx, cancel := context.WithCancel(context.Background())
	srv, err := StartServer(ctx, zap.NewAtomicLevel())
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cancel()
		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer shutdownCancel()
		if err := Shutdown(shutdownCtx, srv); err != nil {
			t.Errorf("shutdown server: %v", err)
		}
	})
	get := func(path string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		srv.Handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://depsilo.internal"+path, nil))
		return response
	}

	fileURL := "/pypi/files/_dist/" + setID + "/" + wheel.SHA256 + "/" + wheel.Filename
	if page := get("/pypi/simple/localpkg/"); page.Code != http.StatusOK || !strings.Contains(page.Body.String(), fileURL+"#sha256="+wheel.SHA256) {
		t.Fatalf("active project page: %d %s", page.Code, page.Body.String())
	}
	if file := get(fileURL); file.Code != http.StatusOK || !bytes.Equal(file.Body.Bytes(), wheelData) {
		t.Fatalf("active wheel: %d", file.Code)
	}
	if root := get("/pypi/simple/"); root.Code != http.StatusOK || !strings.Contains(root.Body.String(), "localpkg") {
		t.Fatalf("isolated root index: %d %s", root.Code, root.Body.String())
	}
	if missing := get("/pypi/simple/requests/"); missing.Code != http.StatusNotFound {
		t.Fatalf("uncovered project: %d %s", missing.Code, missing.Body.String())
	}
	// Agents are told what is served, PyPI from the active sets, whatever
	// Upstreams are configured: discovery, its agent prompt (which "depsilo
	// init-agent" writes) and the integration prompt all say isolated mode.
	var catalog contract.DiscoverResponse
	if err := json.Unmarshal(get("/api/v1/discover").Body.Bytes(), &catalog); err != nil {
		t.Fatal(err)
	}
	if !catalog.Offline || len(catalog.Ecosystems) != 1 || catalog.Ecosystems[0].Name != "pypi" {
		t.Fatalf("isolated discovery: offline = %t, ecosystems = %+v", catalog.Offline, catalog.Ecosystems)
	}
	prompt := get("/api/v1/agent-prompt").Body.String()
	for _, expected := range []string{"isolated mode", "http://depsilo.internal/pypi/simple/", "OFFLINE_NO_UPSTREAM"} {
		if !strings.Contains(prompt, expected) {
			t.Fatalf("isolated agent prompt omits %q:\n%s", expected, prompt)
		}
	}
	for _, absent := range []string{"/npm/", "reports no package ecosystems"} {
		if strings.Contains(prompt, absent) {
			t.Fatalf("isolated agent prompt names %q:\n%s", absent, prompt)
		}
	}
	if guide := get("/api/v1/integration-prompt").Body.String(); !strings.Contains(guide, "## This instance runs in isolated mode") {
		t.Fatalf("isolated integration prompt has no isolated-mode section:\n%.600s", guide)
	}
	if page := get("/p/app/pypi/simple/localpkg/"); page.Code != http.StatusOK || !strings.Contains(page.Body.String(), wheel.Filename) {
		t.Fatalf("project-scoped active project page: %d %s", page.Code, page.Body.String())
	}
	// Every other package route says why it cannot serve, whether or not its
	// ecosystem has Upstreams: npm has them in one variant, and nothing else
	// has any. Docker's registry and Hugging Face are not configured either.
	for _, path := range []string{
		"/npm/express", "/npm/express/-/express-4.0.0.tgz",
		"/crates/config.json", "/huggingface/api/models/bert-base-uncased",
		"/v2/", "/v2/library/alpine/manifests/latest",
		"/p/app/npm/express", "/p/app/huggingface/api/models/bert-base-uncased",
	} {
		if other := get(path); other.Code != http.StatusServiceUnavailable || !strings.Contains(other.Body.String(), "OFFLINE_NO_UPSTREAM") {
			t.Fatalf("%s in isolated mode: %d %s", path, other.Code, other.Body.String())
		}
	}
	// Docker clients read the registry's error format, so /v2 carries it too.
	var registryRefusal struct {
		Code   string `json:"code"`
		Errors []struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := json.Unmarshal(get("/v2/library/alpine/manifests/latest").Body.Bytes(), &registryRefusal); err != nil ||
		registryRefusal.Code != "OFFLINE_NO_UPSTREAM" || len(registryRefusal.Errors) != 1 ||
		registryRefusal.Errors[0].Code != "UNAVAILABLE" || !strings.Contains(registryRefusal.Errors[0].Message, "isolated mode") {
		t.Fatalf("isolated /v2 refusal = %+v, %v", registryRefusal, err)
	}
	// An operator cannot start a blocklist download either.
	login := httptest.NewRecorder()
	loginRequest := httptest.NewRequest(http.MethodPost, "http://depsilo.internal/api/v1/auth/login",
		strings.NewReader(`{"username":"admin","password":"integration-Test-password-123"}`))
	loginRequest.Header.Set("Content-Type", "application/json")
	srv.Handler.ServeHTTP(login, loginRequest)
	var session struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(login.Body.Bytes(), &session); err != nil || session.Token == "" {
		t.Fatalf("admin login: %d %s", login.Code, login.Body.String())
	}
	syncResponse := httptest.NewRecorder()
	syncRequest := httptest.NewRequest(http.MethodPost, "http://depsilo.internal/api/v1/admin/blocklist/sync", nil)
	syncRequest.Header.Set("Authorization", "Bearer "+session.Token)
	srv.Handler.ServeHTTP(syncResponse, syncRequest)
	if syncResponse.Code != http.StatusConflict || !strings.Contains(syncResponse.Body.String(), `"code":"OFFLINE"`) {
		t.Fatalf("blocklist sync in isolated mode: %d %s", syncResponse.Code, syncResponse.Body.String())
	}
	// Give every background task several of its configured intervals.
	time.Sleep(2500 * time.Millisecond)
	if n := outbound.Load(); n != 0 {
		t.Fatalf("isolated instance made %d outbound requests", n)
	}
}
