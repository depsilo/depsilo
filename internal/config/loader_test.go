package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/spf13/viper"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
)

func setTestJWTSecret(t *testing.T) {
	t.Helper()
	t.Setenv("DEPSILO_AUTH_JWT_SECRET", "test-only-0123456789abcdef0123456789abcdef")
}

func TestLoadMissingConfigUsesHomeStateDefaultsWithoutBlockingEnvironmentOverrides(t *testing.T) {
	home := t.TempDir()
	t.Chdir(t.TempDir())
	t.Setenv("HOME", home)
	t.Setenv("DEPSILO_CONFIG", "")
	t.Setenv("DEPSILO_SERVER_HOST", "")
	t.Setenv("DEPSILO_DATABASE_DSN", filepath.Join(home, "custom", "database.db"))
	t.Setenv("DEPSILO_STORAGE_PATH", filepath.Join(home, "custom", "package-cache"))
	t.Setenv("DEPSILO_COMPILE_CACHE_STORAGE_PATH", filepath.Join(home, "custom", "compile-cache"))
	t.Setenv("DEPSILO_BOOTSTRAP_TOKEN", "test-bootstrap-token-0123456789")
	setTestJWTSecret(t)

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load without config: %v", err)
	}
	if !cfg.IsDefault {
		t.Fatal("Load without config did not report default setup state")
	}
	if cfg.BootstrapTokenGenerated {
		t.Fatal("explicit DEPSILO_BOOTSTRAP_TOKEN was marked safe to reveal")
	}
	if got, want := cfg.ConfigPath, filepath.Join(home, ".depsilo", "config.toml"); got != want {
		t.Errorf("ConfigPath = %q, want %q", got, want)
	}
	if got, want := cfg.Server.Host, "127.0.0.1"; got != want {
		t.Errorf("Server.Host = %q, want %q", got, want)
	}
	if got, want := cfg.Database.DSN, filepath.Join(home, "custom", "database.db"); got != want {
		t.Errorf("Database.DSN = %q, want environment override %q", got, want)
	}
	if got, want := cfg.Storage.Path, filepath.Join(home, "custom", "package-cache"); got != want {
		t.Errorf("Storage.Path = %q, want environment override %q", got, want)
	}
	if got, want := cfg.CompileCache.Storage.Path, filepath.Join(home, "custom", "compile-cache"); got != want {
		t.Errorf("CompileCache.Storage.Path = %q, want environment override %q", got, want)
	}
}

func TestLoadForServerMissingConfigPlacesAllLocalStateUnderHome(t *testing.T) {
	home := t.TempDir()
	t.Chdir(t.TempDir())
	t.Setenv("HOME", home)
	t.Setenv("DEPSILO_CONFIG", "")
	t.Setenv("DEPSILO_SERVER_HOST", "")
	t.Setenv("DEPSILO_DATABASE_DSN", "")
	t.Setenv("DEPSILO_STORAGE_PATH", "")
	t.Setenv("DEPSILO_COMPILE_CACHE_STORAGE_PATH", "")
	t.Setenv("DEPSILO_BOOTSTRAP_TOKEN", "")
	setTestJWTSecret(t)

	cfg, err := LoadForServer()
	if err != nil {
		t.Fatalf("Load without config: %v", err)
	}
	if !cfg.BootstrapTokenGenerated || len(cfg.BootstrapToken) < 24 {
		t.Fatalf("automatic bootstrap token was not marked for the first-run summary")
	}
	stateDir := filepath.Join(home, ".depsilo")
	if got, want := cfg.Database.DSN, filepath.Join(stateDir, "data", "depsilo.db"); got != want {
		t.Errorf("Database.DSN = %q, want %q", got, want)
	}
	if got, want := cfg.Storage.Path, filepath.Join(stateDir, "data", "cache"); got != want {
		t.Errorf("Storage.Path = %q, want %q", got, want)
	}
	if got, want := cfg.CompileCache.Storage.Path, filepath.Join(stateDir, "data", "compile-cache"); got != want {
		t.Errorf("CompileCache.Storage.Path = %q, want %q", got, want)
	}
}

func TestMarkSetupPendingUsesBootstrapTokenPolicy(t *testing.T) {
	t.Setenv("DEPSILO_BOOTSTRAP_TOKEN", "recovery-bootstrap-token-0123456789")
	cfg := &Config{IsDefault: false, BootstrapToken: "stale"}
	if err := MarkSetupPending(cfg); err != nil {
		t.Fatalf("MarkSetupPending: %v", err)
	}
	if !cfg.IsDefault || cfg.BootstrapToken != "recovery-bootstrap-token-0123456789" || cfg.BootstrapTokenGenerated {
		t.Fatalf("setup state = %#v", cfg)
	}
}

// A preset bootstrap token is not rotated and authorizes creating the first
// administrator. Length alone does not make it hard to guess.
func TestLoadForServerRejectsPredictablePresetBootstrapToken(t *testing.T) {
	for _, test := range []struct {
		name    string
		token   string
		wantErr bool
	}{
		{name: "one repeated character", token: strings.Repeat("a", 24), wantErr: true},
		{name: "seven distinct characters", token: strings.Repeat("abcdefg", 5), wantErr: true},
		{name: "eight distinct characters", token: strings.Repeat("abcdefgh", 3)},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Chdir(t.TempDir())
			t.Setenv("HOME", t.TempDir())
			t.Setenv("DEPSILO_CONFIG", "")
			t.Setenv("DEPSILO_SERVER_HOST", "")
			t.Setenv("DEPSILO_DATABASE_DSN", "")
			t.Setenv("DEPSILO_STORAGE_PATH", "")
			t.Setenv("DEPSILO_COMPILE_CACHE_STORAGE_PATH", "")
			t.Setenv("DEPSILO_BOOTSTRAP_TOKEN", test.token)
			setTestJWTSecret(t)

			cfg, err := LoadForServer()
			if !test.wantErr {
				if err != nil || cfg.BootstrapToken != test.token || cfg.BootstrapTokenGenerated {
					t.Fatalf("LoadForServer = (%#v, %v), want the preset token accepted", cfg, err)
				}
				return
			}
			if err == nil {
				t.Fatal("LoadForServer accepted a predictable preset bootstrap token")
			}
			for _, fragment := range []string{"DEPSILO_BOOTSTRAP_TOKEN", "fewer than 8 distinct characters", "random value of 32 bytes or more"} {
				if !strings.Contains(err.Error(), fragment) {
					t.Errorf("error %q missing %q", err, fragment)
				}
			}
			if strings.Contains(err.Error(), test.token) {
				t.Fatalf("error disclosed the rejected token: %v", err)
			}
		})
	}
}

func TestMarkSetupPendingRejectsPredictablePresetBootstrapToken(t *testing.T) {
	t.Setenv("DEPSILO_BOOTSTRAP_TOKEN", strings.Repeat("a", 24))
	cfg := &Config{}
	if err := MarkSetupPending(cfg); err == nil || !strings.Contains(err.Error(), "distinct characters") {
		t.Fatalf("MarkSetupPending error = %v, want the predictable-token rejection", err)
	}
	if cfg.IsDefault || cfg.BootstrapToken != "" {
		t.Fatalf("a rejected token still reopened setup: %#v", cfg)
	}
}

func TestLoadMissingExplicitSetupPathUsesFirstRunDefaults(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state", "config")
	t.Setenv("DEPSILO_CONFIG", path)
	t.Setenv("DEPSILO_BOOTSTRAP_TOKEN", "explicit-path-bootstrap-token-012345")
	t.Setenv("DEPSILO_DATABASE_DSN", "")
	t.Setenv("DEPSILO_STORAGE_PATH", "")
	t.Setenv("DEPSILO_COMPILE_CACHE_STORAGE_PATH", "")
	t.Setenv("DEPSILO_DISTRIBUTION_STORAGE_PATH", "")
	setTestJWTSecret(t)

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load missing explicit setup path: %v", err)
	}
	if !cfg.IsDefault || cfg.ConfigPath != path {
		t.Fatalf("first-run config state = %#v", cfg)
	}
	// The first run keeps its state where setup will write the file, beside
	// the signing key that already goes there.
	assertStatePathsIn(t, cfg, filepath.Dir(path))
}

func assertStatePathsIn(t *testing.T, cfg *Config, stateDirectory string) {
	t.Helper()
	data := filepath.Join(stateDirectory, "data")
	for _, path := range []struct{ name, got, want string }{
		{"database.dsn", cfg.Database.DSN, filepath.Join(data, "depsilo.db")},
		{"storage.path", cfg.Storage.Path, filepath.Join(data, "cache")},
		{"compile_cache.storage.path", cfg.CompileCache.Storage.Path, filepath.Join(data, "compile-cache")},
		{"distribution.storage.path", cfg.Distribution.Storage.Path, filepath.Join(data, "distribution")},
	} {
		if path.got != path.want {
			t.Errorf("%s = %q, want %q", path.name, path.got, path.want)
		}
	}
}

// A hand-written or setup-written config.toml that leaves a state path out
// keeps that state in data/ beside the file, whatever the working directory.
// The official container image starts in /app, which its service user cannot
// write, and a binary started from another directory must find the same
// instance. Before this, enabling dependency sets with a bare
// "[distribution] enabled = true" put the store into ./data/distribution.
func TestLoadKeepsStatePathsLeftOutOfTheConfigBesideIt(t *testing.T) {
	setTestJWTSecret(t)
	for _, name := range []string{"DATABASE_DSN", "STORAGE_PATH", "COMPILE_CACHE_STORAGE_PATH", "DISTRIBUTION_STORAGE_PATH", "DISTRIBUTION_ENABLED"} {
		t.Setenv("DEPSILO_"+name, "")
	}
	stateDirectory := filepath.Join(t.TempDir(), "state")
	configPath := filepath.Join(stateDirectory, "config.toml")
	write := func(document string) {
		t.Helper()
		if err := os.MkdirAll(stateDirectory, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(configPath, []byte(document), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	working := t.TempDir()
	t.Chdir(working)
	t.Setenv("HOME", t.TempDir())

	for name, locate := range map[string]func(){
		"named by DEPSILO_CONFIG": func() { t.Setenv("DEPSILO_CONFIG", configPath) },
		// Relative to the working directory, as a shell resolves it.
		"named relative to the working directory": func() {
			relative, err := filepath.Rel(working, configPath)
			if err != nil {
				t.Fatal(err)
			}
			t.Setenv("DEPSILO_CONFIG", relative)
		},
	} {
		t.Run(name, func(t *testing.T) {
			locate()
			write("config_version = 1\n\n[distribution]\nenabled = true\n")
			cfg, err := Load()
			if err != nil {
				t.Fatalf("Load: %v", err)
			}
			if cfg.IsDefault || !cfg.Distribution.Enabled {
				t.Fatalf("loaded config = %+v", cfg)
			}
			assertStatePathsIn(t, cfg, stateDirectory)
		})
	}

	t.Run("found in the default state directory", func(t *testing.T) {
		home := t.TempDir()
		t.Setenv("HOME", home)
		t.Setenv("DEPSILO_CONFIG", "")
		defaultState := filepath.Join(home, ".depsilo")
		if err := os.MkdirAll(defaultState, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(defaultState, "config.toml"), []byte("config_version = 1\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load: %v", err)
		}
		assertStatePathsIn(t, cfg, defaultState)
	})

	t.Run("written values and the environment still win", func(t *testing.T) {
		t.Setenv("DEPSILO_CONFIG", configPath)
		elsewhere := t.TempDir()
		write("config_version = 1\n\n[storage]\npath = '" + filepath.ToSlash(filepath.Join(elsewhere, "cache")) + "'\n\n" +
			"[distribution]\nenabled = true\n\n[distribution.storage]\npath = 'retained'\n")
		t.Setenv("DEPSILO_DATABASE_DSN", filepath.Join(elsewhere, "depsilo.db"))
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load: %v", err)
		}
		if cfg.Storage.Path != filepath.Join(elsewhere, "cache") || cfg.Database.DSN != filepath.Join(elsewhere, "depsilo.db") {
			t.Errorf("storage.path = %q, database.dsn = %q; want the file's and the environment's values", cfg.Storage.Path, cfg.Database.DSN)
		}
		// A relative value keeps its documented meaning: the working directory.
		if cfg.Distribution.Storage.Path != "retained" {
			t.Errorf("distribution.storage.path = %q, want the relative value as written", cfg.Distribution.Storage.Path)
		}
		if got, want := cfg.CompileCache.Storage.Path, filepath.Join(stateDirectory, "data", "compile-cache"); got != want {
			t.Errorf("compile_cache.storage.path = %q, want %q", got, want)
		}
	})

	// Loading never creates state.
	if _, err := os.Stat(filepath.Join(stateDirectory, "data")); !os.IsNotExist(err) {
		t.Fatalf("loading the configuration created %s: %v", filepath.Join(stateDirectory, "data"), err)
	}
}

func TestLoadEnvironmentOverridesWizardStoragePaths(t *testing.T) {
	setTestJWTSecret(t)
	configPath := filepath.Join(t.TempDir(), "config.toml")
	contents := []byte(`[database]
driver = "sqlite"
dsn = "./data/depsilo.db"

[storage]
type = "local"
path = "./data/cache"
`)
	if err := os.WriteFile(configPath, contents, 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}

	t.Setenv("DEPSILO_CONFIG", configPath)
	t.Setenv("DEPSILO_DATABASE_DSN", "/root/.depsilo/data/depsilo.db")
	t.Setenv("DEPSILO_STORAGE_PATH", "/root/.depsilo/data/cache")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if got, want := cfg.Database.DSN, "/root/.depsilo/data/depsilo.db"; got != want {
		t.Errorf("Database.DSN = %q, want %q", got, want)
	}
	if got, want := cfg.Storage.Path, "/root/.depsilo/data/cache"; got != want {
		t.Errorf("Storage.Path = %q, want %q", got, want)
	}
	if cfg.SupplyChain.MinReleaseAgeEnabled {
		t.Fatal("an omitted minimum release age switch must leave the gate off")
	}
}

func TestLoadS3StorageFieldsFromEnvironment(t *testing.T) {
	for _, testCase := range []struct {
		name      string
		env       map[string]string
		secretEnv string
		secret    string
		want      StorageConfig
		storage   func(*Config) StorageConfig
	}{
		{
			name: "package storage",
			env: map[string]string{
				"DEPSILO_STORAGE_TYPE":       "s3",
				"DEPSILO_STORAGE_BUCKET":     "env-package-bucket",
				"DEPSILO_STORAGE_ENDPOINT":   "https://s3.env.example.test",
				"DEPSILO_STORAGE_REGION":     "eu-west-1",
				"DEPSILO_STORAGE_ACCESS_KEY": "env-package-access",
			},
			secretEnv: "DEPSILO_STORAGE_SECRET_KEY",
			secret:    "env-package-secret-not-for-logs",
			want: StorageConfig{
				Type: "s3", Bucket: "env-package-bucket", Endpoint: "https://s3.env.example.test",
				Region: "eu-west-1", AccessKey: "env-package-access",
			},
			storage: func(cfg *Config) StorageConfig { return cfg.Storage },
		},
		{
			name: "compiler-cache storage",
			env: map[string]string{
				"DEPSILO_COMPILE_CACHE_ENABLED":            "true",
				"DEPSILO_COMPILE_CACHE_PUBLIC_URL":         "http://127.0.0.1:23333",
				"DEPSILO_COMPILE_CACHE_STORAGE_TYPE":       "s3",
				"DEPSILO_COMPILE_CACHE_STORAGE_BUCKET":     "env-compile-bucket",
				"DEPSILO_COMPILE_CACHE_STORAGE_ENDPOINT":   "https://s3.env.example.test",
				"DEPSILO_COMPILE_CACHE_STORAGE_REGION":     "ap-southeast-1",
				"DEPSILO_COMPILE_CACHE_STORAGE_ACCESS_KEY": "env-compile-access",
			},
			secretEnv: "DEPSILO_COMPILE_CACHE_STORAGE_SECRET_KEY",
			secret:    "env-compile-secret-not-for-logs",
			want: StorageConfig{
				Type: "s3", Bucket: "env-compile-bucket", Endpoint: "https://s3.env.example.test",
				Region: "ap-southeast-1", AccessKey: "env-compile-access",
			},
			storage: func(cfg *Config) StorageConfig { return cfg.CompileCache.Storage },
		},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			setTestJWTSecret(t)
			configPath := filepath.Join(t.TempDir(), "config.toml")
			if err := os.WriteFile(configPath, []byte("config_version = 1\n"), 0o600); err != nil {
				t.Fatalf("write config: %v", err)
			}
			t.Setenv("DEPSILO_CONFIG", configPath)
			for key, value := range testCase.env {
				t.Setenv(key, value)
			}
			secret := testCase.secret
			t.Setenv(testCase.secretEnv, secret)

			core, observedLogs := observer.New(zap.DebugLevel)
			restoreLogger := zap.ReplaceGlobals(zap.New(core))
			t.Cleanup(restoreLogger)

			cfg, err := Load()
			if err != nil {
				if strings.Contains(err.Error(), secret) {
					t.Fatalf("Load exposed the %s S3 secret in its error", testCase.name)
				}
				t.Fatalf("Load %s S3 environment: %v", testCase.name, err)
			}
			storage := testCase.storage(cfg)
			want := testCase.want
			if storage.Type != want.Type ||
				storage.Bucket != want.Bucket ||
				storage.Endpoint != want.Endpoint ||
				storage.Region != want.Region ||
				storage.AccessKey != want.AccessKey ||
				storage.SecretKey != secret {
				t.Fatalf("Load did not apply every %s S3 environment field", testCase.name)
			}
			for _, entry := range observedLogs.All() {
				if strings.Contains(entry.Message+fmt.Sprint(entry.ContextMap()), secret) {
					t.Fatalf("Load exposed the %s S3 secret in logs", testCase.name)
				}
			}
		})
	}
}

func TestConfigExampleLoadsWithCurrentSchema(t *testing.T) {
	t.Setenv("DEPSILO_CONFIG", filepath.Join("..", "..", "config.example.toml"))
	t.Setenv("DEPSILO_AUTH_JWT_SECRET", "test-only-0123456789abcdef0123456789abcdef")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load config.example.toml: %v", err)
	}
	if cfg.Database.Driver != "sqlite" {
		t.Fatalf("Database.Driver = %q, want sqlite", cfg.Database.Driver)
	}
	if cfg.ConfigVersion != CurrentConfigVersion {
		t.Fatalf("ConfigVersion = %d, want %d", cfg.ConfigVersion, CurrentConfigVersion)
	}
	if cfg.Server.Port != 23333 {
		t.Fatalf("Server.Port = %d, want 23333", cfg.Server.Port)
	}
	if cfg.SupplyChain.MinReleaseAgeEnabled {
		t.Fatal("config.example.toml must explicitly default minimum release age to disabled")
	}
	for ecosystem, threshold := range cfg.SupplyChain.MinReleaseAge {
		if threshold != "0" {
			t.Errorf("config.example.toml minimum release age %q = %q, want safe zero", ecosystem, threshold)
		}
	}
	if len(cfg.SupplyChain.MinReleaseAge) != 16 {
		t.Fatalf("config.example.toml has %d minimum-release-age entries, want default plus 15 ecosystems", len(cfg.SupplyChain.MinReleaseAge))
	}

	currentDefaultUpstreams := []struct {
		ecosystem string
		upstreams []UpstreamConfig
		index     int
		name      string
		url       string
		priority  int
	}{
		{ecosystem: "cargo", upstreams: cfg.Cargo.Upstreams, index: 0, name: "rsproxy", url: "https://rsproxy.cn/index/", priority: 1},
		{ecosystem: "maven", upstreams: cfg.Maven.Upstreams, index: 1, name: "central", url: "https://repo.maven.apache.org/maven2/", priority: 2},
		{ecosystem: "rubygems", upstreams: cfg.RubyGems.Upstreams, index: 0, name: "tuna", url: "https://mirrors.tuna.tsinghua.edu.cn/rubygems/", priority: 1},
		{ecosystem: "composer", upstreams: cfg.Composer.Upstreams, index: 0, name: "aliyun", url: "https://mirrors.aliyun.com/composer/", priority: 1},
	}
	for _, expected := range currentDefaultUpstreams {
		t.Run(expected.ecosystem+"/"+expected.name, func(t *testing.T) {
			if len(expected.upstreams) <= expected.index {
				t.Fatalf("%s defaults contain %d upstreams, want index %d", expected.ecosystem, len(expected.upstreams), expected.index)
			}
			upstream := expected.upstreams[expected.index]
			if upstream.Name != expected.name || upstream.URL != expected.url || upstream.Priority != expected.priority {
				t.Fatalf("%s default upstream %d = %#v, want name=%q url=%q priority=%d", expected.ecosystem, expected.index, upstream, expected.name, expected.url, expected.priority)
			}
		})
	}
}

func TestLoadRejectsUnknownConfigKey(t *testing.T) {
	setTestJWTSecret(t)
	configPath := filepath.Join(t.TempDir(), "config.toml")
	document := []byte("config_version = 1\n[server]\nhost = \"127.0.0.1\"\nprot = 23333\n")
	if err := os.WriteFile(configPath, document, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", configPath)

	_, err := Load()
	if err == nil {
		t.Fatal("Load accepted an unknown config key")
	}
	if !strings.Contains(err.Error(), "prot") || !strings.Contains(err.Error(), "unknown keys") {
		t.Fatalf("Load error = %q, want the unknown key named", err)
	}
}

func TestLoadConfigVersionCannotBeOverriddenByEnvironment(t *testing.T) {
	setTestJWTSecret(t)
	configPath := filepath.Join(t.TempDir(), "config.toml")
	document := []byte("config_version = 999\n[server]\nhost = \"127.0.0.1\"\n")
	if err := os.WriteFile(configPath, document, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", configPath)
	t.Setenv("DEPSILO_CONFIG_VERSION", "1")

	_, err := Load()
	if err == nil {
		t.Fatal("Load allowed an environment variable to mask the file schema version")
	}
	if !strings.Contains(err.Error(), "newer than this binary supports") {
		t.Fatalf("Load error = %q, want file-version downgrade refusal", err)
	}
}

func TestLoadRejectsFutureVersionBeforeDecodingFutureKeys(t *testing.T) {
	setTestJWTSecret(t)
	configPath := filepath.Join(t.TempDir(), "config.toml")
	document := []byte("config_version = 999\n[future_feature]\nenabled = true\n")
	if err := os.WriteFile(configPath, document, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", configPath)

	_, err := Load()
	if err == nil {
		t.Fatal("Load accepted config from a newer binary")
	}
	if !strings.Contains(err.Error(), "newer than this binary supports") || strings.Contains(err.Error(), "invalid keys") {
		t.Fatalf("Load error = %q, want version refusal before future-key decoding", err)
	}
}

func TestLoadReadsAnUnversionedConfigAsTheCurrentSchema(t *testing.T) {
	setTestJWTSecret(t)
	configPath := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(configPath, []byte("[server]\nhost = \"127.0.0.1\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", configPath)

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load unversioned config: %v", err)
	}
	if cfg.ConfigVersion != CurrentConfigVersion {
		t.Fatalf("ConfigVersion = %d, want %d", cfg.ConfigVersion, CurrentConfigVersion)
	}
}

func TestLoadMinimumReleaseAgeEnvironmentOverride(t *testing.T) {
	for _, testCase := range []struct {
		name     string
		document string
		env      string
		want     bool
	}{
		{
			name:     "without config key",
			document: "[server]\nhost = \"127.0.0.1\"\n",
			env:      "true",
			want:     true,
		},
		{
			name:     "environment false wins over config true",
			document: "[server]\nhost = \"127.0.0.1\"\n[supply_chain]\nmin_release_age_enabled = true\n",
			env:      "false",
			want:     false,
		},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			setTestJWTSecret(t)
			configPath := filepath.Join(t.TempDir(), "config.toml")
			if err := os.WriteFile(configPath, []byte(testCase.document), 0o600); err != nil {
				t.Fatal(err)
			}
			t.Setenv("DEPSILO_CONFIG", configPath)
			t.Setenv("DEPSILO_SUPPLY_CHAIN_MIN_RELEASE_AGE_ENABLED", testCase.env)

			cfg, err := Load()
			if err != nil {
				t.Fatalf("Load: %v", err)
			}
			if cfg.SupplyChain.MinReleaseAgeEnabled != testCase.want {
				t.Fatalf("MinReleaseAgeEnabled = %v, want environment value %v", cfg.SupplyChain.MinReleaseAgeEnabled, testCase.want)
			}
		})
	}
}

func TestLoadRejectsWeakJWTSecretOnRemoteListener(t *testing.T) {
	tests := []struct {
		name   string
		secret string
	}{
		{name: "known placeholder", secret: "change-me-in-production"},
		{name: "empty", secret: ""},
		{name: "short", secret: "guessable-secret"},
		{name: "surrounding whitespace", secret: "  0123456789abcdef0123456789abcdef  "},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			configPath := filepath.Join(t.TempDir(), "config.toml")
			document := []byte(fmt.Sprintf(`[server]
host = "0.0.0.0"

[auth]
jwt_secret = %q
`, tt.secret))
			if err := os.WriteFile(configPath, document, 0o600); err != nil {
				t.Fatal(err)
			}
			t.Setenv("DEPSILO_CONFIG", configPath)

			if _, err := Load(); err == nil || !strings.Contains(err.Error(), "auth.jwt_secret") {
				t.Fatalf("Load error = %v, want auth.jwt_secret rejection", err)
			}
		})
	}
}

func TestLoadAllowsPlaceholderJWTSecretForLoopbackDevelopment(t *testing.T) {
	configPath := filepath.Join(t.TempDir(), "config.toml")
	document := []byte(`[server]
host = "127.0.0.1"

[auth]
jwt_secret = "change-me-in-production"
`)
	if err := os.WriteFile(configPath, document, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", configPath)
	if _, err := Load(); err != nil {
		t.Fatalf("Load loopback config: %v", err)
	}
}

func TestLoadAllowsRemoteListenerWithJWTSecretEnvironmentOverride(t *testing.T) {
	configPath := filepath.Join(t.TempDir(), "config.toml")
	document := []byte(`[server]
host = "0.0.0.0"

[auth]
jwt_secret = "change-me-in-production"
`)
	if err := os.WriteFile(configPath, document, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", configPath)
	t.Setenv("DEPSILO_AUTH_JWT_SECRET", "test-only-0123456789abcdef0123456789abcdef")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Auth.JWTSecret != "test-only-0123456789abcdef0123456789abcdef" {
		t.Fatalf("JWT secret environment override was not applied")
	}
}

func TestSetDefaultsIncludesAlpineUpstreams(t *testing.T) {
	v := viper.New()
	setDefaults(v)

	var cfg Config
	if err := v.Unmarshal(&cfg); err != nil {
		t.Fatalf("unmarshal defaults: %v", err)
	}
	if cfg.Server.Host != "127.0.0.1" {
		t.Fatalf("Server.Host = %q, want loopback default", cfg.Server.Host)
	}

	if len(cfg.Alpine.Upstreams) != 2 {
		t.Fatalf("len(cfg.Alpine.Upstreams) = %d, want 2", len(cfg.Alpine.Upstreams))
	}

	first := cfg.Alpine.Upstreams[0]
	if first.Name != "tuna" {
		t.Errorf("first.Name = %q, want tuna", first.Name)
	}
	if first.URL != "https://mirrors.tuna.tsinghua.edu.cn/alpine" {
		t.Errorf("first.URL = %q, want TUNA Alpine mirror", first.URL)
	}
	if first.Priority != 1 {
		t.Errorf("first.Priority = %d, want 1", first.Priority)
	}

	second := cfg.Alpine.Upstreams[1]
	if second.Name != "official" {
		t.Errorf("second.Name = %q, want official", second.Name)
	}
	if second.URL != "https://dl-cdn.alpinelinux.org/alpine" {
		t.Errorf("second.URL = %q, want official Alpine mirror", second.URL)
	}
	if second.Priority != 2 {
		t.Errorf("second.Priority = %d, want 2", second.Priority)
	}
}

func TestLoadAuditRetentionDefaultsAndValidation(t *testing.T) {
	setTestJWTSecret(t)
	writeConfig := func(t *testing.T, document string) {
		t.Helper()
		configPath := filepath.Join(t.TempDir(), "config.toml")
		if err := os.WriteFile(configPath, []byte(document), 0o600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("DEPSILO_CONFIG", configPath)
	}

	writeConfig(t, "config_version = 1\n[server]\nhost = \"127.0.0.1\"\n")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Audit.RetentionDays != 90 {
		t.Fatalf("default audit.retention_days = %d, want 90", cfg.Audit.RetentionDays)
	}

	writeConfig(t, "config_version = 1\n[server]\nhost = \"127.0.0.1\"\n[audit]\nretention_days = 0\n")
	cfg, err = Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Audit.RetentionDays != 0 {
		t.Fatalf("audit.retention_days = %d, want 0 (keep forever)", cfg.Audit.RetentionDays)
	}

	writeConfig(t, "config_version = 1\n[server]\nhost = \"127.0.0.1\"\n[audit]\nretention_days = -1\n")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "audit.retention_days") {
		t.Fatalf("negative audit.retention_days error = %v", err)
	}
}

func TestLoadOfflineModeRequiresDistributionAndExcludesCascade(t *testing.T) {
	setTestJWTSecret(t)
	dir := t.TempDir()
	write := func(extra string) {
		t.Helper()
		contents := "[database]\ndriver = \"sqlite\"\ndsn = \"" + filepath.ToSlash(filepath.Join(dir, "depsilo.db")) + "\"\n\n" +
			"[storage]\ntype = \"local\"\npath = \"" + filepath.ToSlash(filepath.Join(dir, "cache")) + "\"\n\n" + extra
		if err := os.WriteFile(filepath.Join(dir, "config.toml"), []byte(contents), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("DEPSILO_CONFIG", filepath.Join(dir, "config.toml"))
	distribution := "[distribution]\nenabled = true\n\n[distribution.storage]\ntype = \"local\"\npath = \"" + filepath.ToSlash(filepath.Join(dir, "retained")) + "\"\n\n"

	write("[offline]\nenabled = true\n")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "distribution.enabled") {
		t.Fatalf("offline without distribution: %v", err)
	}
	write(distribution + "[offline]\nenabled = true\n")
	cfg, err := Load()
	if err != nil || !cfg.Offline.Enabled {
		t.Fatalf("offline with distribution: %+v %v", cfg, err)
	}
	write(distribution)
	t.Setenv("DEPSILO_OFFLINE_ENABLED", "true")
	if cfg, err := Load(); err != nil || !cfg.Offline.Enabled {
		t.Fatalf("offline from the environment: %v", err)
	}
	t.Setenv("DEPSILO_OFFLINE_ENABLED", "")
	write(distribution + "[offline]\nenabled = true\n\n[cascade]\nenabled = true\ntoken = \"" + strings.Repeat("t", 32) + "\"\n")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "offline.enabled cannot be combined with cascade.enabled") {
		t.Fatalf("offline with cascade: %v", err)
	}
}
