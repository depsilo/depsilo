package cli

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"depsilo/internal/version"
)

func TestDoctorFailsWhenServiceIsNotReady(t *testing.T) {
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/health":
			_, _ = io.WriteString(w, `{"status":"healthy","version":"dev","uptime":"1m"}`)
		case "/ready":
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = io.WriteString(w, `{"status":"not_ready","checks":{"database":"ready","storage":"unavailable"}}`)
		case "/api/v1/admin/cache/distribution":
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"code":"unauthorized","message":"authentication required"}`)
		case "/api/v1/stats":
			_, _ = io.WriteString(w, `{"service":{"uptime_seconds":60},"upstreams":[]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer service.Close()

	t.Setenv("DEPSILO_URL", service.URL)
	t.Setenv("DEPSILO_TOKEN", "")

	output, exitCode := captureCLIStdout(t, func() int {
		return Run("doctor", []string{"--json"})
	})
	if exitCode != 1 {
		t.Fatalf("doctor exit code = %d, want 1; output=%s", exitCode, output)
	}

	var report struct {
		OK     bool `json:"ok"`
		Checks []struct {
			Name    string `json:"name"`
			Level   string `json:"level"`
			Message string `json:"message"`
		} `json:"checks"`
	}
	if err := json.Unmarshal([]byte(output), &report); err != nil {
		t.Fatalf("decode doctor JSON: %v; output=%s", err, output)
	}
	if report.OK {
		t.Fatal("doctor reported ok=true for a service whose storage dependency is unavailable")
	}
	for _, check := range report.Checks {
		if check.Name == "Service readiness" {
			if check.Level != "fail" {
				t.Fatalf("readiness level = %q, want fail", check.Level)
			}
			if !strings.Contains(check.Message, "storage=unavailable") {
				t.Fatalf("readiness message = %q, want storage failure detail", check.Message)
			}
			return
		}
	}
	t.Fatal("doctor JSON omitted the Service readiness check")
}

// newFakeDepsilo serves the given JSON bodies with HTTP 200 and answers every
// other path with 404, like a server that predates the endpoint. It points
// DEPSILO_URL at itself and clears the token unless a test sets one later.
func newFakeDepsilo(t *testing.T, routes map[string]string) *httptest.Server {
	t.Helper()
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, ok := routes[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(service.Close)
	t.Setenv("DEPSILO_URL", service.URL)
	t.Setenv("DEPSILO_TOKEN", "")
	t.Setenv("HOME", t.TempDir())
	return service
}

type doctorReport struct {
	OK            bool  `json:"ok"`
	SetupRequired *bool `json:"setup_required"`
	Checks        []struct {
		Name    string `json:"name"`
		Level   string `json:"level"`
		Message string `json:"message"`
		Hint    string `json:"hint"`
	} `json:"checks"`
}

func runDoctorJSON(t *testing.T) (doctorReport, string, int) {
	t.Helper()
	output, exitCode := captureCLIStdout(t, func() int {
		return Run("doctor", []string{"--json"})
	})
	var report doctorReport
	if err := json.Unmarshal([]byte(output), &report); err != nil {
		t.Fatalf("decode doctor JSON: %v; output=%s", err, output)
	}
	if report.SetupRequired == nil {
		t.Fatalf("doctor JSON omitted setup_required; output=%s", output)
	}
	return report, output, exitCode
}

// A cache that never expires versioned artifacts sits just below its LRU
// threshold; doctor warns only once usage passes it by more than five points
// and fails when the cache is full.
func TestDoctorJudgesCacheUsageAgainstTheLRUThreshold(t *testing.T) {
	for _, tc := range []struct {
		usage     float64
		threshold int
		level     string
	}{
		{usage: 89.5, threshold: 90, level: "ok"},
		{usage: 95, threshold: 90, level: "ok"},
		{usage: 95.5, threshold: 90, level: "warn"},
		{usage: 72, threshold: 60, level: "warn"},
		{usage: 100, threshold: 90, level: "fail"},
	} {
		newFakeDepsilo(t, map[string]string{
			"/health":                          `{"status":"healthy","version":"dev","uptime":"1m"}`,
			"/ready":                           `{"status":"ready","checks":{"database":"ready","storage":"ready"}}`,
			"/api/v1/stats":                    `{"service":{"uptime_seconds":60},"upstreams":[]}`,
			"/api/v1/admin/cache/distribution": fmt.Sprintf(`{"total_size":1,"max_size":2,"usage_percent":%g,"lru_threshold_percent":%d}`, tc.usage, tc.threshold),
		})
		report, output, _ := runDoctorJSON(t)
		found := false
		for _, check := range report.Checks {
			if check.Name != "Storage backend" {
				continue
			}
			found = true
			if check.Level != tc.level {
				t.Fatalf("usage %.1f%% with threshold %d%%: level %q, want %q (%s)", tc.usage, tc.threshold, check.Level, tc.level, check.Message)
			}
			if tc.level == "warn" && !strings.Contains(check.Message, "LRU cleanup is not keeping up") {
				t.Fatalf("warning = %q", check.Message)
			}
		}
		if !found {
			t.Fatalf("doctor omitted the storage check: %s", output)
		}
	}
}

// Before first-run setup the package routes already serve; only Admin waits
// for an administrator. doctor notes that without failing.
func TestDoctorNotesAMissingAdministratorWithoutFailing(t *testing.T) {
	service := newFakeDepsilo(t, map[string]string{
		"/health":              `{"status":"healthy","version":"dev","uptime":"1m"}`,
		"/ready":               `{"status":"ready","checks":{"database":"ready","storage":"ready"}}`,
		"/api/v1/stats":        `{"service":{"uptime_seconds":7200},"upstreams":[{"name":"official","ecosystem":"pypi","healthy":true}]}`,
		"/api/v1/setup/status": `{"needs_setup":true,"token_required":true,"listen_port":23333}`,
	})

	report, output, exitCode := runDoctorJSON(t)
	if exitCode != 0 || !report.OK || !*report.SetupRequired {
		t.Fatalf("doctor failed a serving instance that has no administrator yet: exit=%d output=%s", exitCode, output)
	}
	found := false
	for _, check := range report.Checks {
		if check.Name == "Administrator" {
			found = true
			if check.Level != "info" || !strings.Contains(check.Message, "not created") {
				t.Fatalf("administrator check = %+v, want an info note", check)
			}
			if check.Hint != "open "+service.URL+"/admin to create it" {
				t.Fatalf("administrator hint = %q", check.Hint)
			}
		}
	}
	if !found {
		t.Fatalf("doctor JSON omitted the Administrator check; output=%s", output)
	}
	// An agent reading this output is not told how to obtain the token.
	for _, recipe := range []string{"bootstrap", "setup token", "docker", "logs"} {
		if strings.Contains(strings.ToLower(output), recipe) {
			t.Fatalf("doctor output names %q while setup is pending; output=%s", recipe, output)
		}
	}
}

func TestDoctorToleratesMissingOrBrokenSetupStatus(t *testing.T) {
	for name, setupStatus := range map[string]string{
		"endpoint missing": "",
		"setup complete":   `{"needs_setup":false,"token_required":false}`,
		"not JSON":         `<!doctype html><html></html>`,
	} {
		t.Run(name, func(t *testing.T) {
			routes := map[string]string{
				"/health":       `{"status":"healthy","version":"dev","uptime":"1m"}`,
				"/ready":        `{"status":"ready","checks":{"database":"ready","storage":"ready"}}`,
				"/api/v1/stats": `{"service":{"uptime_seconds":7200},"upstreams":[]}`,
			}
			if setupStatus != "" {
				routes["/api/v1/setup/status"] = setupStatus
			}
			newFakeDepsilo(t, routes)

			report, output, exitCode := runDoctorJSON(t)
			if exitCode != 0 || !report.OK || *report.SetupRequired {
				t.Fatalf("doctor failed a server whose setup is not pending: exit=%d output=%s", exitCode, output)
			}
			if !strings.Contains(output, "add upstreams") || !strings.Contains(output, "depsilo activate") {
				t.Fatalf("doctor dropped the upstream or client suggestion although setup is not pending; output=%s", output)
			}
		})
	}
}

// The Status page and "depsilo status" call a healthy upstream degraded once it
// averages a full second. Doctor must draw the line at the same place, or it
// warns about overseas registries that every other surface shows as healthy.
func TestDoctorCallsAnUpstreamSlowAtTheSharedOneSecondLine(t *testing.T) {
	for _, test := range []struct {
		name        string
		latencyMs   int
		wantLevel   string
		wantMessage string
	}{
		{name: "healthy overseas registry", latencyMs: 485, wantLevel: "ok", wantMessage: ""},
		{name: "just under the line", latencyMs: 999, wantLevel: "ok", wantMessage: ""},
		{name: "at the line", latencyMs: 1000, wantLevel: "warn", wantMessage: "1 slow: pypi/official (1000ms)"},
	} {
		t.Run(test.name, func(t *testing.T) {
			newFakeDepsilo(t, map[string]string{
				"/health":              `{"status":"ok"}`,
				"/ready":               `{"status":"ready"}`,
				"/api/v1/setup/status": `{"needs_setup":false,"token_required":false}`,
				"/api/v1/stats": fmt.Sprintf(`{"service":{"uptime_seconds":7200},"upstreams":[`+
					`{"name":"official","adapter":"pypi","healthy":true,"avg_latency_ms":%d,"has_observations":true,"in_use":true},`+
					`{"name":"mirror","adapter":"npm","healthy":true,"avg_latency_ms":40,"has_observations":true}]}`, test.latencyMs),
			})
			report, output, _ := runDoctorJSON(t)
			for _, check := range report.Checks {
				if check.Name != "Upstream health" {
					continue
				}
				if check.Level != test.wantLevel || !strings.Contains(check.Message, test.wantMessage) {
					t.Fatalf("upstream health = %s %q, want %s containing %q", check.Level, check.Message, test.wantLevel, test.wantMessage)
				}
				return
			}
			t.Fatalf("doctor reported no upstream health check; output=%s", output)
		})
	}
}

// A mainland instance cannot reach proxy.golang.org or huggingface.co, which
// stand by beside their mirrors. Doctor fails only an ecosystem that has no
// healthy member, and only members in use can be slow.
func TestDoctorFailsOnlyAnEcosystemWithoutAHealthyUpstream(t *testing.T) {
	for _, test := range []struct {
		name      string
		upstreams string
		wantFail  bool
		want      map[string]string
	}{
		{
			name: "unreachable and slow standbys",
			upstreams: `{"name":"goproxy-cn","adapter":"go","healthy":true,"avg_latency_ms":90,"has_observations":true,"in_use":true},` +
				`{"name":"official","adapter":"go","healthy":false,"has_observations":true},` +
				`{"name":"hf-mirror","adapter":"huggingface","healthy":true,"avg_latency_ms":120,"has_observations":true,"in_use":true},` +
				`{"name":"official","adapter":"huggingface","healthy":true,"avg_latency_ms":4000,"has_observations":true}`,
			want: map[string]string{
				"Upstream health":   "ok",
				"Standby upstreams": "info",
			},
		},
		{
			name: "an ecosystem without a healthy member",
			upstreams: `{"name":"goproxy-cn","adapter":"go","healthy":false,"has_observations":true},` +
				`{"name":"official","adapter":"go","healthy":false,"has_observations":true},` +
				`{"name":"tuna","adapter":"pypi","healthy":true,"avg_latency_ms":90,"has_observations":true,"in_use":true}`,
			wantFail: true,
			want:     map[string]string{"Upstream health": "fail"},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			newFakeDepsilo(t, map[string]string{
				"/health":              `{"status":"healthy","version":"dev","uptime":"1m"}`,
				"/ready":               `{"status":"ready"}`,
				"/api/v1/setup/status": `{"needs_setup":false,"token_required":false}`,
				"/api/v1/stats":        `{"service":{"uptime_seconds":7200},"upstreams":[` + test.upstreams + `]}`,
			})
			report, output, exitCode := runDoctorJSON(t)
			if (exitCode != 0) != test.wantFail || report.OK == test.wantFail {
				t.Fatalf("doctor exit=%d ok=%v, want failing=%v; output=%s", exitCode, report.OK, test.wantFail, output)
			}
			levels := map[string]string{}
			for _, check := range report.Checks {
				levels[check.Name] = check.Level
			}
			for name, level := range test.want {
				if levels[name] != level {
					t.Fatalf("%s = %q, want %q; output=%s", name, levels[name], level, output)
				}
			}
			if test.wantFail && !strings.Contains(output, "no healthy upstream for go") {
				t.Fatalf("doctor does not name the unserved ecosystem; output=%s", output)
			}
		})
	}
}

// An Upstream nothing has measured yet, a new one or a passive one without
// traffic, is neither healthy nor failed: doctor says it is not checked.
func TestDoctorDoesNotCallAnUncheckedUpstreamHealthy(t *testing.T) {
	for _, test := range []struct {
		name        string
		upstreams   string
		wantLevel   string
		wantMessage string
	}{
		{
			name: "one of two checked",
			upstreams: `{"name":"official","adapter":"pypi","healthy":true,"avg_latency_ms":80,"has_observations":true},` +
				`{"name":"passive","adapter":"npm","healthy":true,"avg_latency_ms":0,"has_observations":false}`,
			wantLevel:   "ok",
			wantMessage: "1 healthy, 1 not checked yet",
		},
		{
			name: "none checked",
			upstreams: `{"name":"official","adapter":"pypi","healthy":true,"has_observations":false},` +
				`{"name":"mirror","adapter":"npm","healthy":true,"has_observations":false}`,
			wantLevel:   "info",
			wantMessage: "none of the 2 upstreams checked yet",
		},
		{
			name: "a slow one beside an unchecked one",
			upstreams: `{"name":"official","adapter":"pypi","healthy":true,"avg_latency_ms":1500,"has_observations":true,"in_use":true},` +
				`{"name":"mirror","adapter":"npm","healthy":true,"has_observations":false}`,
			wantLevel:   "warn",
			wantMessage: "0 healthy, 1 slow, 1 not checked yet: pypi/official (1500ms)",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			newFakeDepsilo(t, map[string]string{
				"/health":              `{"status":"healthy","version":"dev","uptime":"1m"}`,
				"/ready":               `{"status":"ready"}`,
				"/api/v1/setup/status": `{"needs_setup":false,"token_required":false}`,
				"/api/v1/stats":        `{"service":{"uptime_seconds":7200},"upstreams":[` + test.upstreams + `]}`,
			})
			report, output, exitCode := runDoctorJSON(t)
			if exitCode != 0 || !report.OK {
				t.Fatalf("doctor failed: exit=%d output=%s", exitCode, output)
			}
			for _, check := range report.Checks {
				if check.Name == "Upstream health" {
					if check.Level != test.wantLevel || check.Message != test.wantMessage {
						t.Fatalf("upstream health = %s %q, want %s %q", check.Level, check.Message, test.wantLevel, test.wantMessage)
					}
					return
				}
			}
			t.Fatalf("doctor reported no upstream health check; output=%s", output)
		})
	}
}

// An isolated instance contacts no Upstream. doctor reports the mode in
// place of the Upstream check, whatever the Upstreams' stored health says.
func TestDoctorReportsIsolatedModeInsteadOfUpstreamHealth(t *testing.T) {
	newFakeDepsilo(t, map[string]string{
		"/health":              `{"status":"healthy","version":"dev","uptime":"1m","offline":true}`,
		"/ready":               `{"status":"ready","checks":{"database":"ready","storage":"ready"}}`,
		"/api/v1/setup/status": `{"needs_setup":false,"token_required":false}`,
		"/api/v1/stats": `{"service":{"uptime_seconds":7200,"status":"healthy","offline":true},"upstreams":[` +
			`{"name":"official","adapter":"pypi","healthy":true,"has_observations":false},` +
			`{"name":"stale","adapter":"npm","healthy":false,"has_observations":false}]}`,
	})
	report, output, exitCode := runDoctorJSON(t)
	if exitCode != 0 || !report.OK {
		t.Fatalf("doctor failed an isolated instance: exit=%d output=%s", exitCode, output)
	}
	found := false
	for _, check := range report.Checks {
		switch check.Name {
		case "Mode":
			found = true
			if check.Level != "info" || !strings.Contains(check.Message, "isolated") || !strings.Contains(check.Message, "activated dependency sets") {
				t.Errorf("mode check = %+v", check)
			}
		case "Upstream health":
			t.Errorf("isolated instance got an upstream check: %+v", check)
		}
	}
	if !found {
		t.Fatalf("doctor reported no mode; output=%s", output)
	}
	if strings.Contains(output, "upstreams healthy") {
		t.Fatalf("doctor called the upstreams of an isolated instance healthy; output=%s", output)
	}
}

func TestDoctorExplainsUpstreamFailures(t *testing.T) {
	const adminToken = "doctor-admin-token"
	const fakeIPUpstream = `{"name":"%s","adapter_type":"pypi","url":"https://pypi.org","healthy":false,` +
		`"last_failure":{"code":"egress_fake_ip","address":"198.18.0.12","range":"198.18.0.0/15"}}`
	adminList := `{"total":5,"items":[` +
		strings.ReplaceAll(fakeIPUpstream, "%s", "pypi-official") + "," +
		strings.ReplaceAll(fakeIPUpstream, "%s", "pypi-mirror") + "," +
		`{"name":"npm-official","adapter_type":"npm","healthy":false,"last_failure":{"code":"timeout"}},` +
		`{"name":"odd","adapter_type":"npm","healthy":false,"last_failure":{"code":"dial 203.0.113.7:443"}},` +
		`{"name":"go-official","adapter_type":"go","healthy":true,"last_failure":null}]}`
	stats := `{"service":{"uptime_seconds":60},"upstreams":[` +
		`{"name":"pypi-official","adapter":"pypi","healthy":false},` +
		`{"name":"pypi-mirror","adapter":"pypi","healthy":false},` +
		`{"name":"npm-official","adapter":"npm","healthy":false},` +
		`{"name":"odd","adapter":"npm","healthy":false},` +
		`{"name":"go-official","adapter":"go","healthy":true}]}`

	for _, test := range []struct {
		name        string
		token       string
		adminList   string
		wantMessage string
		wantHint    []string
		rejectHint  []string
	}{
		{
			name:        "token names the fake-IP case",
			token:       adminToken,
			adminList:   adminList,
			wantMessage: "failure codes: egress_fake_ip x2, other x1, timeout x1",
			// A container operator sets the service's environment rather than
			// a file inside the volume, so both forms are named. Each cause
			// that the code records is named with its remedy.
			wantHint: []string{"egress_fake_ip means DNS answered with fake-IP addresses, as proxy software in fake-IP mode does, " +
				"and Depsilo could not connect to them: nothing carried its connections, [egress] allow_fake_ip is off, " +
				"or the answer mixed fake-IP and other addresses or held a unique-local IPv6 fake-IP address, which Depsilo always refuses. " +
				"Turn on the proxy software's TUN mode, or set upstream_proxy under [egress] in config.toml, " +
				"or DEPSILO_EGRESS_UPSTREAM_PROXY in the service's environment, or check allow_fake_ip; " +
				"for unique-local IPv6 fake-IP addresses, set the proxy software's IPv6 fake-IP range to 2001:2::/48; " +
				"see docs/deployment.md#upstream-network-egress",
				"open /admin/upstreams"},
		},
		{
			name:        "token without a fake-IP failure",
			token:       adminToken,
			adminList:   `{"total":1,"items":[{"name":"npm-official","adapter_type":"npm","healthy":false,"last_failure":{"code":"dns"}}]}`,
			wantMessage: "failure codes: dns x1",
			wantHint:    []string{"open /admin/upstreams or verify network reachability"},
			rejectHint:  []string{"fake-IP", "upstream_proxy", "DEPSILO_EGRESS_UPSTREAM_PROXY"},
		},
		{
			// An upstream can be unhealthy with no failed check on record:
			// an open circuit breaker, or state restored after a restart.
			// The token worked, so the hint must not send the operator to it.
			name:  "token accepted but no failure is recorded",
			token: adminToken,
			adminList: `{"total":2,"items":[{"name":"pypi-official","adapter_type":"pypi","healthy":false,"last_failure":null},` +
				`{"name":"npm-official","adapter_type":"npm","healthy":false}]}`,
			wantHint:   []string{"open /admin/upstreams or verify network reachability", "no failure reason on record"},
			rejectHint: []string{"DEPSILO_TOKEN", "token", "fake-IP"},
		},
		{
			name:      "no token",
			adminList: adminList,
			wantHint: []string{"open /admin/upstreams or verify network reachability",
				"If proxy software in fake-IP mode answers this host's DNS while its TUN mode is off", "docs/deployment.md#upstream-network-egress", "DEPSILO_TOKEN"},
			rejectHint: []string{"egress_fake_ip"},
		},
		{
			name:       "rejected token",
			token:      "expired",
			adminList:  adminList,
			wantHint:   []string{"open /admin/upstreams or verify network reachability", "fake-IP", "docs/deployment.md#upstream-network-egress", "DEPSILO_TOKEN"},
			rejectHint: []string{"egress_fake_ip"},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/health":
					_, _ = io.WriteString(w, `{"status":"healthy","version":"dev","uptime":"1m"}`)
				case "/ready":
					_, _ = io.WriteString(w, `{"status":"ready","checks":{"database":"ready"}}`)
				case "/api/v1/setup/status":
					_, _ = io.WriteString(w, `{"needs_setup":false,"token_required":false}`)
				case "/api/v1/stats":
					_, _ = io.WriteString(w, stats)
				case "/api/v1/admin/upstreams":
					if r.Header.Get("Authorization") != "Bearer "+adminToken {
						w.WriteHeader(http.StatusUnauthorized)
						_, _ = io.WriteString(w, `{"code":"UNAUTHORIZED","message":"authentication required"}`)
						return
					}
					_, _ = io.WriteString(w, test.adminList)
				default:
					http.NotFound(w, r)
				}
			}))
			defer service.Close()
			t.Setenv("DEPSILO_URL", service.URL)
			t.Setenv("DEPSILO_TOKEN", test.token)
			t.Setenv("HOME", t.TempDir())

			report, output, exitCode := runDoctorJSON(t)
			if exitCode != 1 || report.OK {
				t.Fatalf("doctor passed with failed upstreams: exit=%d output=%s", exitCode, output)
			}
			// Codes and counts only: the address and range the Admin API
			// returns, and any free text in the code field, stay out.
			for _, leaked := range []string{"198.18", "203.0.113"} {
				if strings.Contains(output, leaked) {
					t.Fatalf("doctor output contains an address (%s); output=%s", leaked, output)
				}
			}
			for _, check := range report.Checks {
				if check.Name != "Upstream health" {
					continue
				}
				if check.Level != "fail" || !strings.Contains(check.Message, "4/5 failed") {
					t.Fatalf("upstream check = %+v, want 4/5 failed", check)
				}
				if strings.Contains(check.Message, "failure codes") != (test.wantMessage != "") ||
					!strings.Contains(check.Message, test.wantMessage) {
					t.Fatalf("upstream message = %q, want failure-code summary %q", check.Message, test.wantMessage)
				}
				for _, want := range test.wantHint {
					if !strings.Contains(check.Hint, want) {
						t.Fatalf("upstream hint = %q, want it to contain %q", check.Hint, want)
					}
				}
				for _, reject := range test.rejectHint {
					if strings.Contains(check.Hint, reject) {
						t.Fatalf("upstream hint = %q, must not contain %q", check.Hint, reject)
					}
				}
				return
			}
			t.Fatalf("doctor JSON omitted the Upstream health check; output=%s", output)
		})
	}
}

// The operator reads this text, and a script reads the exit code beside it.
// Together the cases print every outcome of the version and hit-rate checks,
// and the requests show when doctor asks the authenticated endpoints.
func TestDoctorPrintsTheReportAndExitsByItsWorstCheck(t *testing.T) {
	const doctorRequests = "/health /api/v1/setup/status /ready /api/v1/admin/cache/distribution /api/v1/stats"
	for _, test := range []struct {
		name         string
		cliVersion   string
		routes       map[string]string
		wantExit     int
		wantRequests string
		want         string
	}{
		{
			name:       "all checks pass",
			cliVersion: "0.16.0",
			routes: map[string]string{
				"/health":                          `{"status":"healthy","version":"0.16.0","uptime":"3h"}`,
				"/ready":                           `{"status":"ready","checks":{"storage":"ready","database":"ready"}}`,
				"/api/v1/admin/cache/distribution": `{"total_size":1073741824,"max_size":2147483648,"usage_percent":50}`,
				"/api/v1/stats": `{"service":{"uptime_seconds":10800},"today":{"total_requests":10,"hit_rate":0.625},"upstreams":[` +
					`{"name":"official","adapter":"pypi","healthy":true,"has_observations":true,"in_use":true}]}`,
			},
			wantRequests: doctorRequests,
			want: `
Depsilo Doctor

[ OK ]  Service reachable       http://depsilo
[ OK ]  Service status          healthy, uptime 3h
[ OK ]  Service readiness       ready (database=ready, storage=ready)
[ OK ]  Version match           CLI and server both at 0.16.0
[ OK ]  Storage backend         1.0 GB / 2.0 GB used (50.0%)
[ OK ]  Upstream health         all 1 upstreams healthy
[ OK ]  Cache hit rate          62.5% today

Summary: 7 ok · 0 warning · 0 failed · 0 info
`,
		},
		{
			name:       "warnings only",
			cliVersion: "0.16.0",
			routes: map[string]string{
				"/health":                          `{"status":"degraded","version":"0.15.0","uptime":"3h"}`,
				"/ready":                           `{"checks":{"database":"ready"},"status":"ready"}`,
				"/api/v1/admin/cache/distribution": `{"total_size":96,"max_size":100,"usage_percent":96}`,
				"/api/v1/stats": `{"service":{"uptime_seconds":3600},"today":{"total_requests":10,"hit_rate":0.299},"upstreams":[` +
					`{"name":"official","adapter":"pypi","healthy":true,"avg_latency_ms":1200,"has_observations":true,"in_use":true},` +
					`{"name":"standby","adapter":"pypi","healthy":false,"has_observations":true}]}`,
			},
			wantRequests: doctorRequests,
			want: `
Depsilo Doctor

[ OK ]  Service reachable       http://depsilo
[WARN]  Service status          degraded
[ OK ]  Service readiness       ready (database=ready)
[WARN]  Version match           CLI 0.16.0 vs server 0.15.0
[WARN]  Storage backend         96 B / 100 B used (96.0%, cleanup threshold 90%): LRU cleanup is not keeping up
[INFO]  Standby upstreams       1 unreachable, every ecosystem still has a healthy upstream: pypi/standby
[WARN]  Upstream health         0 healthy, 1 slow: pypi/official (1200ms)
[WARN]  Cache hit rate          29.9% (below 30%)

Summary: 2 ok · 5 warning · 0 failed · 1 info

Suggestions:
  · Service status: check server logs (journalctl -u depsilo or docker logs)
  · Version match: rebuild or reinstall so both sides match
  · Storage backend: depsilo flush, free disk space, or set a larger fixed cache.max_size_gb in config.toml (0 sizes the cache from free space)
  · Cache hit rate: pre-fetch popular packages: depsilo warmup <eco> <pkg>...
`,
		},
		{
			name:       "failures",
			cliVersion: "dev",
			routes: map[string]string{
				"/health":                          `{"status":"unhealthy","version":"0.16.0","uptime":"3h"}`,
				"/ready":                           `{}`,
				"/api/v1/setup/status":             `{"needs_setup":true}`,
				"/api/v1/admin/cache/distribution": `{"total_size":100,"max_size":100,"usage_percent":100}`,
				"/api/v1/stats": `{"service":{"uptime_seconds":7200},"today":{"total_requests":0},"upstreams":[` +
					`{"name":"official","adapter":"pypi","healthy":false}]}`,
				"/api/v1/admin/upstreams": `{"items":[{"healthy":false,"last_failure":{"code":"dns"}}]}`,
			},
			wantExit:     1,
			wantRequests: doctorRequests + " /api/v1/admin/upstreams",
			want: `
Depsilo Doctor

[ OK ]  Service reachable       http://depsilo
[INFO]  Administrator           not created yet; package routes work, Admin needs one
[FAIL]  Service status          unhealthy
[FAIL]  Service readiness       HTTP 200
[INFO]  Version match           CLI dev, server 0.16.0 (dev build)
[FAIL]  Storage backend         100 B / 100 B used (100.0%, full)
[FAIL]  Upstream health         no healthy upstream for pypi; 1/1 failed: pypi/official; failure codes: dns x1
[INFO]  Cache hit rate          no traffic today

Summary: 1 ok · 0 warning · 4 failed · 3 info

Suggestions:
  · Administrator: open http://depsilo/admin to create it
  · Service status: check server logs (journalctl -u depsilo or docker logs)
  · Service readiness: check database and storage availability in the server logs
  · Storage backend: depsilo flush, free disk space, or set a larger fixed cache.max_size_gb in config.toml (0 sizes the cache from free space)
  · Upstream health: open /admin/upstreams or verify network reachability
  · Cache hit rate: configure a client: depsilo activate
`,
		},
		{
			name:       "isolated server without a status or a version",
			cliVersion: "0.16.0",
			routes: map[string]string{
				"/health":       `{"offline":true}`,
				"/ready":        `{"status":"ready"}`,
				"/api/v1/stats": `{"service":{"uptime_seconds":7200},"today":{"total_requests":10,"hit_rate":0.3}}`,
			},
			wantRequests: doctorRequests,
			want: `
Depsilo Doctor

[ OK ]  Service reachable       http://depsilo
[INFO]  Mode                    isolated (offline.enabled): serves only the projects of the activated dependency sets on /pypi/simple/; Upstreams are not contacted
[WARN]  Service status          unknown (no status field in /health response)
[ OK ]  Service readiness       ready
[INFO]  Version match           CLI 0.16.0, server  (dev build)
[INFO]  Storage backend         admin API requires auth (set DEPSILO_TOKEN to inspect)
[INFO]  Cache hit rate          30.0% (modest)

Summary: 2 ok · 1 warning · 0 failed · 4 info
`,
		},
		{
			name:       "public stats missing",
			cliVersion: "0.16.0",
			routes: map[string]string{
				"/health": `{"status":"healthy","version":"0.16.0","uptime":"1m"}`,
				"/ready":  `{"status":"ready"}`,
			},
			wantRequests: doctorRequests,
			want: `
Depsilo Doctor

[ OK ]  Service reachable       http://depsilo
[ OK ]  Service status          healthy, uptime 1m
[ OK ]  Service readiness       ready
[ OK ]  Version match           CLI and server both at 0.16.0
[INFO]  Storage backend         admin API requires auth (set DEPSILO_TOKEN to inspect)
[INFO]  Upstream health         public stats endpoint unreachable

Summary: 4 ok · 0 warning · 0 failed · 2 info
`,
		},
		{
			name:         "service unreachable",
			cliVersion:   "0.16.0",
			wantExit:     1,
			wantRequests: "/health",
			want: `
Depsilo Doctor

[FAIL]  Service reachable       HTTP 404

Summary: 0 ok · 0 warning · 1 failed · 0 info

Suggestions:
  · Service reachable: start the server: depsilo serve  (or: depsilo start --daemon)
`,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			var requests []string
			service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests = append(requests, r.URL.Path)
				body, ok := test.routes[r.URL.Path]
				if !ok {
					http.NotFound(w, r)
					return
				}
				_, _ = io.WriteString(w, body)
			}))
			defer service.Close()
			t.Setenv("DEPSILO_URL", service.URL)
			t.Setenv("DEPSILO_TOKEN", "doctor-admin-token")
			original := version.Version
			version.Version = test.cliVersion
			defer func() { version.Version = original }()

			output, exitCode := captureCLIStdout(t, func() int { return Run("doctor", nil) })
			output = strings.ReplaceAll(output, service.URL, "http://depsilo")
			if exitCode != test.wantExit {
				t.Errorf("exit code = %d, want %d", exitCode, test.wantExit)
			}
			if got := strings.Join(requests, " "); got != test.wantRequests {
				t.Errorf("requests = %s, want %s", got, test.wantRequests)
			}
			if output != strings.TrimPrefix(test.want, "\n") {
				t.Errorf("report:\n%s\nwant:%s", output, test.want)
			}
		})
	}
}

func captureCLIStdout(t *testing.T, run func() int) (string, int) {
	t.Helper()

	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatalf("create stdout pipe: %v", err)
	}
	original := os.Stdout
	os.Stdout = writer
	exitCode := run()
	os.Stdout = original
	if err := writer.Close(); err != nil {
		t.Fatalf("close stdout pipe: %v", err)
	}
	output, err := io.ReadAll(reader)
	if err != nil {
		t.Fatalf("read stdout: %v", err)
	}
	if err := reader.Close(); err != nil {
		t.Fatalf("close stdout reader: %v", err)
	}
	return string(output), exitCode
}
