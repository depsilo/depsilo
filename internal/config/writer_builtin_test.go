package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWriteConfigWritesBuiltinUpstreamsScopesTrustAndAutomaticCache(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.toml")
	trusted := true
	req := SetupRequest{
		Ecosystems: map[string]EcosystemSetup{
			"pypi": {Enabled: true, BuiltinUpstreams: true},
			"apt": {Enabled: true, BuiltinUpstreams: true, Upstreams: []UpstreamSetup{{
				Name: "campus", URL: "https://mirror.campus.example", Priority: 10, Repos: []string{"debian", "debian-security"},
			}}},
			"huggingface": {Enabled: true, Upstreams: []UpstreamSetup{{
				Name: "hub", URL: "https://huggingface.co", Priority: 10, ForwardCredentials: &trusted,
			}}},
			"npm": {Enabled: false, BuiltinUpstreams: true},
		},
	}
	req.Server.Port = 23333
	req.Storage.Path = filepath.Join(dir, "cache")
	req.Egress.UpstreamProxy = " http://127.0.0.1:7897 "

	if err := WriteConfig(path, req); err != nil {
		t.Fatalf("WriteConfig: %v", err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	document := string(data)
	for _, want := range []string{
		"[pypi]\nbuiltin_upstreams = true\n",
		"[apt]\nbuiltin_upstreams = true\n",
		"[[apt.upstreams]]\nname = \"campus\"\nurl = \"https://mirror.campus.example\"\npriority = 10\nrepos = [\"debian\", \"debian-security\"]\n",
		"[[huggingface.upstreams]]\nname = \"hub\"\nurl = \"https://huggingface.co\"\npriority = 10\nforward_credentials = true\n",
		"# 0 = automatic: half of the free space on the cache disk plus what the cache holds\nmax_size_gb = 0\n",
		"[cache.ecosystem_share_percent]\nhuggingface = 60\n",
		"[egress]\n# Outbound proxy for package Upstreams, the blocklist sync and the OSV scanner\nupstream_proxy = \"http://127.0.0.1:7897\"\n",
	} {
		if !strings.Contains(document, want) {
			t.Fatalf("generated config lacks %q:\n%s", want, document)
		}
	}
	if strings.Contains(document, "[npm]") || strings.Contains(document, "[huggingface]\n") {
		t.Fatalf("generated config writes a disabled or row-only ecosystem table:\n%s", document)
	}

	cfg, err := decodeConfigDocument(data)
	if err != nil {
		t.Fatalf("decode generated config: %v\n%s", err, document)
	}
	if !cfg.PyPI.BuiltinUpstreams || !cfg.APT.BuiltinUpstreams || cfg.HuggingFace.BuiltinUpstreams {
		t.Fatalf("builtin_upstreams = pypi %v, apt %v, huggingface %v", cfg.PyPI.BuiltinUpstreams, cfg.APT.BuiltinUpstreams, cfg.HuggingFace.BuiltinUpstreams)
	}
	if got := cfg.APT.Upstreams[0].Repos; len(got) != 2 || got[1] != "debian-security" {
		t.Fatalf("apt repos = %v", got)
	}
	if cfg.Cache.MaxSizeGB != 0 || cfg.Cache.EcosystemSharePercent["huggingface"] != 60 {
		t.Fatalf("cache = %+v", cfg.Cache)
	}
	if cfg.Egress.UpstreamProxy != "http://127.0.0.1:7897" {
		t.Fatalf("egress.upstream_proxy = %q", cfg.Egress.UpstreamProxy)
	}
}

func TestWriteConfigWritesAFixedCacheSize(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.toml")
	size := 120
	req := SetupRequest{Ecosystems: map[string]EcosystemSetup{"pypi": {Enabled: true, BuiltinUpstreams: true}}}
	req.Server.Port = 23333
	req.Storage.Path = filepath.Join(dir, "cache")
	req.Cache.MaxSizeGB = &size
	if err := WriteConfig(path, req); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "\nmax_size_gb = 120\n") || strings.Contains(string(data), "[egress]") {
		t.Fatalf("generated config:\n%s", data)
	}
}
