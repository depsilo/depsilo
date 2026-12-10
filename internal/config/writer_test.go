package config

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/spf13/viper"
)

// Setup writes the state it keeps beside config.toml relative to it, so the
// state directory can be moved or restored elsewhere, and loading the file
// resolves the paths against its directory again.
func TestWriteConfigWritesStatePathsRelativeToTheConfigDirectory(t *testing.T) {
	root := t.TempDir()
	configDir := filepath.Join(root, "state", ".depsilo")
	path := filepath.Join(configDir, "config.toml")
	req := SetupRequest{}
	req.Server.Port = 23333
	req.Storage.Path = "./data/cache"

	if err := WriteConfig(path, req); err != nil {
		t.Fatalf("WriteConfig: %v", err)
	}
	document, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read generated config: %v", err)
	}

	v := viper.New()
	v.SetConfigType("toml")
	if err := v.ReadConfig(bytes.NewReader(document)); err != nil {
		t.Fatalf("read generated TOML: %v", err)
	}
	wants := map[string]string{
		"server.host":  "127.0.0.1",
		"database.dsn": "data/depsilo.db",
		"storage.path": "data/cache",
	}
	for key, want := range wants {
		if !v.InConfig(key) {
			t.Errorf("generated config does not explicitly contain %s", key)
			continue
		}
		if got := v.GetString(key); got != want {
			t.Errorf("%s = %q, want %q", key, got, want)
		}
	}
	// The compiler cache stays at its defaults (off, store beside the file),
	// so enabling it later adds a table instead of editing a written one.
	if v.InConfig("compile_cache") {
		t.Fatal("generated config writes a [compile_cache] table")
	}

	t.Chdir(t.TempDir())
	cfg, err := decodeConfigDocumentAt(document, path)
	if err != nil {
		t.Fatal(err)
	}
	dataDir := filepath.Join(configDir, "data")
	if cfg.Database.DSN != filepath.Join(dataDir, "depsilo.db") || cfg.Storage.Path != filepath.Join(dataDir, "cache") {
		t.Fatalf("database.dsn = %q, storage.path = %q; want them in %s", cfg.Database.DSN, cfg.Storage.Path, dataDir)
	}
}

// The effective DSN is the database setup committed the administrator to, so
// a clean restart must open the same file: with its options, its whitespace,
// and a file inside the state directory written relative to it.
func TestWriteConfigKeepsTheEffectiveDatabaseForSetupRestart(t *testing.T) {
	root := t.TempDir()
	configPath := filepath.Join(root, ".depsilo", "config.toml")
	stateData := filepath.Join(root, ".depsilo", "data")
	outside := filepath.Join(root, "external", "committed.db")
	for _, test := range []struct {
		name, effective, written string
	}{
		{"outside the state directory", outside, outside},
		{"in the state directory", filepath.Join(stateData, "depsilo.db"), "data/depsilo.db"},
		{"with connection options", filepath.Join(stateData, "depsilo.db") + "?_pragma=foreign_keys(1)", "data/depsilo.db?_pragma=foreign_keys(1)"},
		{"with space in the file name", filepath.Join(stateData, "database with spaces.db"), "data/database with spaces.db"},
		{"as a file: URI", "file:" + filepath.ToSlash(filepath.Join(stateData, "depsilo.db")) + "?cache=shared", "file:data/depsilo.db?cache=shared"},
	} {
		t.Run(test.name, func(t *testing.T) {
			req := SetupRequest{}
			req.Database.Driver = "sqlite"
			req.Database.DSN = test.effective
			req.Server.Port = 23333
			req.Storage.Path = filepath.Join(root, "cache")

			if err := WriteConfig(configPath, req); err != nil {
				t.Fatalf("WriteConfig: %v", err)
			}
			document, err := os.ReadFile(configPath)
			if err != nil {
				t.Fatal(err)
			}
			v := viper.New()
			v.SetConfigType("toml")
			if err := v.ReadConfig(bytes.NewReader(document)); err != nil {
				t.Fatal(err)
			}
			if got := v.GetString("database.driver"); got != "sqlite" {
				t.Fatalf("database.driver = %q, want sqlite", got)
			}
			if got := v.GetString("database.dsn"); got != test.written {
				t.Fatalf("database.dsn = %q, want %q", got, test.written)
			}
			cfg, err := decodeConfigDocumentAt(document, configPath)
			if err != nil {
				t.Fatal(err)
			}
			if cfg.Database.DSN != test.effective {
				t.Fatalf("the written config opens %q, want the effective DSN %q byte for byte", cfg.Database.DSN, test.effective)
			}
		})
	}
}

func TestSetupRequestJSONCannotOverrideEffectiveDatabaseTarget(t *testing.T) {
	var req SetupRequest
	if err := json.Unmarshal([]byte(`{"database":{"driver":"postgres","dsn":"/tmp/attacker.db"}}`), &req); err != nil {
		t.Fatal(err)
	}
	if req.Database.Driver != "" || req.Database.DSN != "" {
		t.Fatalf("browser supplied database target was accepted: %#v", req.Database)
	}
	encoded, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(encoded, []byte("database")) || bytes.Contains(encoded, []byte("dsn")) {
		t.Fatalf("internal database target leaked into setup JSON: %s", encoded)
	}
}

func TestSetupRequestJSONCannotOverrideEffectiveSigningKey(t *testing.T) {
	var req SetupRequest
	if err := json.Unmarshal([]byte(`{"auth":{"jwt_secret":"attacker-key","JWTSecret":"attacker-key","managed":true,"Managed":true}}`), &req); err != nil {
		t.Fatal(err)
	}
	if req.Auth.JWTSecret != "" || req.Auth.Managed {
		t.Fatal("browser supplied signing-key authority was accepted")
	}
	req.Auth.JWTSecret = "private-startup-signing-key"
	req.Auth.Managed = true
	encoded, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(encoded, []byte("auth")) || bytes.Contains(encoded, []byte(req.Auth.JWTSecret)) {
		t.Fatal("internal signing-key authority leaked into setup JSON")
	}
}

func TestWriteConfigPreservesEffectiveSigningKey(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.toml")
	req := SetupRequest{}
	req.Auth.JWTSecret = "explicit-startup-signing-key-0123456789"
	if err := WriteConfig(path, req); err != nil {
		t.Fatalf("WriteConfig: %v", err)
	}
	document, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	v := viper.New()
	v.SetConfigType("toml")
	if err := v.ReadConfig(bytes.NewReader(document)); err != nil {
		t.Fatal(err)
	}
	if v.GetString("auth.jwt_secret") != req.Auth.JWTSecret {
		t.Fatal("generated config rotated the effective startup signing key")
	}
}

func TestWriteConfigPreservesAbsoluteStoragePath(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, ".depsilo", "config.toml")
	storagePath := filepath.Join(root, "external", "artifacts")
	req := SetupRequest{}
	req.Server.Port = 23333
	req.Storage.Path = storagePath

	if err := WriteConfig(path, req); err != nil {
		t.Fatalf("WriteConfig: %v", err)
	}
	document, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read generated config: %v", err)
	}
	v := viper.New()
	v.SetConfigType("toml")
	if err := v.ReadConfig(bytes.NewReader(document)); err != nil {
		t.Fatalf("read generated TOML: %v", err)
	}
	if got := v.GetString("storage.path"); got != storagePath {
		t.Fatalf("storage.path = %q, want preserved absolute path %q", got, storagePath)
	}
	if got, want := v.GetString("database.dsn"), "data/depsilo.db"; got != want {
		t.Fatalf("database.dsn = %q, want %q", got, want)
	}
}

func TestWriteConfigProxyLine(t *testing.T) {
	for _, testCase := range []struct {
		name        string
		proxy       string
		wantPresent string
		wantAbsent  string
	}{
		{
			name:        "default proxy stays commented",
			wantPresent: "# proxy = \"http://127.0.0.1:7890\"",
			wantAbsent:  "\nproxy = ",
		},
		{
			name:        "explicit proxy stays active",
			proxy:       "http://proxy.internal:7890",
			wantPresent: "\nproxy = \"http://proxy.internal:7890\"",
			wantAbsent:  "# proxy = \"http://proxy.internal:7890\"",
		},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "config.toml")

			req := SetupRequest{
				Ecosystems: map[string]EcosystemSetup{
					"npm": {
						Enabled: true,
						Upstreams: []UpstreamSetup{
							{
								Name:     "official",
								URL:      "https://registry.npmjs.org",
								Priority: 1,
								Proxy:    testCase.proxy,
							},
						},
					},
				},
			}
			req.Server.Port = 23333
			req.Storage.Path = filepath.Join(dir, "cache")

			if err := WriteConfig(path, req); err != nil {
				t.Fatalf("WriteConfig: %v", err)
			}

			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatalf("read generated config: %v", err)
			}
			configText := string(data)

			if !strings.Contains(configText, testCase.wantPresent) {
				t.Fatalf("generated config does not contain %q:\n%s", testCase.wantPresent, configText)
			}
			if strings.Contains(configText, testCase.wantAbsent) {
				t.Fatalf("generated config contains %q:\n%s", testCase.wantAbsent, configText)
			}
		})
	}
}

func TestWriteConfigUsesCanonicalEcosystemOrder(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.toml")
	req := SetupRequest{
		Ecosystems: map[string]EcosystemSetup{
			"helm": {
				Enabled: true,
				Upstreams: []UpstreamSetup{{
					Name: "charts", URL: "https://charts.example", Priority: 1,
				}},
			},
			"pypi": {
				Enabled: true,
				Upstreams: []UpstreamSetup{{
					Name: "simple", URL: "https://pypi.example/simple", Priority: 1,
				}},
			},
			"npm": {
				Enabled: true,
				Upstreams: []UpstreamSetup{{
					Name: "registry", URL: "https://npm.example", Priority: 1,
				}},
			},
			"alpine": {
				Enabled: true,
				Upstreams: []UpstreamSetup{{
					Name: "official", URL: "https://dl-cdn.alpinelinux.org/alpine", Priority: 1,
				}},
			},
		},
	}
	req.Server.Port = 23333
	req.Storage.Path = filepath.Join(dir, "cache")

	if err := WriteConfig(path, req); err != nil {
		t.Fatalf("WriteConfig: %v", err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	document := string(data)
	pypi := strings.Index(document, "[[pypi.upstreams]]")
	npm := strings.Index(document, "[[npm.upstreams]]")
	alpine := strings.Index(document, "[[alpine.upstreams]]")
	helm := strings.Index(document, "[[helm.upstreams]]")
	if pypi < 0 || npm < 0 || alpine < 0 || helm < 0 || !(pypi < npm && npm < alpine && alpine < helm) {
		t.Fatalf("ecosystem sections are not in canonical order: pypi=%d npm=%d alpine=%d helm=%d\n%s", pypi, npm, alpine, helm, document)
	}
	if !strings.Contains(document, "url = \"https://dl-cdn.alpinelinux.org/alpine\"") {
		t.Fatalf("generated config does not contain Alpine upstream URL:\n%s", document)
	}
}

func TestWriteConfigProtectsSecretsAndPermissions(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "private-config")
	path := filepath.Join(dir, "config.toml")
	req := SetupRequest{
		Ecosystems: map[string]EcosystemSetup{
			"npm": {Enabled: true},
		},
	}
	req.Server.Port = 23333
	req.Storage.Path = filepath.Join(root, "cache")
	req.Admin.Username = "operator"
	req.Admin.Password = "Tr0ub4dor&Correct"

	if err := WriteConfig(path, req); err != nil {
		t.Fatalf("WriteConfig: %v", err)
	}
	dirInfo, err := os.Stat(dir)
	if err != nil {
		t.Fatalf("stat config directory: %v", err)
	}
	if got := dirInfo.Mode().Perm(); got != 0o700 {
		t.Fatalf("config directory mode = %o, want 700", got)
	}
	fileInfo, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat config: %v", err)
	}
	if got := fileInfo.Mode().Perm(); got != 0o600 {
		t.Fatalf("config mode = %o, want 600", got)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read config: %v", err)
	}
	document := string(data)
	if strings.Contains(document, "change-me-in-production") {
		t.Fatal("generated config contains the placeholder JWT secret")
	}
	if strings.Contains(document, req.Admin.Password) {
		t.Fatal("generated config contains the administrator password")
	}
	match := regexp.MustCompile(`jwt_secret = "([A-Za-z0-9_-]+)"`).FindStringSubmatch(document)
	if len(match) != 2 || len(match[1]) < 40 {
		t.Fatalf("generated JWT secret is missing or too short: %q", match)
	}
}

func TestWriteConfigTightensExistingDefaultDirectoryOnly(t *testing.T) {
	root := t.TempDir()
	defaultDir := filepath.Join(root, ".depsilo")
	ordinaryDir := filepath.Join(root, "project")
	for _, dir := range []string{defaultDir, ordinaryDir} {
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	req := SetupRequest{}
	req.Server.Port = 23333
	req.Storage.Path = filepath.Join(root, "cache")
	if err := WriteConfig(filepath.Join(defaultDir, "config.toml"), req); err != nil {
		t.Fatal(err)
	}
	if err := WriteConfig(filepath.Join(ordinaryDir, "config.toml"), req); err != nil {
		t.Fatal(err)
	}
	defaultInfo, _ := os.Stat(defaultDir)
	if got := defaultInfo.Mode().Perm(); got != 0o700 {
		t.Fatalf("default config directory mode = %o, want 700", got)
	}
	ordinaryInfo, _ := os.Stat(ordinaryDir)
	if got := ordinaryInfo.Mode().Perm(); got != 0o755 {
		t.Fatalf("ordinary parent directory mode = %o, want preserved 755", got)
	}
}
