package cli

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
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
