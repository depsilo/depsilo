package server

import (
	"bytes"
	"fmt"
	"strings"
	"testing"
	"time"

	"depsilo/internal/blocklist"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/ecosystem"
)

// internal/config cannot import internal/blocklist, so the load-time floor is
// a copy that must stay equal.
func TestBlocklistSyncIntervalMinimumMatchesTheLoader(t *testing.T) {
	if config.MinBlocklistSyncInterval != blocklist.MinSyncInterval {
		t.Fatalf("config minimum %s, blocklist minimum %s", config.MinBlocklistSyncInterval, blocklist.MinSyncInterval)
	}
}

// Setup mode and the default wizard serve every setup ecosystem, so every
// dataset is served; datasets still download only when first used.
func TestSetupModeServesEveryDataset(t *testing.T) {
	var active []string
	for _, definition := range ecosystem.SetupDefinitions() {
		active = append(active, definition.Name)
	}
	if got := blocklist.ServedEcosystems(active, false); fmt.Sprint(got) != fmt.Sprint(blocklist.SyncedEcosystems()) {
		t.Fatalf("served in setup mode = %v", got)
	}
	if got := blocklist.ServedEcosystems([]string{"pypi"}, true); fmt.Sprint(got) != "[pypi]" {
		t.Fatalf("pypi with an extra index serves %v", got)
	}
}

func TestBlocklistStartupLine(t *testing.T) {
	at := time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
	imported := db.BlocklistFeed{ActivatedAt: &at, ImportedAt: &at, DataAsOf: &at}
	failing := db.BlocklistFeed{ActivatedAt: &at, LastError: "dial failed", ErrorKind: "egress_fake_ip"}
	invalid := db.BlocklistFeed{ActivatedAt: &at, ImportedAt: &at, LastError: "bad line", ErrorKind: "invalid_data"}
	for _, test := range []struct {
		name    string
		enabled bool
		offline bool
		served  []string
		states  map[string]db.BlocklistFeed
		want    string
	}{
		{"disabled", false, false, []string{"npm"}, nil, "off (supply_chain.blocklist.enabled = false)"},
		{"isolated with data", true, true, []string{"pypi"}, map[string]db.BlocklistFeed{"pypi": imported}, "isolated mode, checks use data as of 2026-12-09"},
		{"isolated without data", true, true, []string{"pypi"}, nil, "isolated mode, checks use data as of none"},
		{"nothing served", true, false, nil, nil, "no served ecosystem has a dataset"},
		{"nothing used yet", true, false, []string{"npm", "pypi"}, nil, "each ecosystem's data downloads when it is first used; packages are served meanwhile"},
		{"some current", true, false, []string{"npm", "pypi", "go"}, map[string]db.BlocklistFeed{"npm": imported, "pypi": imported}, "current for npm, PyPI; others download when first used"},
		{"all current", true, false, []string{"pypi"}, map[string]db.BlocklistFeed{"pypi": imported}, "current for PyPI"},
		{"unreachable", true, false, []string{"npm", "pypi"}, map[string]db.BlocklistFeed{"npm": failing, "pypi": imported},
			"last sync failed for npm (egress_fake_ip): set [egress] upstream_proxy or supply_chain.blocklist.mirror_url"},
		{"bad data", true, false, []string{"go"}, map[string]db.BlocklistFeed{"go": invalid}, "last sync failed for Go (invalid_data): see the blocklist status in Admin"},
	} {
		if got := blocklistStartupLine(test.enabled, test.offline, test.served, test.states); got != "Known-malicious blocklist: "+test.want {
			t.Errorf("%s: %q", test.name, got)
		}
	}
}

func TestWriteStartupSummaryPrintsTheBlocklistLine(t *testing.T) {
	stubRunningInContainer(t, false)
	summary := newStartupSummary("0.16.0", "127.0.0.1", 23333, false, "", false)
	summary.Blocklist = "Known-malicious blocklist: current for npm"
	var output bytes.Buffer
	if err := writeStartupSummary(&output, summary); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(output.String(), "✓ Cache ready\n  Known-malicious blocklist: current for npm\n\nWeb UI:") {
		t.Fatalf("summary = %q", output.String())
	}
}
