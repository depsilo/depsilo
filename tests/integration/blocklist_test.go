//go:build integration

package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"depsilo/internal/api/contract"
)

// The mock's OSV bucket marks npm "malicious-pkg" (every version) as
// malware; the test config's [supply_chain.blocklist] points at it.
// This is the DIRECTION Task 2 acceptance test: a known-malicious
// version is blocked end-to-end with 451 MALICIOUS_BLOCKED.
//
// TestMain downloads the npm and Go data before any test runs; every other
// dataset ecosystem downloads on its first use. The sync runs in the
// background, so assertions about its effect poll.

// initialBlocklist is the blocklist status before any package request.
var initialBlocklist contract.BlocklistStatus

// primeBlocklist records initialBlocklist, then asks the shared server to
// download the npm and Go data and waits until both are current.
func primeBlocklist() error {
	token, err := adminLogin()
	if err != nil {
		return err
	}
	if initialBlocklist, err = blocklistStatusAt(depsiloURL, token); err != nil {
		return err
	}
	for _, ecosystem := range []string{"npm", "go"} {
		if err := requestBlocklistSync(depsiloURL, token, contract.BlocklistSyncRequest{Ecosystem: ecosystem}); err != nil {
			return err
		}
	}
	return waitForBlocklist(depsiloURL, token, 30*time.Second, func(ecosystem contract.BlocklistEcosystem) bool {
		return ecosystem.State == contract.BlocklistEcosystemStateCurrent
	}, "npm", "go")
}

// blocklistStatusAt reads the blocklist status of the instance at baseURL.
func blocklistStatusAt(baseURL, token string) (contract.BlocklistStatus, error) {
	var status contract.BlocklistStatus
	req, err := http.NewRequest(http.MethodGet, baseURL+"/api/v1/admin/blocklist/status", nil)
	if err != nil {
		return status, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return status, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(resp.Body)
		return status, fmt.Errorf("blocklist status = %d (%s)", resp.StatusCode, raw)
	}
	return status, json.NewDecoder(resp.Body).Decode(&status)
}

// requestBlocklistSync posts a sync request and expects 202.
func requestBlocklistSync(baseURL, token string, request contract.BlocklistSyncRequest) error {
	body, _ := json.Marshal(request)
	req, err := http.NewRequest(http.MethodPost, baseURL+"/api/v1/admin/blocklist/sync", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusAccepted {
		raw, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("blocklist sync %+v = %d (%s)", request, resp.StatusCode, raw)
	}
	return nil
}

// blocklistEcosystemOf returns one ecosystem's row of a status.
func blocklistEcosystemOf(status contract.BlocklistStatus, name string) (contract.BlocklistEcosystem, bool) {
	for _, ecosystem := range status.Ecosystems {
		if ecosystem.Ecosystem == name {
			return ecosystem, true
		}
	}
	return contract.BlocklistEcosystem{}, false
}

// waitForBlocklist polls the status until done holds for every named
// ecosystem.
func waitForBlocklist(baseURL, token string, timeout time.Duration, done func(contract.BlocklistEcosystem) bool, ecosystems ...string) error {
	deadline := time.Now().Add(timeout)
	for {
		status, err := blocklistStatusAt(baseURL, token)
		if err != nil {
			return err
		}
		pending := ""
		for _, name := range ecosystems {
			ecosystem, ok := blocklistEcosystemOf(status, name)
			if !ok || !done(ecosystem) {
				pending = fmt.Sprintf("%s: %+v", name, ecosystem)
				break
			}
		}
		if pending == "" {
			return nil
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("blocklist never reached the expected state; last %s", pending)
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// waitForStatus polls GET url until it answers want.
func waitForStatus(t *testing.T, url string, want int) string {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for {
		resp, err := http.Get(url)
		if err != nil {
			t.Fatalf("GET %s: %v", url, err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode == want {
			return string(body)
		}
		if time.Now().After(deadline) {
			t.Fatalf("GET %s never answered %d: last status %d body %s", url, want, resp.StatusCode, body)
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func fetchBlocked(t *testing.T) (*http.Response, string) {
	t.Helper()
	url := npmVersionTarballURL(t, "malicious-pkg", "1.0.0")
	deadline := time.Now().Add(15 * time.Second)
	for {
		resp, err := http.Get(url)
		if err != nil {
			t.Fatalf("GET %s: %v", url, err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode == http.StatusUnavailableForLegalReasons {
			return resp, string(body)
		}
		if time.Now().After(deadline) {
			t.Fatalf("blocklist sync never took effect: last status %d body %s", resp.StatusCode, string(body))
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func TestBlocklist_MaliciousVersionBlockedEndToEnd(t *testing.T) {
	resp, body := fetchBlocked(t)

	var payload struct {
		Code      string `json:"code"`
		Message   string `json:"message"`
		Ecosystem string `json:"ecosystem"`
		Package   string `json:"package"`
		Version   string `json:"version"`
	}
	if err := json.Unmarshal([]byte(body), &payload); err != nil {
		t.Fatalf("451 body is not JSON: %v (%s)", err, body)
	}
	if payload.Code != "MALICIOUS_BLOCKED" {
		t.Errorf("code = %q, want MALICIOUS_BLOCKED (body %s)", payload.Code, body)
	}
	if !strings.Contains(payload.Message, "MAL-2026-0001") {
		t.Errorf("message should cite the advisory id: %s", payload.Message)
	}
	if payload.Package != "malicious-pkg" || payload.Version != "1.0.0" {
		t.Errorf("unexpected payload: %+v", payload)
	}
	_ = resp
}

func TestBlocklist_DisabledAgeGateDoesNotBypassMalware(t *testing.T) {
	// The test config disables the minimum-release-age gate — if the malware
	// gate depended on that switch, this request would be served. Any different
	// version must also block (the advisory covers all versions).
	url := npmVersionTarballURL(t, "malicious-pkg", "9.9.9")
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusUnavailableForLegalReasons {
		body, _ := io.ReadAll(resp.Body)
		t.Fatalf("status = %d, want 451 (body %s)", resp.StatusCode, body)
	}
}

func TestBlocklist_CleanPackageStillServes(t *testing.T) {
	// The regular npm test package must be unaffected by the blocklist.
	resp, err := http.Get(npmVersionTarballURL(t, "testpkg", "1.0.0"))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("clean package status = %d, want 200", resp.StatusCode)
	}
}

func TestBlocklist_AdminStatusReportsEachEcosystem(t *testing.T) {
	status, err := blocklistStatusAt(depsiloURL, loginAdmin(t))
	if err != nil {
		t.Fatal(err)
	}
	if !status.Enabled || status.Mode != "block" || status.Offline {
		t.Errorf("status = %+v", status)
	}
	if status.Source != strings.TrimRight(mockServer.URL(), "/") || status.SyncIntervalSeconds != 3600 {
		t.Errorf("source = %q interval = %d", status.Source, status.SyncIntervalSeconds)
	}
	// The mock bucket is on loopback, which no proxy carries.
	if status.ProxySource != contract.BlocklistProxySourceDirect || status.Proxy != "" {
		t.Errorf("proxy = %q from %q, want direct", status.Proxy, status.ProxySource)
	}
	if len(status.Ecosystems) != 8 {
		t.Errorf("ecosystems = %+v, want the eight dataset ecosystems", status.Ecosystems)
	}
	golang, _ := blocklistEcosystemOf(status, "go")
	npm, _ := blocklistEcosystemOf(status, "npm")
	for _, ecosystem := range []contract.BlocklistEcosystem{golang, npm} {
		if ecosystem.State != contract.BlocklistEcosystemStateCurrent || ecosystem.Layout != contract.BlocklistSourceLayoutFull ||
			ecosystem.ImportedAt == nil || ecosystem.DataAsOf == nil || ecosystem.CheckedAt == nil || ecosystem.NextCheckAt == nil ||
			ecosystem.BytesTotal == 0 || ecosystem.LastError != "" {
			t.Errorf("%s = %+v, want current with its data", ecosystem.Ecosystem, ecosystem)
		}
	}
	// Each archive holds its own ecosystem's advisories only.
	if golang.Entries != 1 || golang.Advisories != 1 || npm.Entries < 1 {
		t.Errorf("entries: go %d (%d advisories), npm %d", golang.Entries, golang.Advisories, npm.Entries)
	}
	if status.EntryCount < golang.Entries+npm.Entries {
		t.Errorf("entry_count = %d, below go %d + npm %d", status.EntryCount, golang.Entries, npm.Entries)
	}
}

// The first import reads the archive's end, central directory and MAL-
// members with Range requests, never the large record that sorts before them.
func TestBlocklist_ImportRangeReadsOnlyTheMalwareBlock(t *testing.T) {
	bucket := mockServer.OSV()
	requests, ranged := bucket.Requests("npm/all.zip"), bucket.RangedRequests("npm/all.zip")
	if requests == 0 || ranged != requests {
		t.Fatalf("npm/all.zip: %d requests, %d with Range; want every one ranged", requests, ranged)
	}
	if read, size := bucket.Bytes("npm/all.zip"), bucket.ArchiveSize("npm"); read*4 > int64(size) {
		t.Errorf("read %d bytes of the %d-byte npm archive, want only its end, directory and MAL- block", read, size)
	}
}

// Every dataset ecosystem waits for its first use: a Maven request activates
// Maven, whose data then downloads in the background while it is served.
func TestBlocklist_FirstUseActivatesEcosystem(t *testing.T) {
	maven, ok := blocklistEcosystemOf(initialBlocklist, "maven")
	if !ok || maven.State != contract.BlocklistEcosystemStateWaiting || maven.ActivatedAt != nil {
		t.Fatalf("maven before any request = %+v, want waiting and not activated", maven)
	}
	for _, name := range []string{"npm", "go", "pypi"} {
		if ecosystem, _ := blocklistEcosystemOf(initialBlocklist, name); ecosystem.State != contract.BlocklistEcosystemStateWaiting {
			t.Errorf("%s before any request = %+v, want waiting", name, ecosystem)
		}
	}

	// The mock's dataset marks org.evil:payload malicious. The first request
	// is served (the mock answers 404) because Maven has no data yet; it
	// activates Maven, and once the data arrives the same request is refused.
	payload := depsiloURL + "/maven/org/evil/payload/1.0.0/payload-1.0.0.jar"
	first := httpGet(t, payload)
	first.Body.Close()
	if first.StatusCode == http.StatusUnavailableForLegalReasons {
		t.Fatalf("first Maven request was refused before Maven had data")
	}
	body := waitForStatus(t, payload, http.StatusUnavailableForLegalReasons)
	if !strings.Contains(body, "MALICIOUS_BLOCKED") || !strings.Contains(body, "MAL-2026-0004") {
		t.Errorf("Maven refusal = %s", body)
	}
	status, err := blocklistStatusAt(depsiloURL, loginAdmin(t))
	if err != nil {
		t.Fatal(err)
	}
	if maven, _ := blocklistEcosystemOf(status, "maven"); maven.ActivatedAt == nil || maven.ImportedAt == nil {
		t.Errorf("maven after its first use = %+v, want activated and imported", maven)
	}
}

// An advisory added to the dataset blocks after Sync now, which reads the
// change feed and the new record instead of the archive, and blocks a
// version that is already cached.
func TestBlocklist_AdditionBlocksAfterSyncNow(t *testing.T) {
	tarball := npmVersionTarballURL(t, "fresh-malware", "1.0.0")
	if body := waitForStatus(t, tarball, http.StatusOK); body != "FAKE_NPM_TARBALL_fresh-malware" {
		t.Fatalf("fresh-malware before its advisory = %q", body)
	}
	bucket := mockServer.OSV()
	archiveBytes := bucket.Bytes("npm/all.zip")
	bucket.PutMalicious("npm", "MAL-2026-0100", "fresh-malware")
	if err := requestBlocklistSync(depsiloURL, loginAdmin(t), contract.BlocklistSyncRequest{Ecosystem: "npm"}); err != nil {
		t.Fatal(err)
	}
	body := waitForStatus(t, tarball, http.StatusUnavailableForLegalReasons)
	if !strings.Contains(body, "MAL-2026-0100") {
		t.Errorf("refusal = %s, want the new advisory", body)
	}
	if bucket.Requests("npm/MAL-2026-0100.json") == 0 {
		t.Error("the new record was never fetched")
	}
	if read := bucket.Bytes("npm/all.zip"); read != archiveBytes {
		t.Errorf("the change check read %d archive bytes, want none", read-archiveBytes)
	}
}

// A withdrawn advisory stops blocking after the next check.
func TestBlocklist_WithdrawalUnblocks(t *testing.T) {
	tarball := npmVersionTarballURL(t, "retracted-pkg", "1.0.0")
	waitForStatus(t, tarball, http.StatusUnavailableForLegalReasons)
	mockServer.OSV().Withdraw("npm", "MAL-2026-0003")
	if err := requestBlocklistSync(depsiloURL, loginAdmin(t), contract.BlocklistSyncRequest{Ecosystem: "npm"}); err != nil {
		t.Fatal(err)
	}
	if body := waitForStatus(t, tarball, http.StatusOK); body != "FAKE_NPM_TARBALL_retracted-pkg" {
		t.Errorf("retracted-pkg after the withdrawal = %q", body)
	}
}

// [egress] upstream_proxy also carries the blocklist sync: the mirror's host
// name resolves only through the test's proxy, which forwards to the mock
// bucket and logs what it carried.
func TestBlocklist_EgressProxyCarriesSync(t *testing.T) {
	const mirrorHost = "osv-mirror.test"
	target, err := url.Parse(mockServer.URL())
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var carried []string
	forward := &httputil.ReverseProxy{Rewrite: func(request *httputil.ProxyRequest) {
		request.SetURL(target)
	}}
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodConnect || r.URL.Host != mirrorHost {
			http.Error(w, "this proxy carries only "+mirrorHost, http.StatusBadGateway)
			return
		}
		mu.Lock()
		carried = append(carried, r.URL.Path)
		mu.Unlock()
		forward.ServeHTTP(w, r)
	}))
	t.Cleanup(proxy.Close)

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

[auth]
jwt_secret = "integration-artifact-signing-secret-0123456789abcdef"

[egress]
upstream_proxy = %q

[supply_chain.blocklist]
enabled = true
mirror_url = "http://%s"

[[npm.upstreams]]
name = "mock"
url = %q
priority = 1
probe_mode = "passive"
`, port, filepath.Join(dir, "node.db"), filepath.Join(dir, "cache"), proxy.URL, mirrorHost, mockServer.URL())
	if err := os.WriteFile(filepath.Join(dir, "config.toml"), []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done, err := startDepsilo(ctx, dir)
	if err != nil {
		cancel()
		t.Fatalf("start the proxied instance: %v", err)
	}
	t.Cleanup(func() {
		cancel()
		if err := waitForDepsiloShutdown(done); err != nil {
			t.Errorf("stop the proxied instance: %v", err)
		}
	})
	nodeURL := fmt.Sprintf("http://127.0.0.1:%d", port)
	if err := waitForReady(nodeURL+"/ready", 20*time.Second); err != nil {
		t.Fatalf("proxied instance not ready: %v", err)
	}

	// The npm Upstream is on loopback, which the proxy never carries; the
	// first npm artifact request activates npm, whose data arrives through
	// the proxy.
	waitForStatus(t, npmVersionTarballURLAt(t, nodeURL, "malicious-pkg", "1.0.0"), http.StatusUnavailableForLegalReasons)
	mu.Lock()
	paths := strings.Join(carried, " ")
	mu.Unlock()
	for _, want := range []string{"/npm/all.zip", "/npm/modified_id.csv"} {
		if !strings.Contains(paths, want) {
			t.Errorf("the proxy carried %q, want %s among them", paths, want)
		}
	}
	token, err := loginAt(nodeURL)
	if err != nil {
		t.Fatal(err)
	}
	status, err := blocklistStatusAt(nodeURL, token)
	if err != nil {
		t.Fatal(err)
	}
	if status.ProxySource != contract.BlocklistProxySourceEgress || status.Proxy != proxy.URL || status.Source != "http://"+mirrorHost {
		t.Errorf("proxy %q from %q, source %q; want %s from egress and the mirror", status.Proxy, status.ProxySource, status.Source, proxy.URL)
	}
	if npm, _ := blocklistEcosystemOf(status, "npm"); npm.State != contract.BlocklistEcosystemStateCurrent {
		t.Errorf("npm = %+v, want current", npm)
	}
}

func TestBlocklist_OverrideLifecycle(t *testing.T) {
	// Ensure the dataset is live first.
	fetchBlocked(t)

	// Create a 24h override for the exact version…
	body := strings.NewReader(`{"ecosystem":"npm","package":"malicious-pkg","version":"1.0.0","reason":"integration test override"}`)
	resp := adminPost(t, depsiloURL+"/api/v1/admin/blocklist/overrides", body)
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create override = %d (%s)", resp.StatusCode, raw)
	}
	var ov struct {
		ID uint `json:"id"`
	}
	if err := json.Unmarshal(raw, &ov); err != nil {
		t.Fatal(err)
	}

	// …the overridden version now serves (thresholds are zero, so the
	// age quarantine won't block it either)…
	servedResp, err := http.Get(npmVersionTarballURL(t, "malicious-pkg", "1.0.0"))
	if err != nil {
		t.Fatal(err)
	}
	servedResp.Body.Close()
	if servedResp.StatusCode != http.StatusOK {
		t.Fatalf("override not honored: status = %d, want 200", servedResp.StatusCode)
	}

	// …other versions stay blocked…
	other, err := http.Get(npmVersionTarballURL(t, "malicious-pkg", "2.0.0"))
	if err != nil {
		t.Fatal(err)
	}
	other.Body.Close()
	if other.StatusCode != http.StatusUnavailableForLegalReasons {
		t.Errorf("other version = %d, want 451", other.StatusCode)
	}

	// …and revoking restores the block. adminDelete has no body
	// support, so build the request by hand with the cached token.
	req, _ := http.NewRequest(http.MethodDelete,
		fmt.Sprintf("%s/api/v1/admin/blocklist/overrides/%d", depsiloURL, ov.ID),
		strings.NewReader(`{"reason":"test cleanup"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+loginAdmin(t))
	delResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	delResp.Body.Close()
	if delResp.StatusCode != http.StatusOK {
		t.Fatalf("revoke = %d", delResp.StatusCode)
	}
	reblocked, err := http.Get(npmVersionTarballURL(t, "malicious-pkg", "1.0.0"))
	if err != nil {
		t.Fatal(err)
	}
	reblocked.Body.Close()
	if reblocked.StatusCode != http.StatusUnavailableForLegalReasons {
		t.Errorf("after revoke = %d, want 451", reblocked.StatusCode)
	}
}

func TestBlocklist_GoModuleBlocked(t *testing.T) {
	// Go has threshold 0 (no age quarantine by design) — the malware
	// gate must fire anyway, and the GOPROXY "!e" escaping must decode
	// before matching ("!evil" would otherwise never hit the row).
	fetchBlocked(t) // dataset live
	resp, err := http.Get(depsiloURL + "/go/github.com/evil/module/@v/v1.0.0.zip")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusUnavailableForLegalReasons {
		t.Fatalf("status = %d, want 451 (body %s)", resp.StatusCode, body)
	}
	if !strings.Contains(string(body), "MALICIOUS_BLOCKED") {
		t.Errorf("body should carry MALICIOUS_BLOCKED: %s", body)
	}
}

func TestBlocklist_GoCleanModuleServes(t *testing.T) {
	resp, err := http.Get(depsiloURL + "/go/github.com/test/mod/@v/v1.0.0.zip")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("clean module = %d, want 200", resp.StatusCode)
	}
}

func TestBlocklist_OverrideRejectsUnknownEcosystem(t *testing.T) {
	// OSV spellings must be rejected (or canonicalized) — a 201 for
	// "PyPI" that never matches would be a silently dead exemption.
	body := strings.NewReader(`{"ecosystem":"crates.io","package":"x","reason":"typo test"}`)
	resp := adminPost(t, depsiloURL+"/api/v1/admin/blocklist/overrides", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		raw, _ := io.ReadAll(resp.Body)
		t.Fatalf("unknown ecosystem = %d, want 400 (%s)", resp.StatusCode, raw)
	}
}

// A change feed that answers 404 for a while, as one behind a mirror being
// updated, a CDN or a proxy can, fails the checks that meet it: npm keeps
// blocking with its data, downloads nothing from the archive and stays on its
// feed, and the first check after the feed answers again is current.
func TestBlocklist_FeedOutageKeepsTheFeed(t *testing.T) {
	fetchBlocked(t)
	bucket := mockServer.OSV()
	token := loginAdmin(t)
	archiveBytes := bucket.Bytes("npm/all.zip")
	bucket.SetMissing("npm/modified_id.csv", true)
	t.Cleanup(func() { bucket.SetMissing("npm/modified_id.csv", false) })
	if err := requestBlocklistSync(depsiloURL, token, contract.BlocklistSyncRequest{Ecosystem: "npm"}); err != nil {
		t.Fatal(err)
	}
	if err := waitForBlocklist(depsiloURL, token, 15*time.Second, func(npm contract.BlocklistEcosystem) bool {
		return npm.State == contract.BlocklistEcosystemStateFailing
	}, "npm"); err != nil {
		t.Fatal(err)
	}
	status, err := blocklistStatusAt(depsiloURL, token)
	if err != nil {
		t.Fatal(err)
	}
	if npm, _ := blocklistEcosystemOf(status, "npm"); npm.Layout != contract.BlocklistSourceLayoutFull ||
		npm.ErrorKind != contract.BlocklistErrorKindMissingLayout || npm.HTTPStatus != http.StatusNotFound || npm.ImportedAt == nil {
		t.Errorf("npm during the outage = %+v, want a failed check on the feed layout with its data", npm)
	}
	fetchBlocked(t)

	bucket.SetMissing("npm/modified_id.csv", false)
	if err := requestBlocklistSync(depsiloURL, token, contract.BlocklistSyncRequest{Ecosystem: "npm"}); err != nil {
		t.Fatal(err)
	}
	if err := waitForBlocklist(depsiloURL, token, 15*time.Second, func(npm contract.BlocklistEcosystem) bool {
		return npm.State == contract.BlocklistEcosystemStateCurrent && npm.Layout == contract.BlocklistSourceLayoutFull
	}, "npm"); err != nil {
		t.Fatal(err)
	}
	if read := bucket.Bytes("npm/all.zip"); read != archiveBytes {
		t.Errorf("the outage downloaded %d archive bytes, want none", read-archiveBytes)
	}
}

// A mirror without the change feed still delivers an ecosystem's data: NuGet
// imports from its archive and blocks, while its feed checks fail and it
// stays on the feed layout until the feed has been missing for a day.
func TestBlocklist_ArchiveOnlyMirrorImportsFromTheArchive(t *testing.T) {
	bucket := mockServer.OSV()
	token := loginAdmin(t)
	bucket.SetMissing("NuGet/modified_id.csv", true)
	t.Cleanup(func() {
		bucket.SetMissing("NuGet/modified_id.csv", false)
		if err := requestBlocklistSync(depsiloURL, token, contract.BlocklistSyncRequest{Ecosystem: "nuget"}); err != nil {
			t.Error(err)
			return
		}
		if err := waitForBlocklist(depsiloURL, token, 15*time.Second, func(nuget contract.BlocklistEcosystem) bool {
			return nuget.State == contract.BlocklistEcosystemStateCurrent
		}, "nuget"); err != nil {
			t.Error(err)
		}
	})
	if err := requestBlocklistSync(depsiloURL, token, contract.BlocklistSyncRequest{Ecosystem: "nuget"}); err != nil {
		t.Fatal(err)
	}
	if err := waitForBlocklist(depsiloURL, token, 15*time.Second, func(nuget contract.BlocklistEcosystem) bool {
		return nuget.ImportedAt != nil && nuget.State == contract.BlocklistEcosystemStateFailing
	}, "nuget"); err != nil {
		t.Fatal(err)
	}
	status, err := blocklistStatusAt(depsiloURL, token)
	if err != nil {
		t.Fatal(err)
	}
	if nuget, _ := blocklistEcosystemOf(status, "nuget"); nuget.Entries != 1 || nuget.Layout != contract.BlocklistSourceLayoutFull ||
		nuget.ErrorKind != contract.BlocklistErrorKindMissingLayout {
		t.Errorf("nuget = %+v, want its archive's advisory and a failed feed check on the feed layout", nuget)
	}
	if bucket.Requests("NuGet/all.zip") == 0 {
		t.Error("the import never read the archive")
	}
}
