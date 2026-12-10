package config

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func TestSettingsSnapshotDefaultsAreCompleteAndCompact(t *testing.T) {
	cfg, err := decodeConfigDocument(nil)
	if err != nil {
		t.Fatal(err)
	}
	got := SettingsSnapshotFromConfig(cfg)
	if got.Server.LogLevel != "info" || got.Cache.MetadataTTL != "5m" || got.Auth.TokenTTL != "168h" {
		t.Fatalf("unexpected defaults: %+v", got)
	}
	if len(AllSettingPaths()) != 10 || len(EditableSettingPaths()) != 5 || len(RestartSettingPaths()) != 4 {
		t.Fatalf("path counts = %d/%d/%d", len(AllSettingPaths()), len(EditableSettingPaths()), len(RestartSettingPaths()))
	}
}

func TestSettingPathOrdersAreCanonicalAndDefensive(t *testing.T) {
	tests := []struct {
		name string
		get  func() []SettingPath
		want []SettingPath
	}{
		{
			name: "all",
			get:  AllSettingPaths,
			want: []SettingPath{
				SettingServerHost,
				SettingServerPort,
				SettingServerLogLevel,
				SettingDatabaseDriver,
				SettingStorageType,
				SettingStoragePath,
				SettingCacheMaxSizeGB,
				SettingCacheMetadataTTL,
				SettingCacheLRUThreshold,
				SettingAuthTokenTTL,
			},
		},
		{
			name: "editable",
			get:  EditableSettingPaths,
			want: []SettingPath{
				SettingServerLogLevel,
				SettingCacheMaxSizeGB,
				SettingCacheMetadataTTL,
				SettingCacheLRUThreshold,
				SettingAuthTokenTTL,
			},
		},
		{
			name: "restart",
			get:  RestartSettingPaths,
			want: []SettingPath{
				SettingCacheMaxSizeGB,
				SettingCacheMetadataTTL,
				SettingCacheLRUThreshold,
				SettingAuthTokenTTL,
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := tt.get()
			if !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("paths = %v, want %v", got, tt.want)
			}
			got[0] = "mutated"
			if fresh := tt.get(); !reflect.DeepEqual(fresh, tt.want) {
				t.Fatalf("fresh paths changed through caller mutation: %v", fresh)
			}
		})
	}
}

func TestSettingsPatchEntriesUseCanonicalEditableOrder(t *testing.T) {
	logLevel := "warn"
	maxSize := 8
	metadataTTL := "10m"
	lruThreshold := 80
	tokenTTL := "24h"

	patch := SettingsPatch{
		Server: &SettingsServerPatch{LogLevel: &logLevel},
		Cache: &SettingsCachePatch{
			MaxSizeGB:    &maxSize,
			MetadataTTL:  &metadataTTL,
			LRUThreshold: &lruThreshold,
		},
		Auth: &SettingsAuthPatch{TokenTTL: &tokenTTL},
	}

	entries := patch.entries()
	got := make([]SettingPath, len(entries))
	for i, entry := range entries {
		got[i] = entry.path
	}
	if want := EditableSettingPaths(); !reflect.DeepEqual(got, want) {
		t.Fatalf("entry paths = %v, want %v", got, want)
	}
}

func TestLoadAcceptsMixedHourMinuteDurations(t *testing.T) {
	tests := []struct {
		name string
		raw  string
		want string
	}{
		{name: "ninety minutes", raw: "90m", want: "1h30m"},
		{name: "eighty minutes", raw: "80m", want: "1h20m"},
		{name: "one hour ten minutes", raw: "1h10m", want: "1h10m"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			setTestJWTSecret(t)
			path := filepath.Join(t.TempDir(), "config.toml")
			contents := []byte("[cache]\nmetadata_ttl = \"" + tt.raw + "\"\n")
			if err := os.WriteFile(path, contents, 0o600); err != nil {
				t.Fatal(err)
			}
			t.Setenv("DEPSILO_CONFIG", path)

			cfg, err := Load()
			if err != nil {
				t.Fatalf("Load() rejected valid duration %q: %v", tt.raw, err)
			}
			if got := SettingsSnapshotFromConfig(cfg).Cache.MetadataTTL; got != tt.want {
				t.Fatalf("MetadataTTL = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestValidateSettingsSnapshotRejectsInvalidEditableValues(t *testing.T) {
	cfg, err := decodeConfigDocument(nil)
	if err != nil {
		t.Fatal(err)
	}
	valid := SettingsSnapshotFromConfig(cfg)
	tests := []struct {
		name   string
		mutate func(*SettingsSnapshot)
	}{
		{"log level", func(s *SettingsSnapshot) { s.Server.LogLevel = "trace" }},
		{"negative max size", func(s *SettingsSnapshot) { s.Cache.MaxSizeGB = -1 }},
		{"metadata duration", func(s *SettingsSnapshot) { s.Cache.MetadataTTL = "tomorrow" }},
		{"zero metadata duration", func(s *SettingsSnapshot) { s.Cache.MetadataTTL = "0s" }},
		{"lru low", func(s *SettingsSnapshot) { s.Cache.LRUThreshold = 0 }},
		{"lru high", func(s *SettingsSnapshot) { s.Cache.LRUThreshold = 101 }},
		{"never token", func(s *SettingsSnapshot) { s.Auth.TokenTTL = "never" }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			candidate := valid
			tt.mutate(&candidate)
			if err := ValidateSettingsSnapshot(candidate); err == nil {
				t.Fatal("expected validation error")
			}
		})
	}
}

func TestLoadReadsSettingsWrittenToDisk(t *testing.T) {
	setTestJWTSecret(t)
	path := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(path, []byte("[server]\nlog_level = \"warn\"\n[cache]\nmax_size_gb = 8\nmetadata_ttl = \"10m\"\nlru_threshold = 80\n[auth]\ntoken_ttl = \"24h\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", path)
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if got := SettingsSnapshotFromConfig(cfg); !reflect.DeepEqual(got.Cache, SettingsCacheSnapshot{MaxSizeGB: 8, MetadataTTL: "10m", LRUThreshold: 80}) {
		t.Fatalf("cache = %+v", got.Cache)
	}
}

// The cache keys that 0.16.0 removed or renamed stop startup with the
// unknown-key error instead of being ignored.
func TestLoadRejectsRemovedCacheFreshnessKeys(t *testing.T) {
	for _, contents := range []string{
		"[cache]\nttl_blob = \"72h\"\n",
		"[cache]\nttl_index = \"5m\"\n",
		"[supply_chain.tamper_detection]\nimmutable_threshold_seconds = 3600\n",
	} {
		setTestJWTSecret(t)
		path := filepath.Join(t.TempDir(), "config.toml")
		if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("DEPSILO_CONFIG", path)
		if _, err := Load(); err == nil {
			t.Fatalf("Load accepted %q", contents)
		}
	}
}

func TestLoadDefaultsAndOverridesTheMetadataTTL(t *testing.T) {
	setTestJWTSecret(t)
	path := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(path, []byte(""), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", path)
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Cache.MetadataTTL != 5*time.Minute {
		t.Fatalf("default metadata TTL = %v, want 5m", cfg.Cache.MetadataTTL)
	}
	t.Setenv("DEPSILO_CACHE_METADATA_TTL", "2m")
	if cfg, err = Load(); err != nil || cfg.Cache.MetadataTTL != 2*time.Minute {
		t.Fatalf("env metadata TTL = %v, %v; want 2m", cfg.Cache.MetadataTTL, err)
	}
	t.Setenv("DEPSILO_CACHE_METADATA_TTL", "0s")
	if _, err = Load(); err == nil {
		t.Fatal("a zero metadata TTL was accepted")
	}
}
