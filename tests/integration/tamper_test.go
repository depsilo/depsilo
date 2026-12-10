//go:build integration

package integration

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"depsilo/tests/mock"
)

// purgePackage purges one package through the Admin API and returns how many
// cached objects it removed.
func purgePackage(t *testing.T, ecosystem, pkg string) int {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"ecosystem": ecosystem, "package": pkg})
	response := adminPost(t, depsiloURL+"/api/v1/admin/cache/packages/purge", strings.NewReader(string(body)))
	raw := readBody(t, response)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("purge %s %s: status %d, body %s", ecosystem, pkg, response.StatusCode, raw)
	}
	var result struct {
		Entries       int  `json:"entries"`
		SafeToRestore bool `json:"safe_to_restore"`
	}
	if err := json.Unmarshal([]byte(raw), &result); err != nil || !result.SafeToRestore {
		t.Fatalf("purge %s %s = %s (%v)", ecosystem, pkg, raw, err)
	}
	return result.Entries
}

type quarantineEvent struct {
	Package string `json:"package"`
	Action  string `json:"action"`
	Reason  string `json:"reason"`
}

// quarantineEvents lists the events of one action for one package.
func quarantineEvents(t *testing.T, action, pkg string) []quarantineEvent {
	t.Helper()
	response := adminGet(t, depsiloURL+"/api/v1/admin/quarantine/events?action="+action+"&package="+url.QueryEscape(pkg))
	raw := readBody(t, response)
	var payload struct {
		Items []quarantineEvent `json:"items"`
	}
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		t.Fatalf("decode %s events: %v; body %s", action, err, raw)
	}
	return payload.Items
}

// waitForEvents polls until at least want events of the action exist for pkg.
func waitForEvents(t *testing.T, action, pkg string, want int) []quarantineEvent {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		events := quarantineEvents(t, action, pkg)
		if len(events) >= want {
			return events
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d %s events for %s, want %d", len(events), action, pkg, want)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// A download that does not match the digests its metadata declares is still
// delivered (the native client verifies the same digests) but never cached,
// and an integrity_mismatch event names it. Correct bytes are cached again.
func TestIntegrity_MismatchDeliveredNotCached(t *testing.T) {
	const upstreamPath = "/tamperpkg/-/tamperpkg-1.0.0.tgz"
	tarball := npmVersionTarballURL(t, "tamperpkg", "1.0.0")
	if body := readBody(t, httpGet(t, tarball)); body != mock.TamperOriginalBytes {
		t.Fatalf("first fetch = %q", body)
	}
	mockServer.SetTamperBody("SUBSTITUTED-BYTES")
	t.Cleanup(func() { mockServer.SetTamperBody(mock.TamperOriginalBytes) })
	if purgePackage(t, "npm", "tamperpkg") == 0 {
		t.Fatal("purge found nothing cached for tamperpkg")
	}

	before := mockRequestCountForPath(upstreamPath)
	for attempt := 1; attempt <= 2; attempt++ {
		response := httpGet(t, tarball)
		assertStatus(t, response, http.StatusOK)
		if body := readBody(t, response); body != "SUBSTITUTED-BYTES" {
			t.Fatalf("fetch %d = %q, want the upstream bytes delivered", attempt, body)
		}
	}
	if got := mockRequestCountForPath(upstreamPath) - before; got != 2 {
		t.Fatalf("mismatching bytes reached the upstream %d times for two fetches, want 2: they must not be cached", got)
	}
	events := waitForEvents(t, "integrity_mismatch", "tamperpkg", 1)
	if len(events) != 1 || !strings.Contains(events[0].Reason, "not cached") {
		t.Fatalf("integrity events = %+v, want one deduplicated event", events)
	}
	if tampered := quarantineEvents(t, "tamper_detected", "tamperpkg"); len(tampered) != 0 {
		t.Fatalf("uncached bytes raised tamper events: %+v", tampered)
	}

	// The client receives a mismatching download before its fill has released
	// the key, and a request joining that fill passes through uncached. Once
	// the upstream serves the declared bytes again, they are cached.
	mockServer.SetTamperBody(mock.TamperOriginalBytes)
	deadline := time.Now().Add(5 * time.Second)
	for {
		before := mockRequestCountForPath(upstreamPath)
		if body := readBody(t, httpGet(t, tarball)); body != mock.TamperOriginalBytes {
			t.Fatalf("fetch after the upstream recovered = %q", body)
		}
		if mockRequestCountForPath(upstreamPath) == before {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the declared bytes were never cached again")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// Cached artifacts never expire, so an upstream that republishes a release
// in place is noticed only on a refill after eviction or purge: the refill
// serves and caches the new bytes and raises one tamper alert, and a later
// refill with the same bytes raises none.
func TestTamper_RefetchAfterPurgeAlertsOnce(t *testing.T) {
	const (
		upstreamPath = "/org/example/swapped/1.0.0/swapped-1.0.0.jar"
		coordinate   = "org.example:swapped"
	)
	artifactURL := depsiloURL + "/maven" + upstreamPath
	if body := readBody(t, httpGet(t, artifactURL)); body != "ORIGINAL-JAR" {
		t.Fatalf("first fetch = %q", body)
	}
	mockServer.SetMavenJarBody("REPUBLISHED-JAR")
	t.Cleanup(func() { mockServer.SetMavenJarBody("ORIGINAL-JAR") })

	before := mockRequestCountForPath(upstreamPath)
	if body := readBody(t, httpGet(t, artifactURL)); body != "ORIGINAL-JAR" {
		t.Fatalf("cached fetch after the republish = %q, want the first-seen bytes", body)
	}
	if got := mockRequestCountForPath(upstreamPath); got != before {
		t.Fatalf("a cached artifact contacted the upstream %d times", got-before)
	}

	if purgePackage(t, "maven", coordinate) == 0 {
		t.Fatal("purge found nothing cached for the coordinate")
	}
	assertMissThenHit(t, artifactURL, "REPUBLISHED-JAR", true, upstreamPath)
	events := waitForEvents(t, "tamper_detected", coordinate, 1)
	if len(events) != 1 {
		t.Fatalf("tamper events = %+v, want one", events)
	}

	purgePackage(t, "maven", coordinate)
	if body := readBody(t, httpGet(t, artifactURL)); body != "REPUBLISHED-JAR" {
		t.Fatalf("second refill = %q", body)
	}
	time.Sleep(500 * time.Millisecond)
	if events := quarantineEvents(t, "tamper_detected", coordinate); len(events) != 1 {
		t.Fatalf("a refill with already reported bytes raised another alert: %+v", events)
	}
}
