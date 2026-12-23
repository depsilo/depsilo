package cli

import (
	"fmt"
	"os"
	"sort"
	"strings"

	"depsilo/internal/upstream"
	"depsilo/internal/version"
)

// doctor runs a sequence of read-only checks against a live Depsilo
// instance: reachability, health, version skew, storage usage, upstream
// health, and recent cache hit rate. It surfaces actionable hints so a
// self-hosted operator can fix the most common problems without grepping
// server logs.

type checkLevel string

const (
	levelOK   checkLevel = "ok"
	levelWarn checkLevel = "warn"
	levelFail checkLevel = "fail"
	levelInfo checkLevel = "info"
)

type doctorCheck struct {
	Name    string     `json:"name"`
	Level   checkLevel `json:"level"`
	Message string     `json:"message"`
	Hint    string     `json:"hint,omitempty"`
}

type readinessResponse struct {
	Status string            `json:"status"`
	Checks map[string]string `json:"checks"`
}

// slowUpstreamLatencyMs is the average latency at which doctor calls a healthy
// upstream slow. Keep it equal to publicUpstreamDegradedLatency in
// internal/api/public/stats.go and DEGRADED_LATENCY_MS in
// web/src/lib/upstreamStatus.ts, so doctor, status and the Status page agree.
const slowUpstreamLatencyMs = 1000

// cacheFullHint names both remedies for a full cache: the size is automatic
// (half the free space) unless config.toml sets a fixed one, so the first
// lever is free disk space, not a bigger number.
const cacheFullHint = "depsilo flush, free disk space, or set a larger fixed cache.max_size_gb in config.toml (0 sizes the cache from free space)"

func runDoctor(args []string) int {
	jsonMode, _ := stripJSONFlag(args)
	baseURL := getServerURL()

	var health healthResponse
	healthStatus, err := getJSON(baseURL+"/health", &health)
	if err != nil || healthStatus != 200 {
		msg := "unreachable at " + baseURL
		if err != nil {
			msg = err.Error()
		}
		return finalizeDoctor([]doctorCheck{{
			Name:    "Service reachable",
			Level:   levelFail,
			Message: msg,
			Hint:    "start the server: depsilo serve  (or: depsilo start --daemon)",
		}}, jsonMode, baseURL, false)
	}
	checks := []doctorCheck{{
		Name:    "Service reachable",
		Level:   levelOK,
		Message: baseURL,
	}}

	// An isolated instance contacts no Upstream, so there is no Upstream
	// health to check; the mode line takes the place of that check.
	if health.Offline {
		checks = append(checks, doctorCheck{
			Name:    "Mode",
			Level:   levelInfo,
			Message: "isolated (offline.enabled): serves only the projects of the activated dependency sets on /pypi/simple/; Upstreams are not contacted",
		})
	}

	// Before first-run setup the package routes already serve, from the
	// built-in Upstreams; only Admin waits for an administrator. That is a
	// note, not a failure. The hint names where, and deliberately carries no
	// way to obtain the bootstrap token.
	setupRequired := setupPending(baseURL)
	if setupRequired {
		checks = append(checks, doctorCheck{
			Name:    "Administrator",
			Level:   levelInfo,
			Message: "not created yet; package routes work, Admin needs one",
			Hint:    "open " + baseURL + "/admin to create it",
		})
	}

	checks = append(checks, checkServiceStatus(health))

	var readiness readinessResponse
	readyStatus, err := getJSONAnyStatus(baseURL+"/ready", &readiness)
	checks = append(checks, checkReadiness(readiness, readyStatus, err))

	checks = append(checks, checkVersions(version.Version, health.Version))

	// The Admin API needs a token; without one the storage check is a note.
	var dist cacheDistResponse
	distStatus, err := getJSON(baseURL+"/api/v1/admin/cache/distribution", &dist)
	checks = append(checks, checkStorage(dist, distStatus, err))

	// The public stats need no token.
	var stats statsResponse
	statsStatus, err := getJSON(baseURL+"/api/v1/stats", &stats)
	if err != nil || statsStatus != 200 {
		checks = append(checks, doctorCheck{
			Name:    "Upstream health",
			Level:   levelInfo,
			Message: "public stats endpoint unreachable",
		})
		return finalizeDoctor(checks, jsonMode, baseURL, setupRequired)
	}
	if !health.Offline {
		checks = append(checks, checkUpstreams(stats.Upstreams, func() (map[string]int, bool) {
			return upstreamFailureCodes(baseURL)
		})...)
	}
	checks = append(checks, checkHitRate(stats))

	return finalizeDoctor(checks, jsonMode, baseURL, setupRequired)
}

func checkServiceStatus(health healthResponse) doctorCheck {
	const name = "Service status"
	switch health.Status {
	case "healthy":
		return doctorCheck{
			Name:    name,
			Level:   levelOK,
			Message: "healthy, uptime " + health.Uptime,
		}
	case "":
		return doctorCheck{
			Name:    name,
			Level:   levelWarn,
			Message: "unknown (no status field in /health response)",
		}
	}
	level := levelWarn
	if health.Status == "failed" || health.Status == "unhealthy" {
		level = levelFail
	}
	return doctorCheck{
		Name:    name,
		Level:   level,
		Message: health.Status,
		Hint:    "check server logs (journalctl -u depsilo or docker logs)",
	}
}

func checkReadiness(readiness readinessResponse, status int, err error) doctorCheck {
	const name = "Service readiness"
	message := formatReadiness(readiness)
	if err == nil && status == 200 && readiness.Status == "ready" {
		return doctorCheck{Name: name, Level: levelOK, Message: message}
	}
	if err != nil {
		message = err.Error()
	} else if message == "" {
		message = fmt.Sprintf("HTTP %d", status)
	}
	return doctorCheck{
		Name:    name,
		Level:   levelFail,
		Message: message,
		Hint:    "check database and storage availability in the server logs",
	}
}

func checkVersions(cli, server string) doctorCheck {
	const name = "Version match"
	switch {
	case cli == server:
		return doctorCheck{
			Name:    name,
			Level:   levelOK,
			Message: "CLI and server both at " + cli,
		}
	case cli == "dev" || server == "":
		return doctorCheck{
			Name:    name,
			Level:   levelInfo,
			Message: fmt.Sprintf("CLI %s, server %s (dev build)", cli, server),
		}
	default:
		return doctorCheck{
			Name:    name,
			Level:   levelWarn,
			Message: fmt.Sprintf("CLI %s vs server %s", cli, server),
			Hint:    "rebuild or reinstall so both sides match",
		}
	}
}

func checkStorage(dist cacheDistResponse, status int, err error) doctorCheck {
	const name = "Storage backend"
	if err != nil || status == 401 || status == 403 {
		return doctorCheck{
			Name:    name,
			Level:   levelInfo,
			Message: "admin API requires auth (set DEPSILO_TOKEN to inspect)",
		}
	}
	if status != 200 {
		return doctorCheck{
			Name:    name,
			Level:   levelWarn,
			Message: fmt.Sprintf("distribution endpoint returned HTTP %d", status),
		}
	}
	usage := dist.UsagePercent
	size := formatBytes(dist.TotalSize) + " / " + formatBytes(dist.MaxSize)
	// Versioned artifacts never expire, so a healthy cache fills up to the
	// LRU threshold and stays just below it; only usage beyond that means
	// cleanup is falling behind.
	threshold := dist.LRUThresholdPercent
	if threshold <= 0 {
		threshold = defaultLRUThresholdPercent
	}
	switch {
	case usage >= 100:
		return doctorCheck{
			Name:    name,
			Level:   levelFail,
			Message: fmt.Sprintf("%s used (%.1f%%, full)", size, usage),
			Hint:    cacheFullHint,
		}
	case usage > float64(threshold+5):
		return doctorCheck{
			Name:  name,
			Level: levelWarn,
			Message: fmt.Sprintf("%s used (%.1f%%, cleanup threshold %d%%): LRU cleanup is not keeping up",
				size, usage, threshold),
			Hint: cacheFullHint,
		}
	default:
		return doctorCheck{
			Name:    name,
			Level:   levelOK,
			Message: fmt.Sprintf("%s used (%.1f%%)", size, usage),
		}
	}
}

// upstreamTally sorts the Upstreams by what doctor says about them. An
// Upstream is in exactly one of healthy, unchecked, slow and failed.
type upstreamTally struct {
	healthy   int
	unchecked int
	slow      []string
	failed    []string
	// unserved names the ecosystems without a healthy member.
	unserved []string
}

func tallyUpstreams(upstreams []statsUpstream) upstreamTally {
	var tally upstreamTally
	ecosystems := []string{}
	served := map[string]bool{}
	for _, u := range upstreams {
		if _, seen := served[u.Adapter]; !seen {
			ecosystems = append(ecosystems, u.Adapter)
			served[u.Adapter] = false
		}
		if u.Healthy {
			served[u.Adapter] = true
		}
		switch {
		case !u.Healthy:
			tally.failed = append(tally.failed, u.Adapter+"/"+u.Name)
		case !u.checked(false):
			tally.unchecked++
		case u.InUse && u.AvgLatencyMs >= slowUpstreamLatencyMs:
			tally.slow = append(tally.slow, fmt.Sprintf("%s/%s (%dms)", u.Adapter, u.Name, u.AvgLatencyMs))
		default:
			tally.healthy++
		}
	}
	for _, name := range ecosystems {
		if !served[name] {
			tally.unserved = append(tally.unserved, name)
		}
	}
	return tally
}

// checkUpstreams fails only an ecosystem without a healthy member, and only
// the members in use count as slow: an unreachable standby, such as an
// official source a mainland instance does not use, is information.
// failureCodes sends an authenticated request, so it is called only to
// explain an unserved ecosystem.
func checkUpstreams(upstreams []statsUpstream, failureCodes func() (map[string]int, bool)) []doctorCheck {
	const name = "Upstream health"
	total := len(upstreams)
	if total == 0 {
		return []doctorCheck{{
			Name:    name,
			Level:   levelWarn,
			Message: "no upstreams configured",
			Hint:    "add upstreams in config.toml or via /admin/upstreams",
		}}
	}
	tally := tallyUpstreams(upstreams)
	if len(tally.unserved) > 0 {
		message := fmt.Sprintf("no healthy upstream for %s; %d/%d failed: %s",
			strings.Join(tally.unserved, ", "), len(tally.failed), total, strings.Join(tally.failed, ", "))
		codes, asked := failureCodes()
		if len(codes) > 0 {
			message += "; failure codes: " + formatFailureCodes(codes)
		}
		return []doctorCheck{{
			Name:    name,
			Level:   levelFail,
			Message: message,
			Hint:    upstreamFailureHint(codes, asked),
		}}
	}

	checks := []doctorCheck{}
	if len(tally.failed) > 0 {
		checks = append(checks, doctorCheck{
			Name:    "Standby upstreams",
			Level:   levelInfo,
			Message: fmt.Sprintf("%d unreachable, every ecosystem still has a healthy upstream: %s", len(tally.failed), strings.Join(tally.failed, ", ")),
		})
	}
	notChecked := ""
	if tally.unchecked > 0 {
		notChecked = fmt.Sprintf(", %d not checked yet", tally.unchecked)
	}
	switch {
	case len(tally.slow) > 0:
		return append(checks, doctorCheck{
			Name:    name,
			Level:   levelWarn,
			Message: fmt.Sprintf("%d healthy, %d slow%s: %s", tally.healthy, len(tally.slow), notChecked, strings.Join(tally.slow, ", ")),
		})
	case tally.unchecked == total:
		return append(checks, doctorCheck{
			Name:    name,
			Level:   levelInfo,
			Message: fmt.Sprintf("none of the %d upstreams checked yet", total),
			Hint:    "active upstreams are probed when Depsilo starts, passive ones by the first requests; run doctor again shortly",
		})
	case tally.unchecked > 0:
		return append(checks, doctorCheck{
			Name:    name,
			Level:   levelOK,
			Message: fmt.Sprintf("%d healthy%s", tally.healthy, notChecked),
		})
	default:
		return append(checks, doctorCheck{
			Name:    name,
			Level:   levelOK,
			Message: fmt.Sprintf("all %d upstreams healthy", total),
		})
	}
}

// checkHitRate judges the rate only after an hour of uptime.
func checkHitRate(stats statsResponse) doctorCheck {
	const name = "Cache hit rate"
	if stats.Service.UptimeSeconds/3600 < 1 {
		return doctorCheck{
			Name:    name,
			Level:   levelInfo,
			Message: "service uptime < 1h, not enough data yet",
		}
	}
	if stats.Today.TotalRequests == 0 {
		return doctorCheck{
			Name:    name,
			Level:   levelInfo,
			Message: "no traffic today",
			Hint:    "configure a client: depsilo activate",
		}
	}
	rate := stats.Today.HitRate * 100
	switch {
	case rate < 30:
		return doctorCheck{
			Name:    name,
			Level:   levelWarn,
			Message: fmt.Sprintf("%.1f%% (below 30%%)", rate),
			Hint:    "pre-fetch popular packages: depsilo warmup <eco> <pkg>...",
		}
	case rate < 50:
		return doctorCheck{
			Name:    name,
			Level:   levelInfo,
			Message: fmt.Sprintf("%.1f%% (modest)", rate),
		}
	default:
		return doctorCheck{
			Name:    name,
			Level:   levelOK,
			Message: fmt.Sprintf("%.1f%% today", rate),
		}
	}
}

// setupPending reports whether the instance still waits for first-run setup.
// GET /api/v1/setup/status needs no credentials. A server without the
// endpoint, or one that does not answer it, counts as not pending so the
// diagnosis of an older or degraded server keeps working.
func setupPending(baseURL string) bool {
	var status struct {
		NeedsSetup bool `json:"needs_setup"`
	}
	code, err := getJSON(baseURL+"/api/v1/setup/status", &status)
	return err == nil && code == 200 && status.NeedsSetup
}

const (
	upstreamGenericHint = "open /admin/upstreams or verify network reachability"
	egressGuideAnchor   = "docs/deployment.md#upstream-network-egress"
)

// upstreamFailureCodes counts why unhealthy upstreams failed their last
// check, as GET /api/v1/admin/upstreams reports it. That endpoint needs a
// token: asked is false when none is configured or the request fails. An
// accepted request can still yield no codes, because an upstream may be
// unhealthy without a failed check on record (an open circuit breaker, or
// state restored after a restart).
// Only last_failure.code is decoded: the address and range the Admin API
// also returns never reach doctor's output.
func upstreamFailureCodes(baseURL string) (codes map[string]int, asked bool) {
	if getToken() == "" {
		return nil, false
	}
	var list struct {
		Items []struct {
			Healthy     bool `json:"healthy"`
			LastFailure *struct {
				Code string `json:"code"`
			} `json:"last_failure"`
		} `json:"items"`
	}
	status, err := getJSON(baseURL+"/api/v1/admin/upstreams", &list)
	if err != nil || status != 200 {
		return nil, false
	}
	codes = map[string]int{}
	for _, item := range list.Items {
		if item.Healthy || item.LastFailure == nil {
			continue
		}
		codes[failureCodeLabel(item.LastFailure.Code)]++
	}
	return codes, true
}

// failureCodeLabel keeps a code only when it has the shape of the documented
// ones (lower-case words joined by underscores), so nothing else a server
// puts in that field is echoed to the terminal.
func failureCodeLabel(code string) string {
	if code == "" || len(code) > 40 {
		return "other"
	}
	for _, r := range code {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '_' {
			return "other"
		}
	}
	return code
}

// formatFailureCodes lists codes with their counts, most frequent first.
func formatFailureCodes(codes map[string]int) string {
	names := make([]string, 0, len(codes))
	for code := range codes {
		names = append(names, code)
	}
	sort.Slice(names, func(i, j int) bool {
		if codes[names[i]] != codes[names[j]] {
			return codes[names[i]] > codes[names[j]]
		}
		return names[i] < names[j]
	})
	parts := make([]string, 0, len(names))
	for _, code := range names {
		parts = append(parts, fmt.Sprintf("%s x%d", code, codes[code]))
	}
	return strings.Join(parts, ", ")
}

// upstreamFailureHint turns the failure codes into the next step. Without
// codes it can only name the most common cause on a workstation or Homelab.
// asked says whether the Admin API answered: only when it did not is a token
// the thing to fix.
func upstreamFailureHint(codes map[string]int, asked bool) string {
	if !asked {
		return upstreamGenericHint + ". If proxy software in fake-IP mode answers this host's DNS while its TUN mode is off, " +
			"every upstream fails until the TUN or a proxy carries Depsilo's connections: see " +
			egressGuideAnchor + " (doctor names the failure codes when DEPSILO_TOKEN or ~/.config/depsilo/token holds a valid Admin token)"
	}
	if len(codes) == 0 {
		return upstreamGenericHint + " (the server has no failure reason on record for these upstreams yet)"
	}
	if codes[upstream.FailureFakeIP] == 0 {
		return upstreamGenericHint
	}
	hint := upstream.FailureFakeIP + " means DNS answered with fake-IP addresses, as proxy software in fake-IP mode does, " +
		"and Depsilo could not connect to them: nothing carried its connections, [egress] allow_fake_ip is off, " +
		"or the answer mixed fake-IP and other addresses or held a unique-local IPv6 fake-IP address, which Depsilo always refuses. " +
		"Turn on the proxy software's TUN mode, or set upstream_proxy under [egress] in config.toml, " +
		"or DEPSILO_EGRESS_UPSTREAM_PROXY in the service's environment, or check allow_fake_ip; " +
		"for unique-local IPv6 fake-IP addresses, set the proxy software's IPv6 fake-IP range to 2001:2::/48; see " + egressGuideAnchor
	if len(codes) > 1 {
		hint += ". For the other codes, " + upstreamGenericHint
	}
	return hint
}

func formatReadiness(readiness readinessResponse) string {
	parts := make([]string, 0, len(readiness.Checks))
	for name, status := range readiness.Checks {
		parts = append(parts, name+"="+status)
	}
	sort.Strings(parts)
	if len(parts) == 0 {
		return readiness.Status
	}
	if readiness.Status == "" {
		return strings.Join(parts, ", ")
	}
	return readiness.Status + " (" + strings.Join(parts, ", ") + ")"
}

func finalizeDoctor(checks []doctorCheck, jsonMode bool, baseURL string, setupRequired bool) int {
	sum := summarize(checks)
	failed := sum["fail"] > 0
	if jsonMode {
		printJSON(map[string]any{
			"ok":             !failed,
			"url":            baseURL,
			"setup_required": setupRequired,
			"checks":         checks,
			"summary":        sum,
		})
		if failed {
			return 1
		}
		return 0
	}

	color := newColorWriter()
	fmt.Println("Depsilo Doctor")
	fmt.Println()

	for _, c := range checks {
		var tag string
		switch c.Level {
		case levelOK:
			tag = color.green("[ OK ]")
		case levelWarn:
			tag = color.yellow("[WARN]")
		case levelFail:
			tag = color.red("[FAIL]")
		case levelInfo:
			tag = color.dim("[INFO]")
		}
		fmt.Printf("%s  %-22s  %s\n", tag, c.Name, c.Message)
	}

	fmt.Println()
	fmt.Printf("Summary: %d ok · %d warning · %d failed · %d info\n",
		sum["ok"], sum["warn"], sum["fail"], sum["info"])

	hints := []string{}
	for _, c := range checks {
		if c.Hint != "" {
			hints = append(hints, fmt.Sprintf("  · %s: %s", c.Name, c.Hint))
		}
	}
	if len(hints) > 0 {
		fmt.Println()
		fmt.Println("Suggestions:")
		for _, h := range hints {
			fmt.Println(h)
		}
	}

	if failed {
		return 1
	}
	return 0
}

func summarize(checks []doctorCheck) map[string]int {
	s := map[string]int{"ok": 0, "warn": 0, "fail": 0, "info": 0}
	for _, c := range checks {
		s[string(c.Level)]++
	}
	return s
}

// ── ANSI color writer ────────────────────────────────────────────────
//
// Honors NO_COLOR (https://no-color.org/) and only emits escapes when
// stdout is an interactive terminal; piping into a file or another
// process strips colors automatically.

type colorWriter struct {
	enabled bool
}

func newColorWriter() *colorWriter {
	if os.Getenv("NO_COLOR") != "" {
		return &colorWriter{enabled: false}
	}
	if fi, err := os.Stdout.Stat(); err == nil && (fi.Mode()&os.ModeCharDevice) != 0 {
		return &colorWriter{enabled: true}
	}
	return &colorWriter{enabled: false}
}

func (c *colorWriter) green(s string) string  { return c.wrap(s, "32") }
func (c *colorWriter) yellow(s string) string { return c.wrap(s, "33") }
func (c *colorWriter) red(s string) string    { return c.wrap(s, "31") }
func (c *colorWriter) dim(s string) string    { return c.wrap(s, "2") }

func (c *colorWriter) wrap(s, code string) string {
	if !c.enabled {
		return s
	}
	return "\x1b[" + code + "m" + s + "\x1b[0m"
}
