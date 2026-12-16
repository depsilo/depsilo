package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
)

// A server without Docker registries answers Docker's /v2 routes as it
// answers every other ecosystem it does not serve, 404 ECOSYSTEM_NOT_SERVED
// with how to turn Docker on, and in the registry's error format as well, so
// a Docker client shows the hint. Before, the request fell through to the
// frontend's plain-text "404 not found".
func TestServerWithoutDockerRegistriesAnswersV2NotServed(t *testing.T) {
	gin.SetMode(gin.TestMode)
	directory := t.TempDir()
	configPath := filepath.Join(directory, "config.toml")
	document := fmt.Sprintf(`
[server]
host = "127.0.0.1"
port = 0
log_level = "error"

[database]
driver = "sqlite"
dsn = %q

[storage]
type = "local"
path = %q

[access_log]
rollup_enabled = false
backfill_on_start = false
retention_days = 0
rollup_retention_days = 0

[upstream_updates]
enabled = false

[security]
enabled = false

[supply_chain.blocklist]
enabled = false

[supply_chain.tamper_detection]
enabled = false

[auth]
jwt_secret = "integration-test-secret-with-sufficient-length"
token_ttl = "1h"

[extra_index_presets]
enabled = false

[pypi]
builtin_upstreams = true
`, filepath.Join(directory, "server.db"), filepath.Join(directory, "cache"))
	if err := os.WriteFile(configPath, []byte(document), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"DEPSILO_DOCKER_REGISTRIES", "DEPSILO_DOCKER_DEFAULT_REGISTRY", "DEPSILO_DATABASE_DSN", "DEPSILO_STORAGE_PATH"} {
		t.Setenv(key, "")
	}
	t.Setenv("DEPSILO_CONFIG", configPath)
	t.Setenv("DEPSILO_ADMIN_PASSWORD", "integration-Test-password-123")

	ctx, cancel := context.WithCancel(context.Background())
	server, err := StartServer(ctx, zap.NewAtomicLevel())
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cancel()
		shutdownContext, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer shutdownCancel()
		if err := Shutdown(shutdownContext, server); err != nil {
			t.Errorf("shutdown server: %v", err)
		}
	})

	for _, request := range []struct{ method, path string }{
		{http.MethodGet, "/v2/"},
		{http.MethodHead, "/v2/"},
		{http.MethodGet, "/v2/library/alpine/manifests/latest"},
		{http.MethodPost, "/v2/library/alpine/blobs/uploads/"},
	} {
		recorder := httptest.NewRecorder()
		httpRequest := httptest.NewRequest(request.method, "http://depsilo.internal"+request.path, nil)
		httpRequest.Header.Set("Accept", "application/vnd.docker.distribution.manifest.v2+json")
		server.Handler.ServeHTTP(recorder, httpRequest)
		if recorder.Code != http.StatusNotFound || !strings.HasPrefix(recorder.Header().Get("Content-Type"), "application/json") {
			t.Fatalf("%s %s = %d %q %s", request.method, request.path, recorder.Code, recorder.Header().Get("Content-Type"), recorder.Body.String())
		}
		// A registry answers its ping with this header; a refusal must not.
		if version := recorder.Header().Get("Docker-Distribution-API-Version"); version != "" {
			t.Fatalf("%s %s claims a registry: %q", request.method, request.path, version)
		}
		if request.method == http.MethodHead {
			continue
		}
		var body struct {
			Code    string `json:"code"`
			Message string `json:"message"`
			Errors  []struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"errors"`
		}
		if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
			t.Fatalf("%s %s: %v (%s)", request.method, request.path, err, recorder.Body.String())
		}
		if body.Code != "ECOSYSTEM_NOT_SERVED" || !strings.Contains(body.Message, "Enable Docker Hub") ||
			!strings.Contains(body.Message, "Quick Start") ||
			!strings.Contains(body.Message, "[[docker.registries]]") ||
			len(body.Errors) != 1 || body.Errors[0].Code != "UNSUPPORTED" || body.Errors[0].Message != body.Message {
			t.Fatalf("%s %s body = %s", request.method, request.path, recorder.Body.String())
		}
	}

	// Other ecosystems keep the plain not-served body.
	recorder := httptest.NewRecorder()
	server.Handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "http://depsilo.internal/helm/index.yaml", nil))
	if recorder.Code != http.StatusNotFound || !strings.Contains(recorder.Body.String(), `"code":"ECOSYSTEM_NOT_SERVED"`) ||
		strings.Contains(recorder.Body.String(), `"errors"`) {
		t.Fatalf("helm = %d %s", recorder.Code, recorder.Body.String())
	}
}
