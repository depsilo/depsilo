package cli

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"depsilo/internal/config"
	"depsilo/internal/ecosystem"
)

// flush without arguments runs the LRU cleanup and reports what it freed;
// with an ecosystem and a package it purges that package.
func TestFlushCleansUpOrPurgesOnePackage(t *testing.T) {
	var paths []string
	var purge map[string]string
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/admin/cache/cleanup":
			_, _ = io.WriteString(w, `{"message":"cleanup completed","deleted":3,"reclaimed_bytes":3145728}`)
		case "/api/v1/admin/cache/packages/purge":
			_ = json.NewDecoder(r.Body).Decode(&purge)
			if purge["package"] == "torch" {
				_, _ = io.WriteString(w, `{"message":"partially purged","entries":2,"safe_to_restore":false}`)
				return
			}
			_, _ = io.WriteString(w, `{"message":"purged","entries":4,"safe_to_restore":true}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer service.Close()
	t.Setenv("DEPSILO_URL", service.URL)
	t.Setenv("DEPSILO_TOKEN", "token")

	output, code := captureCLIStdout(t, func() int { return Run("flush", nil) })
	if code != 0 || !strings.Contains(output, "cleanup completed (freed 3 entries, 3 MB)") {
		t.Fatalf("flush = %d %q", code, output)
	}
	output, code = captureCLIStdout(t, func() int { return Run("flush", []string{"pypi", "requests"}) })
	if code != 0 || !strings.Contains(output, "purged pypi requests (4 entries)") {
		t.Fatalf("flush pypi requests = %d %q", code, output)
	}
	if purge["ecosystem"] != "pypi" || purge["package"] != "requests" {
		t.Fatalf("purge body = %v", purge)
	}
	if len(paths) != 2 || paths[0] != "POST /api/v1/admin/cache/cleanup" || paths[1] != "POST /api/v1/admin/cache/packages/purge" {
		t.Fatalf("requests = %v", paths)
	}
	if code := Run("flush", []string{"pypi", "torch"}); code != 1 {
		t.Fatalf("an incomplete purge exited %d, want 1", code)
	}
	if code := Run("flush", []string{"pypi"}); code != 2 {
		t.Fatalf("flush with one argument = %d, want a usage error", code)
	}
}

// A refused purge prints the server's reason, which names what this
// instance can purge, in text and in JSON.
func TestFlushShowsWhyTheServerRefusedAPurge(t *testing.T) {
	const reason = "ecosystem is not served by this instance; it serves extra:pytorch, pypi"
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `{"code":"BAD_REQUEST","message":"`+reason+`"}`)
	}))
	defer service.Close()
	t.Setenv("DEPSILO_URL", service.URL)
	t.Setenv("DEPSILO_TOKEN", "token")

	stdout, stderr, code := captureStdoutStderr(t, func() int { return Run("flush", []string{"extra:torch", "torch"}) })
	if code != 1 || stdout != "" || strings.TrimSpace(stderr) != "Error: "+reason {
		t.Fatalf("flush = %d stdout=%q stderr=%q, want the server's reason", code, stdout, stderr)
	}
	stdout, _, code = captureStdoutStderr(t, func() int { return Run("flush", []string{"extra:torch", "torch", "--json"}) })
	var result struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal([]byte(stdout), &result); err != nil || code != 1 || result.OK || result.Error != reason {
		t.Fatalf("flush --json = %d %q (%v), want the server's reason", code, stdout, err)
	}
}

// Every example in flush's help purges an ecosystem that an instance with
// the default configuration serves: one of the catalog, or "extra:" and the
// name of an extra index. The PyTorch index is named pytorch.
func TestFlushHelpExamplesNamePurgeableEcosystems(t *testing.T) {
	t.Setenv("DEPSILO_CONFIG", filepath.Join(t.TempDir(), "config.toml"))
	t.Setenv("DEPSILO_AUTH_JWT_SECRET", strings.Repeat("s", 40))
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	purgeable := map[string]bool{}
	for _, definition := range ecosystem.StandardUpstreamDefinitions() {
		purgeable[definition.Name] = true
	}
	for _, index := range cfg.ExtraIndexes {
		purgeable["extra:"+index.Name] = true
	}

	output, code := captureCLIStdout(t, func() int { return Run("flush", []string{"--help"}) })
	if code != 0 {
		t.Fatalf("flush --help = %d", code)
	}
	purges := 0
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) != 4 || fields[0] != "depsilo" || fields[1] != "flush" {
			continue
		}
		purges++
		if !purgeable[fields[2]] {
			t.Errorf("help example %q purges %s, which no default instance serves", strings.TrimSpace(line), fields[2])
		}
	}
	if purges == 0 {
		t.Fatalf("flush --help shows no purge example:\n%s", output)
	}
}
