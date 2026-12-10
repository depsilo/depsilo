package cli

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestTrustedHostForPlainHTTP(t *testing.T) {
	tests := []struct {
		name    string
		baseURL string
		want    string
	}{
		{name: "plain HTTP", baseURL: "http://depsilo.local:23333", want: "depsilo.local:23333"},
		{name: "uppercase scheme", baseURL: "HTTP://depsilo.local:23333", want: "depsilo.local:23333"},
		{name: "HTTPS", baseURL: "https://depsilo.example", want: ""},
		{name: "missing scheme", baseURL: "depsilo.local:23333", want: ""},
		{name: "missing host", baseURL: "http://", want: ""},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := trustedHostForPlainHTTP(tt.baseURL); got != tt.want {
				t.Errorf("trustedHostForPlainHTTP(%q) = %q, want %q", tt.baseURL, got, tt.want)
			}
		})
	}
}

func TestStatusReportsPendingInitialSetup(t *testing.T) {
	for _, test := range []struct {
		name        string
		setupStatus string
		wantPending bool
	}{
		{name: "pending", setupStatus: `{"needs_setup":true,"token_required":true}`, wantPending: true},
		{name: "complete", setupStatus: `{"needs_setup":false,"token_required":false}`},
		{name: "endpoint missing"},
	} {
		t.Run(test.name, func(t *testing.T) {
			routes := map[string]string{
				"/health":       `{"status":"healthy","version":"dev","uptime":"1m"}`,
				"/api/v1/stats": `{"service":{"uptime_seconds":60},"upstreams":[]}`,
			}
			if test.setupStatus != "" {
				routes["/api/v1/setup/status"] = test.setupStatus
			}
			service := newFakeDepsilo(t, routes)

			output, exitCode := captureCLIStdout(t, func() int { return Run("status", []string{"--json"}) })
			var report struct {
				OK            bool  `json:"ok"`
				SetupRequired *bool `json:"setup_required"`
			}
			if err := json.Unmarshal([]byte(output), &report); err != nil {
				t.Fatalf("decode status JSON: %v; output=%s", err, output)
			}
			if exitCode != 0 || !report.OK || report.SetupRequired == nil || *report.SetupRequired != test.wantPending {
				t.Fatalf("status --json: exit=%d, want setup_required=%v; output=%s", exitCode, test.wantPending, output)
			}

			text, exitCode := captureCLIStdout(t, func() int { return Run("status", nil) })
			pendingLine := "Admin:   no administrator yet; open " + service.URL + "/admin to create one"
			if exitCode != 0 || strings.Contains(text, pendingLine) != test.wantPending {
				t.Fatalf("status text: exit=%d, pending line present=%v, want %v; output=%s",
					exitCode, strings.Contains(text, pendingLine), test.wantPending, text)
			}
			if strings.Contains(strings.ToLower(text+output), "bootstrap") {
				t.Fatalf("status output names the bootstrap token; text=%s json=%s", text, output)
			}
		})
	}
}

// status marks an Upstream nothing has measured as not checked instead of
// healthy at 100% success, and an isolated instance, which contacts no
// Upstream, lists every one that way under its mode.
func TestStatusSaysWhichUpstreamsAreNotChecked(t *testing.T) {
	const upstreams = `"upstreams":[` +
		`{"name":"official","adapter":"pypi","healthy":true,"avg_latency_ms":45,"success_rate":1,"has_observations":true},` +
		`{"name":"new","adapter":"npm","healthy":true,"avg_latency_ms":0,"success_rate":1,"has_observations":false},` +
		`{"name":"down","adapter":"go","healthy":false,"avg_latency_ms":3000,"success_rate":0.2,"has_observations":true}]`
	line := func(text, name string) string {
		for _, candidate := range strings.Split(text, "\n") {
			if strings.Contains(candidate, "/"+name+" ") {
				return candidate
			}
		}
		t.Fatalf("no line for %s:\n%s", name, text)
		return ""
	}

	newFakeDepsilo(t, map[string]string{
		"/health":       `{"status":"healthy","version":"dev","uptime":"1m"}`,
		"/api/v1/stats": `{"service":{"uptime_seconds":60,"status":"degraded"},` + upstreams + `}`,
	})
	text, exitCode := captureCLIStdout(t, func() int { return Run("status", nil) })
	if exitCode != 0 || !strings.Contains(text, "Upstreams:\n") {
		t.Fatalf("connected status: exit=%d output=%s", exitCode, text)
	}
	for name, want := range map[string][]string{
		"official": {"✓ pypi/official", "45ms", "100% success"},
		"new":      {"· npm/new", "not checked"},
		"down":     {"✗ go/down", "20% success"},
	} {
		got := line(text, name)
		for _, expected := range want {
			if !strings.Contains(got, expected) {
				t.Errorf("%s line %q omits %q", name, got, expected)
			}
		}
	}
	if strings.Contains(line(text, "new"), "success") {
		t.Errorf("an unchecked upstream reports a success rate: %q", line(text, "new"))
	}

	newFakeDepsilo(t, map[string]string{
		"/health":       `{"status":"healthy","version":"dev","uptime":"1m","offline":true}`,
		"/api/v1/stats": `{"service":{"uptime_seconds":60,"status":"healthy","offline":true},` + strings.ReplaceAll(upstreams, `"has_observations":true`, `"has_observations":false`) + `}`,
	})
	text, exitCode = captureCLIStdout(t, func() int { return Run("status", nil) })
	if exitCode != 0 || !strings.Contains(text, "Mode:    isolated") || !strings.Contains(text, "Upstreams (not contacted in isolated mode):\n") {
		t.Fatalf("isolated status: exit=%d output=%s", exitCode, text)
	}
	for _, name := range []string{"official", "new", "down"} {
		if got := line(text, name); !strings.Contains(got, "· ") || !strings.Contains(got, "not checked") {
			t.Errorf("isolated %s line = %q, want not checked", name, got)
		}
	}
	if strings.Contains(text, "✓") || strings.Contains(text, "✗") || strings.Contains(text, "success") {
		t.Errorf("isolated status reports upstream health:\n%s", text)
	}
}
