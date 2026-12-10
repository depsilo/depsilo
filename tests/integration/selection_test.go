//go:build integration

package integration

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"depsilo/tests/mock"
)

// startSelectionNode starts an instance of its own, so measured groups never
// change the strict priorities the shared harness relies on. Upstream rows
// are TOML appended to the base config.
func startSelectionNode(t *testing.T, upstreams string) string {
	t.Helper()
	dir := t.TempDir()
	port := getFreePort()
	config := fmt.Sprintf(`
[server]
host = "127.0.0.1"
port = %d

[database]
driver = "sqlite"
dsn = %q

[storage]
type = "local"
path = %q

[cache]
max_size_gb = 1
metadata_ttl = "1h"
lru_threshold = 90

[auth]
jwt_secret = "integration-artifact-signing-secret-0123456789abcdef"

[supply_chain]
min_release_age_enabled = false

[supply_chain.blocklist]
enabled = false
%s`, port, filepath.Join(dir, "node.db"), filepath.Join(dir, "cache"), upstreams)
	if err := os.WriteFile(filepath.Join(dir, "config.toml"), []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done, err := startDepsilo(ctx, dir)
	if err != nil {
		cancel()
		t.Fatalf("start selection node: %v", err)
	}
	t.Cleanup(func() {
		cancel()
		if err := waitForDepsiloShutdown(done); err != nil {
			t.Errorf("stop selection node: %v", err)
		}
	})
	nodeURL := fmt.Sprintf("http://127.0.0.1:%d", port)
	if err := waitForReady(nodeURL+"/ready", 20*time.Second); err != nil {
		t.Fatalf("selection node not ready: %v", err)
	}
	return nodeURL
}

// selectionStats is the part of /api/v1/stats these tests read.
type selectionStats struct {
	Upstreams []struct {
		Name            string `json:"name"`
		Adapter         string `json:"adapter"`
		Healthy         bool   `json:"healthy"`
		AvgLatencyMs    int64  `json:"avg_latency_ms"`
		HasObservations bool   `json:"has_observations"`
		InUse           bool   `json:"in_use"`
	} `json:"upstreams"`
	Service struct {
		Status string `json:"status"`
	} `json:"service"`
}

func readSelectionStats(t *testing.T, nodeURL string) selectionStats {
	t.Helper()
	response := httpGet(t, nodeURL+"/api/v1/stats")
	defer response.Body.Close()
	var stats selectionStats
	if err := json.NewDecoder(response.Body).Decode(&stats); err != nil {
		t.Fatalf("decode stats: %v", err)
	}
	return stats
}

// waitForLatencies waits until every upstream's probe average satisfies done.
func waitForLatencies(t *testing.T, nodeURL string, what string, done func(map[string]int64) bool) {
	t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for {
		stats := readSelectionStats(t, nodeURL)
		latencies := make(map[string]int64)
		for _, upstream := range stats.Upstreams {
			if upstream.HasObservations && upstream.AvgLatencyMs > 0 {
				latencies[upstream.Name] = upstream.AvgLatencyMs
			}
		}
		if done(latencies) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s; latencies %v", what, latencies)
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// indexRequests counts the requests an origin received for one simple page.
func indexRequests(origin *mock.MockUpstream, project string) int {
	count := 0
	for _, request := range origin.Requests() {
		if request.Path == "/simple/"+project+"/" {
			count++
		}
	}
	return count
}

func fetchSimple(t *testing.T, nodeURL, project string) int {
	t.Helper()
	response := httpGet(t, nodeURL+"/pypi/simple/"+project+"/")
	defer response.Body.Close()
	_ = readBody(t, response)
	return response.StatusCode
}

func pypiRows(rows ...string) string {
	var out strings.Builder
	for _, row := range rows {
		out.WriteString("\n[[pypi.upstreams]]\n")
		out.WriteString(row)
		out.WriteString("\n")
	}
	return out.String()
}

func TestEqualPrioritiesKeepTheFirstMemberUntilAnotherIsTwiceAsFast(t *testing.T) {
	first, second := mock.NewMockUpstream(), mock.NewMockUpstream()
	defer first.Close()
	defer second.Close()
	first.RegisterPyPI()
	second.RegisterPyPI()
	first.SetDelay(300 * time.Millisecond)
	second.SetDelay(200 * time.Millisecond)
	nodeURL := startSelectionNode(t, pypiRows(
		fmt.Sprintf("name = \"first\"\nurl = %q\npriority = 10\nprobe_interval = \"1s\"", first.URL()),
		fmt.Sprintf("name = \"second\"\nurl = %q\npriority = 10\nprobe_interval = \"1s\"", second.URL()),
	))
	waitForLatencies(t, nodeURL, "both members measured", func(latencies map[string]int64) bool {
		return latencies["first"] > 0 && latencies["second"] > 0
	})

	// The second member is faster, but not twice as fast: the first keeps
	// the lead.
	if status := fetchSimple(t, nodeURL, "lead-kept"); status != http.StatusOK {
		t.Fatalf("simple page status = %d", status)
	}
	if indexRequests(first, "lead-kept") != 1 || indexRequests(second, "lead-kept") != 0 {
		t.Fatalf("lead-kept served by first %d, second %d; want the first member",
			indexRequests(first, "lead-kept"), indexRequests(second, "lead-kept"))
	}
	if stats := readSelectionStats(t, nodeURL); !inUse(stats, "first") {
		t.Fatalf("first is not in use: %+v", stats.Upstreams)
	}

	// Once the first member answers more than twice as slowly, the second
	// takes the lead.
	first.SetDelay(900 * time.Millisecond)
	waitForLatencies(t, nodeURL, "the first member's average to double", func(latencies map[string]int64) bool {
		return latencies["first"] >= 2*latencies["second"]+50
	})
	if status := fetchSimple(t, nodeURL, "lead-taken"); status != http.StatusOK {
		t.Fatalf("simple page status = %d", status)
	}
	if indexRequests(second, "lead-taken") != 1 || indexRequests(first, "lead-taken") != 0 {
		t.Fatalf("lead-taken served by first %d, second %d; want the second member",
			indexRequests(first, "lead-taken"), indexRequests(second, "lead-taken"))
	}
	if stats := readSelectionStats(t, nodeURL); !inUse(stats, "second") {
		t.Fatalf("second is not in use after taking the lead: %+v", stats.Upstreams)
	}

	// A leader that fails hands the request to the other member at once,
	// and traffic returns once it answers again.
	second.SetStatus(http.StatusServiceUnavailable)
	if status := fetchSimple(t, nodeURL, "failover"); status != http.StatusOK {
		t.Fatalf("simple page during the leader's outage = %d", status)
	}
	if indexRequests(first, "failover") != 1 {
		t.Fatal("the other member did not serve the request the leader failed")
	}
	second.SetStatus(0)
	deadline := time.Now().Add(20 * time.Second)
	for attempt := 0; ; attempt++ {
		project := fmt.Sprintf("recovered-%d", attempt)
		if fetchSimple(t, nodeURL, project) == http.StatusOK && indexRequests(second, project) == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("traffic did not return to the recovered leader")
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func inUse(stats selectionStats, name string) bool {
	for _, upstream := range stats.Upstreams {
		if upstream.Name == name {
			return upstream.InUse
		}
	}
	return false
}

func TestDistinctPrioritiesStayStrict(t *testing.T) {
	slow, fast := mock.NewMockUpstream(), mock.NewMockUpstream()
	defer slow.Close()
	defer fast.Close()
	slow.RegisterPyPI()
	fast.RegisterPyPI()
	slow.SetDelay(400 * time.Millisecond)
	// A loopback probe can finish in under a millisecond, which the stats
	// report as 0 ms, the same as never measured. A short delay keeps the
	// fast member measurable and still far faster than the pinned one.
	fast.SetDelay(20 * time.Millisecond)
	nodeURL := startSelectionNode(t, pypiRows(
		fmt.Sprintf("name = \"pinned\"\nurl = %q\npriority = 1\nprobe_interval = \"1s\"", slow.URL()),
		fmt.Sprintf("name = \"fallback\"\nurl = %q\npriority = 2\nprobe_interval = \"1s\"", fast.URL()),
	))
	waitForLatencies(t, nodeURL, "both members measured", func(latencies map[string]int64) bool {
		return latencies["pinned"] > 0 && latencies["fallback"] > 0
	})
	if status := fetchSimple(t, nodeURL, "strict"); status != http.StatusOK {
		t.Fatalf("simple page status = %d", status)
	}
	if indexRequests(slow, "strict") != 1 || indexRequests(fast, "strict") != 0 {
		t.Fatal("a faster member at a higher priority number took the request from the pinned member")
	}
}

func TestAScopedAPTMemberIsNeverAskedForAnotherRepository(t *testing.T) {
	debian, ubuntu := mock.NewMockUpstream(), mock.NewMockUpstream()
	defer debian.Close()
	defer ubuntu.Close()
	debian.RegisterAPT()
	ubuntu.RegisterAPT()
	nodeURL := startSelectionNode(t, fmt.Sprintf(`
[[apt.upstreams]]
name = "debian"
url = %q
priority = 10
repos = ["debian", "debian-security"]

[[apt.upstreams]]
name = "ubuntu"
url = %q
priority = 10
repos = ["ubuntu"]
`, debian.URL(), ubuntu.URL()))
	response := httpGet(t, nodeURL+"/apt/ubuntu/dists/jammy/Release")
	body := readBody(t, response)
	if response.StatusCode != http.StatusOK || !strings.Contains(body, "Ubuntu") {
		t.Fatalf("ubuntu Release = %d %q", response.StatusCode, body)
	}
	for _, request := range debian.Requests() {
		if strings.HasPrefix(request.Path, "/ubuntu/") {
			t.Fatalf("the debian-scoped member was asked for %s", request.Path)
		}
	}
	missing := httpGet(t, nodeURL+"/apt/kali/dists/kali-rolling/InRelease")
	missingBody := readBody(t, missing)
	if missing.StatusCode != http.StatusNotFound || !strings.Contains(missingBody, "APT_REPOSITORY_NOT_SERVED") {
		t.Fatalf("a repository no member serves = %d %s", missing.StatusCode, missingBody)
	}
}
