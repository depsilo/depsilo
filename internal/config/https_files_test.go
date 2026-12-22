package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The HTTPS certificate is looked for in the state directory unless
// config.toml or the environment names both files.
func TestHTTPSFiles(t *testing.T) {
	for _, tt := range []struct {
		name, server          string
		environment           map[string]string
		certificate, key      string
		configured, wantError bool
	}{
		{name: "default location", certificate: "tls/fullchain.pem", key: "tls/privkey.pem"},
		{
			name:        "relative to the state directory",
			server:      "tls_cert_file = \"certs/site.crt\"\ntls_key_file = \"certs/site.key\"\n",
			certificate: "certs/site.crt", key: "certs/site.key", configured: true,
		},
		{
			name:        "environment",
			environment: map[string]string{"DEPSILO_SERVER_TLS_CERT_FILE": "a.pem", "DEPSILO_SERVER_TLS_KEY_FILE": "b.pem"},
			certificate: "a.pem", key: "b.pem", configured: true,
		},
		{
			name:        "file completed by the environment",
			server:      "tls_cert_file = \"a.pem\"\n",
			environment: map[string]string{"DEPSILO_SERVER_TLS_KEY_FILE": "b.pem"},
			certificate: "a.pem", key: "b.pem", configured: true,
		},
		{name: "certificate without its key", server: "tls_cert_file = \"site.crt\"\n", wantError: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			directory := t.TempDir()
			path := filepath.Join(directory, "config.toml")
			if err := os.WriteFile(path, []byte("config_version = 1\n[server]\n"+tt.server+testManagedAuth), 0o600); err != nil {
				t.Fatal(err)
			}
			t.Setenv("DEPSILO_CONFIG", path)
			t.Setenv("DEPSILO_SERVER_TLS_CERT_FILE", tt.environment["DEPSILO_SERVER_TLS_CERT_FILE"])
			t.Setenv("DEPSILO_SERVER_TLS_KEY_FILE", tt.environment["DEPSILO_SERVER_TLS_KEY_FILE"])
			cfg, err := LoadForServer()
			if tt.wantError {
				if err == nil || !strings.Contains(err.Error(), "must be set together") {
					t.Fatalf("LoadForServer error = %v, want both files required", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			certificate, key, configured, err := cfg.HTTPSFiles()
			if err != nil || configured != tt.configured ||
				certificate != filepath.Join(directory, tt.certificate) || key != filepath.Join(directory, tt.key) {
				t.Fatalf("HTTPSFiles = %q, %q, %v, %v", certificate, key, configured, err)
			}
			// Settings and backup read the file without the environment.
			document, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if err := ValidateDocument(document, path); err != nil {
				t.Fatal(err)
			}
		})
	}
}

const testManagedAuth = "[auth]\njwt_secret = \"https-files-test-secret-with-sufficient-length\"\n"
