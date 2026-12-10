package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func loadDocument(t *testing.T, document string) (*Config, error) {
	t.Helper()
	setTestJWTSecret(t)
	configPath := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(configPath, []byte("config_version = 1\n[server]\nhost = \"127.0.0.1\"\n"+document), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", configPath)
	return Load()
}

func TestLoadRejectsUnusableDataSyncProxies(t *testing.T) {
	for _, key := range []struct{ section, name, full string }{
		{"[supply_chain.blocklist]", "proxy", "supply_chain.blocklist.proxy"},
		{"[security]", "proxy", "security.proxy"},
	} {
		for value, want := range map[string]string{
			// Go reads this as no URL at all; the error suggests the fix.
			"127.0.0.1:7890": `did you mean "http://127.0.0.1:7890"?`,
			// Go reads this as the scheme "localhost".
			"localhost:7890":                `did you mean "http://localhost:7890"?`,
			"http://127.0.0.1:7890/path":    "must not contain a path, query, or fragment",
			"http://127.0.0.1:7890?pac=1":   "must not contain a path, query, or fragment",
			"socks5://127.0.0.1:7891":       "must be an http:// or https:// proxy URL",
			"user:secret@proxy.corp.lan:80": "write http:// in front",
		} {
			_, err := loadDocument(t, key.section+"\n"+key.name+" = \""+value+"\"\n")
			if err == nil || !strings.Contains(err.Error(), key.full+": ") || !strings.Contains(err.Error(), want) {
				t.Errorf("%s = %q: error = %v, want %q naming the key", key.full, value, err, want)
			}
			if err != nil && strings.Contains(err.Error(), "secret") {
				t.Errorf("%s error echoes credentials: %v", key.full, err)
			}
		}
	}
	cfg, err := loadDocument(t, "[supply_chain.blocklist]\nproxy = \" http://127.0.0.1:7890 \"\n[security]\nproxy = \"https://user:secret@proxy.corp.lan:3128\"\n")
	if err != nil {
		t.Fatalf("valid proxies refused: %v", err)
	}
	if cfg.SupplyChain.Blocklist.Proxy != "http://127.0.0.1:7890" {
		t.Fatalf("blocklist proxy = %q, want it trimmed", cfg.SupplyChain.Blocklist.Proxy)
	}
}

func TestLoadRejectsUnusableDataSyncSources(t *testing.T) {
	for _, key := range []struct{ section, name, full string }{
		{"[supply_chain.blocklist]", "mirror_url", "supply_chain.blocklist.mirror_url"},
		{"[security]", "osv_api_url", "security.osv_api_url"},
	} {
		for _, value := range []string{"mirror.lan/osv", "ftp://mirror.lan/osv", "https://mirror.lan/osv?token=secret", "https://mirror.lan/osv#top", "https:///osv"} {
			_, err := loadDocument(t, key.section+"\n"+key.name+" = \""+value+"\"\n")
			if err == nil || !strings.Contains(err.Error(), key.full+": ") || strings.Contains(err.Error(), "secret") {
				t.Errorf("%s = %q: error = %v, want a refusal naming the key without the URL", key.full, value, err)
			}
		}
	}
	// A base path and credentials are allowed: an internal mirror may need both.
	if _, err := loadDocument(t, "[supply_chain.blocklist]\nmirror_url = \"https://user:secret@mirror.lan/osv/\"\n[security]\nosv_api_url = \"http://osv.lan:8080/api\"\n"); err != nil {
		t.Fatalf("valid sources refused: %v", err)
	}
}

func TestLoadEnforcesTheBlocklistSyncIntervalMinimum(t *testing.T) {
	for value, want := range map[string]string{
		"14m":      "below the 15m0s minimum",
		"1m":       "below the 15m0s minimum",
		"nonsense": "is not a duration",
	} {
		if _, err := loadDocument(t, "[supply_chain.blocklist]\nsync_interval = \""+value+"\"\n"); err == nil ||
			!strings.Contains(err.Error(), "supply_chain.blocklist.sync_interval: ") || !strings.Contains(err.Error(), want) {
			t.Errorf("sync_interval = %q: error = %v, want %q", value, err, want)
		}
	}
	for _, value := range []string{"15m", "1h", "6h"} {
		if _, err := loadDocument(t, "[supply_chain.blocklist]\nsync_interval = \""+value+"\"\n"); err != nil {
			t.Errorf("sync_interval = %q refused: %v", value, err)
		}
	}
}
