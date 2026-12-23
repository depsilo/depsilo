package config

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/spf13/viper"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"depsilo/internal/ecosystem"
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

// Every relative filesystem path in the configuration resolves against the
// state directory, the directory that holds config.toml, whatever the working
// directory: a path left out at its data/ default, a relative path written in
// config.toml, and one set by a DEPSILO_* variable. The official container
// image starts in /app, which its service user cannot write, a service
// manager starts in /, and a binary started from another directory must find
// the same instance.
func TestLoadResolvesRelativePathsAgainstTheStateDirectory(t *testing.T) {
	setTestJWTSecret(t)
	for _, name := range statePathVariables {
		t.Setenv(name, "")
	}
	t.Setenv("DEPSILO_DISTRIBUTION_ENABLED", "")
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
		"left out, named by DEPSILO_CONFIG": func() { t.Setenv("DEPSILO_CONFIG", configPath) },
		// Relative to the working directory, as a shell resolves it.
		"left out, named relative to the working directory": func() {
			relative, err := filepath.Rel(working, configPath)
			if err != nil {
				t.Fatal(err)
			}
			t.Setenv("DEPSILO_CONFIG", relative)
		},
	} {
		t.Run(name, func(t *testing.T) {
			locate()
			// Enabling dependency sets with a bare "[distribution] enabled =
			// true" used to put their store into ./data/distribution.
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

	t.Run("left out, found in the default state directory", func(t *testing.T) {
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

	// The file sets every filesystem path setting, so that a variable can
	// override each of them.
	relativeDocument := "config_version = 1\n\n[database]\ndsn = 'db/depsilo.db'\n\n[storage]\npath = 'cache'\n\n" +
		"[compile_cache.storage]\npath = 'compile'\n\n" +
		"[distribution]\nenabled = true\ntransfer_signing_key_file = 'keys/transfer.pem'\n\n[distribution.storage]\npath = 'retained'\n\n" +
		"[audit]\ncheckpoint_file = ' anchors/audit.ndjson '\n\n[compliance]\nsigning_key_file = 'keys/sbom.pem'\n"
	t.Run("written relative in config.toml", func(t *testing.T) {
		t.Setenv("DEPSILO_CONFIG", configPath)
		write(relativeDocument)
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load: %v", err)
		}
		assertFilesystemPaths(t, cfg, map[string]string{
			"database.dsn":                           filepath.Join(stateDirectory, "db", "depsilo.db"),
			"storage.path":                           filepath.Join(stateDirectory, "cache"),
			"compile_cache.storage.path":             filepath.Join(stateDirectory, "compile"),
			"distribution.storage.path":              filepath.Join(stateDirectory, "retained"),
			"distribution.transfer_signing_key_file": filepath.Join(stateDirectory, "keys", "transfer.pem"),
			// Space around a path is not part of it.
			"audit.checkpoint_file":       filepath.Join(stateDirectory, "anchors", "audit.ndjson"),
			"compliance.signing_key_file": filepath.Join(stateDirectory, "keys", "sbom.pem"),
		})
	})

	t.Run("set relative by DEPSILO_* variables", func(t *testing.T) {
		t.Setenv("DEPSILO_CONFIG", configPath)
		write(relativeDocument)
		want := make(map[string]string)
		for setting, variable := range map[string]string{
			"database.dsn":                           "DEPSILO_DATABASE_DSN",
			"storage.path":                           "DEPSILO_STORAGE_PATH",
			"compile_cache.storage.path":             "DEPSILO_COMPILE_CACHE_STORAGE_PATH",
			"distribution.storage.path":              "DEPSILO_DISTRIBUTION_STORAGE_PATH",
			"distribution.transfer_signing_key_file": "DEPSILO_DISTRIBUTION_TRANSFER_SIGNING_KEY_FILE",
			"audit.checkpoint_file":                  "DEPSILO_AUDIT_CHECKPOINT_FILE",
			"compliance.signing_key_file":            "DEPSILO_COMPLIANCE_SIGNING_KEY_FILE",
		} {
			value := filepath.Join("from-environment", strings.ReplaceAll(setting, ".", "-"))
			t.Setenv(variable, value)
			want[setting] = filepath.Join(stateDirectory, value)
		}
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load: %v", err)
		}
		assertFilesystemPaths(t, cfg, want)
	})

	// Neither key file has a default, so its variable must work on its own.
	t.Run("key files set only by DEPSILO_* variables", func(t *testing.T) {
		t.Setenv("DEPSILO_CONFIG", configPath)
		write("config_version = 1\n")
		t.Setenv("DEPSILO_DISTRIBUTION_TRANSFER_SIGNING_KEY_FILE", filepath.Join("keys", "transfer.pem"))
		t.Setenv("DEPSILO_COMPLIANCE_SIGNING_KEY_FILE", filepath.Join("keys", "sbom.pem"))
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load: %v", err)
		}
		assertFilesystemPaths(t, cfg, map[string]string{
			"distribution.transfer_signing_key_file": filepath.Join(stateDirectory, "keys", "transfer.pem"),
			"compliance.signing_key_file":            filepath.Join(stateDirectory, "keys", "sbom.pem"),
		})
	})

	t.Run("absolute values stay as written", func(t *testing.T) {
		t.Setenv("DEPSILO_CONFIG", configPath)
		elsewhere := t.TempDir()
		write("config_version = 1\n\n[storage]\npath = '" + filepath.ToSlash(filepath.Join(elsewhere, "cache")) + "'\n\n" +
			"[distribution]\nenabled = true\n\n[distribution.storage]\npath = '" + filepath.ToSlash(filepath.Join(elsewhere, "retained")) + "'\n")
		t.Setenv("DEPSILO_DATABASE_DSN", filepath.Join(elsewhere, "depsilo.db"))
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load: %v", err)
		}
		assertFilesystemPaths(t, cfg, map[string]string{
			"database.dsn":               filepath.Join(elsewhere, "depsilo.db"),
			"storage.path":               filepath.Join(elsewhere, "cache"),
			"distribution.storage.path":  filepath.Join(elsewhere, "retained"),
			"compile_cache.storage.path": filepath.Join(stateDirectory, "data", "compile-cache"),
		})
	})

	// Loading never creates state.
	for _, directory := range []string{stateDirectory, working} {
		entries, err := os.ReadDir(directory)
		if err != nil {
			t.Fatal(err)
		}
		for _, entry := range entries {
			if entry.Name() != "config.toml" {
				t.Fatalf("loading the configuration created %s", filepath.Join(directory, entry.Name()))
			}
		}
	}
}

// statePathVariables are the DEPSILO_* variables of the filesystem path
// settings; a test that expects their defaults clears them.
var statePathVariables = []string{
	"DEPSILO_DATABASE_DSN", "DEPSILO_STORAGE_PATH", "DEPSILO_COMPILE_CACHE_STORAGE_PATH",
	"DEPSILO_DISTRIBUTION_STORAGE_PATH", "DEPSILO_DISTRIBUTION_TRANSFER_SIGNING_KEY_FILE",
	"DEPSILO_AUDIT_CHECKPOINT_FILE", "DEPSILO_COMPLIANCE_SIGNING_KEY_FILE",
}

func assertFilesystemPaths(t *testing.T, cfg *Config, want map[string]string) {
	t.Helper()
	got := map[string]string{
		"database.dsn":                           cfg.Database.DSN,
		"storage.path":                           cfg.Storage.Path,
		"compile_cache.storage.path":             cfg.CompileCache.Storage.Path,
		"distribution.storage.path":              cfg.Distribution.Storage.Path,
		"distribution.transfer_signing_key_file": cfg.Distribution.TransferSigningKeyFile,
		"audit.checkpoint_file":                  cfg.Audit.CheckpointFile,
		"compliance.signing_key_file":            cfg.Compliance.SigningKeyFile,
	}
	for setting, path := range want {
		if got[setting] != path {
			t.Errorf("%s = %q, want %q", setting, got[setting], path)
		}
	}
}

// A SQLite DSN names its database file in several forms: a plain path with or
// without connection options, and a file: URI. A relative file resolves
// against the state directory in each of them and the rest of the DSN stays
// as written; space around the DSN is not part of it, and a DSN that names no
// file is not made into one.
func TestLoadResolvesTheDatabaseFileOfEverySQLiteDSNForm(t *testing.T) {
	setTestJWTSecret(t)
	for _, name := range statePathVariables {
		t.Setenv(name, "")
	}
	stateDirectory := filepath.Join(t.TempDir(), "state")
	configPath := filepath.Join(stateDirectory, "config.toml")
	if err := os.MkdirAll(stateDirectory, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(configPath, []byte("config_version = 1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", configPath)
	t.Chdir(t.TempDir())

	data := filepath.Join(stateDirectory, "data")
	uriPath := func(path string) string { return (&url.URL{Path: filepath.ToSlash(path)}).EscapedPath() }
	elsewhere := filepath.ToSlash(filepath.Join(t.TempDir(), "elsewhere.db"))
	for _, test := range []struct{ name, driver, dsn, want string }{
		{"plain path", "sqlite", "data/depsilo.db", filepath.Join(data, "depsilo.db")},
		{"plain path with options", "sqlite", "./data/depsilo.db?_pragma=busy_timeout(10000)", filepath.Join(data, "depsilo.db") + "?_pragma=busy_timeout(10000)"},
		{"plain path with space in and around the name", "sqlite", " data/my depsilo.db\t", filepath.Join(data, "my depsilo.db")},
		{"file: URI", "sqlite", "file:data/depsilo.db?mode=rwc&cache=shared", "file:" + uriPath(filepath.Join(data, "depsilo.db")) + "?mode=rwc&cache=shared"},
		{"file: URI with an escaped name", "sqlite", "file:data/my%20depsilo.db#unused", "file:" + uriPath(filepath.Join(data, "my depsilo.db")) + "#unused"},
		{"file: URI with space around it", "sqlite", " file:./data/depsilo.db ", "file:" + uriPath(filepath.Join(data, "depsilo.db"))},
		{"absolute path", "sqlite", elsewhere, elsewhere},
		{"absolute file: URI", "sqlite", "file:" + elsewhere + "?cache=shared", "file:" + elsewhere + "?cache=shared"},
		{"file: URI with an empty authority", "sqlite", "file://" + elsewhere, "file://" + elsewhere},
		{"in-memory database", "sqlite", " :memory: ", ":memory:"},
		{"named in-memory URI", "sqlite", "file::memory:?cache=shared", "file::memory:?cache=shared"},
		{"in-memory mode", "sqlite", "file:depsilo?mode=memory&cache=shared", "file:depsilo?mode=memory&cache=shared"},
		{"another driver's DSN", "postgres", "host=db user=depsilo", "host=db user=depsilo"},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Setenv("DEPSILO_DATABASE_DRIVER", test.driver)
			t.Setenv("DEPSILO_DATABASE_DSN", test.dsn)
			cfg, err := Load()
			if err != nil {
				t.Fatalf("Load: %v", err)
			}
			if cfg.Database.DSN != test.want {
				t.Fatalf("database.dsn = %q, want %q", cfg.Database.DSN, test.want)
			}
		})
	}
}

// Only a process that knows no state directory, with neither DEPSILO_CONFIG
// nor a home directory, resolves relative paths against its working
// directory. A test process always finds a home directory, from HOME or the
// user database, so the rule is checked where the loader applies it.
func TestRelativePathsResolveAgainstTheWorkingDirectoryWithoutAStateDirectory(t *testing.T) {
	working, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Chdir(working)
	base, err := pathBase("")
	if err != nil {
		t.Fatal(err)
	}
	v := viper.New()
	setDefaults(v)
	v.Set("config_version", CurrentConfigVersion)
	cfg, err := decodeViper(v, base)
	if err != nil {
		t.Fatal(err)
	}
	assertStatePathsIn(t, cfg, working)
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

	// Every ecosystem with built-in Upstreams serves them; Helm, which has
	// none, stays off.
	for _, definition := range ecosystem.StandardUpstreamDefinitions() {
		hasBuiltins := len(ecosystem.DefaultUpstreams(definition.Name)) > 0
		section, _ := cfg.StandardAdapter(definition.Name)
		explicit := cfg.ExplicitUpstreamEcosystems[definition.Name]
		if section.BuiltinUpstreams != hasBuiltins || explicit != hasBuiltins {
			t.Errorf("config.example.toml %s: builtin_upstreams %t, declared %t; want %t", definition.Name, section.BuiltinUpstreams, explicit, hasBuiltins)
		}
	}
	if len(cfg.Helm.Upstreams) != 0 {
		t.Fatalf("config.example.toml lists Helm Upstreams %#v; Helm has no built-in repository and stays off", cfg.Helm.Upstreams)
	}
	if cfg.Cache.MaxSizeGB != 0 || cfg.Cache.EcosystemSharePercent["huggingface"] != 60 {
		t.Fatalf("config.example.toml cache = %d GiB with shares %v, want automatic with a 60%% Hugging Face share", cfg.Cache.MaxSizeGB, cfg.Cache.EcosystemSharePercent)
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
