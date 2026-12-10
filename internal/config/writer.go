package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"depsilo/internal/ecosystem"
)

// SetupRequest is the request body from the setup wizard.
type SetupRequest struct {
	// Database is populated by the setup handler from the effective startup
	// configuration. It is deliberately not accepted from the browser: the
	// wizard must never be able to retarget the transaction it is committing.
	Database struct {
		Driver string `json:"-"`
		DSN    string `json:"-"`
	} `json:"-" mapstructure:"-"`
	// Auth preserves the server's effective signing key across setup. Managed
	// keys stay in the instance secret file; explicit operator keys remain in
	// config.toml. Neither value may be supplied by the browser.
	Auth struct {
		JWTSecret string `json:"-"`
		Managed   bool   `json:"-"`
	} `json:"-" mapstructure:"-"`
	Server struct {
		Port int `json:"port"`
	} `json:"server"`
	Storage struct {
		Path string `json:"path"`
	} `json:"storage"`
	Admin struct {
		Username string `json:"username"`
		Password string `json:"password"`
	} `json:"admin"`
	Ecosystems map[string]EcosystemSetup `json:"ecosystems"`
	Cache      struct {
		// MaxSizeGB is the package cache size; nil or 0 sizes it
		// automatically.
		MaxSizeGB *int `json:"max_size_gb"`
	} `json:"cache"`
	Egress struct {
		// UpstreamProxy is the optional default outbound proxy ([egress]
		// upstream_proxy); empty keeps direct egress.
		UpstreamProxy string `json:"upstream_proxy"`
	} `json:"egress"`
}

// EcosystemSetup configures one ecosystem in the setup wizard.
type EcosystemSetup struct {
	Enabled bool `json:"enabled"`
	// BuiltinUpstreams serves Depsilo's built-in Upstreams and keeps them
	// current across releases; Upstreams are added beside them.
	BuiltinUpstreams bool            `json:"builtin_upstreams"`
	Upstreams        []UpstreamSetup `json:"upstreams"`
}

// UpstreamSetup configures one upstream source.
type UpstreamSetup struct {
	Name     string `json:"name"`
	URL      string `json:"url"`
	Priority int    `json:"priority"`
	Proxy    string `json:"proxy,omitempty"`
	// Repos lists the APT repositories the Upstream serves; empty serves all.
	Repos []string `json:"repos,omitempty"`
	// ForwardCredentials trusts a Hugging Face Upstream with client tokens;
	// nil keeps the default (true only for https://huggingface.co).
	ForwardCredentials *bool `json:"forward_credentials,omitempty"`
}

// WriteConfig generates a TOML config file from the setup wizard data.
func WriteConfig(path string, req SetupRequest) error {
	return writeConfig(path, req, osAtomicFileWriter{})
}

// WriteConfigWithStageHook is the internal fault-injection seam for setup
// recovery tests. It keeps the normal API on WriteConfig while allowing the
// cross-package setup test to stop after the temporary write/fsync, immediately
// before rename, immediately after rename, or after the parent-directory fsync.
// This helper is not a compatibility contract for external callers.
func WriteConfigWithStageHook(path string, req SetupRequest, hook WriteStageHook) error {
	return writeConfig(path, req, osAtomicFileWriter{onStage: hook})
}

func writeConfig(path string, req SetupRequest, writer atomicFileWriter) error {
	// Ensure parent directory exists
	dir := filepath.Dir(path)
	if err := ensureConfigDirectory(dir); err != nil {
		return fmt.Errorf("create config directory: %w", err)
	}
	// The state directory holds this file. Paths inside it are written relative
	// to it, so the state directory can be moved or restored elsewhere; the
	// loader resolves them against it again.
	stateDirectory, err := filepath.Abs(dir)
	if err != nil {
		return fmt.Errorf("resolve config directory: %w", err)
	}
	storagePath := req.Storage.Path
	if storagePath == "" {
		storagePath = "data/cache"
	}
	storagePath = statePath(storagePath, stateDirectory)
	databaseDriver := strings.TrimSpace(req.Database.Driver)
	if databaseDriver == "" {
		databaseDriver = "sqlite"
	}
	dbPath := "data/depsilo.db"
	if req.Database.DSN != "" {
		// Keep the effective DSN selected by config.Load (including any
		// operator-provided URI/query options), so the database committed above
		// is the one a clean restart opens. Only a SQLite file is written
		// relative to the state directory.
		dbPath = req.Database.DSN
		if databaseDriver == "sqlite" {
			dbPath = stateSQLiteDSN(dbPath, stateDirectory)
		}
	}

	jwtSecret := req.Auth.JWTSecret
	if req.Auth.Managed && jwtSecret == "" {
		return fmt.Errorf("managed JWT secret is unavailable")
	}
	if !req.Auth.Managed && jwtSecret == "" {
		// Preserve direct callers that do not carry a startup configuration.
		jwtSecret, err = NewSecureToken()
		if err != nil {
			return fmt.Errorf("generate JWT secret: %w", err)
		}
	}

	var b strings.Builder
	b.WriteString(fmt.Sprintf("config_version = %d\n\n", CurrentConfigVersion))

	// Server section
	port := req.Server.Port
	if port == 0 {
		port = 23333
	}
	b.WriteString("[server]\n")
	b.WriteString("host = \"127.0.0.1\"\n")
	b.WriteString(fmt.Sprintf("port = %d\n", port))
	b.WriteString("\n")

	// Database section
	b.WriteString("[database]\n")
	b.WriteString(fmt.Sprintf("driver = %q\n", databaseDriver))
	b.WriteString(fmt.Sprintf("dsn = %q\n", dbPath))
	b.WriteString("\n")

	// Storage section
	b.WriteString("[storage]\n")
	b.WriteString("type = \"local\"\n")
	b.WriteString(fmt.Sprintf("path = %q\n", storagePath))
	b.WriteString("\n")

	// Cache section
	maxSizeGB := 0
	if req.Cache.MaxSizeGB != nil {
		maxSizeGB = *req.Cache.MaxSizeGB
	}
	b.WriteString("[cache]\n")
	b.WriteString("# 0 = automatic: half of the free space on the cache disk plus what the cache holds\n")
	b.WriteString(fmt.Sprintf("max_size_gb = %d\n", maxSizeGB))
	b.WriteString("metadata_ttl = \"5m\"\n")
	b.WriteString("lru_threshold = 90\n")
	b.WriteString("\n")
	// Hugging Face files are large; its share keeps room for every other
	// ecosystem. 100 means no share limit.
	b.WriteString("[cache.ecosystem_share_percent]\n")
	b.WriteString("huggingface = 60\n")
	b.WriteString("\n")

	if proxy := strings.TrimSpace(req.Egress.UpstreamProxy); proxy != "" {
		b.WriteString("[egress]\n")
		b.WriteString("# Outbound proxy for package Upstreams, the blocklist sync and the OSV scanner\n")
		b.WriteString(fmt.Sprintf("upstream_proxy = %q\n", proxy))
		b.WriteString("\n")
	}

	// Package-policy refreshes default to the availability-friendly
	// last-known-good behavior, but keep the choice explicit in every newly
	// generated configuration so operators can review and change it.
	b.WriteString("[policy]\n")
	b.WriteString("on_load_error = \"use_stale_then_allow\"\n")
	b.WriteString("\n")

	// The compiler cache is left out: it is off by default and its store
	// defaults to data/compile-cache beside this file, so an operator enables
	// it by adding a [compile_cache] table without a duplicate-table error.

	// Auth section
	b.WriteString("[auth]\n")
	if !req.Auth.Managed {
		b.WriteString(fmt.Sprintf("jwt_secret = %q\n", jwtSecret))
	}
	b.WriteString("token_ttl = \"168h\"\n")
	b.WriteString("\n")

	// Ecosystem sections. Iterate the catalog rather than the request map so
	// repeated setup submissions produce a stable, reviewable document.
	for _, definition := range ecosystem.SetupDefinitions() {
		if !definition.StandardUpstreams {
			continue
		}
		setup, ok := req.Ecosystems[definition.Name]
		if !ok {
			continue
		}
		if !setup.Enabled {
			continue
		}
		if setup.BuiltinUpstreams {
			// Depsilo keeps these rows equal to the running release's
			// built-in Upstreams until an operator changes where one points.
			b.WriteString(fmt.Sprintf("[%s]\n", definition.Name))
			b.WriteString("builtin_upstreams = true\n")
			b.WriteString("\n")
		}
		for _, u := range setup.Upstreams {
			b.WriteString(fmt.Sprintf("[[%s.upstreams]]\n", definition.Name))
			b.WriteString(fmt.Sprintf("name = %q\n", u.Name))
			b.WriteString(fmt.Sprintf("url = %q\n", u.URL))
			b.WriteString(fmt.Sprintf("priority = %d\n", u.Priority))
			if len(u.Repos) > 0 {
				quoted := make([]string, 0, len(u.Repos))
				for _, repo := range u.Repos {
					quoted = append(quoted, fmt.Sprintf("%q", repo))
				}
				b.WriteString(fmt.Sprintf("repos = [%s]\n", strings.Join(quoted, ", ")))
			}
			if u.ForwardCredentials != nil {
				b.WriteString(fmt.Sprintf("forward_credentials = %t\n", *u.ForwardCredentials))
			}
			if u.Proxy != "" {
				b.WriteString(fmt.Sprintf("proxy = %q\n", u.Proxy))
			} else {
				b.WriteString("# proxy = \"http://127.0.0.1:7890\"\n")
			}
			b.WriteString("\n")
		}
	}

	// Docker section (empty by default, user configures later)
	// Security section
	b.WriteString("[security]\n")
	b.WriteString("enabled = true\n")
	b.WriteString("osv_api_url = \"https://api.osv.dev\"\n")
	b.WriteString("scan_interval = \"24h\"\n")
	b.WriteString("check_ttl = \"24h\"\n")

	outcome, err := writer.Write(path, []byte(b.String()), 0600)
	if err != nil {
		return fmt.Errorf("write config file: %w", err)
	}
	if outcome.durabilityErr != nil {
		return fmt.Errorf("sync config directory: %w", outcome.durabilityErr)
	}

	return nil
}

func ensureConfigDirectory(dir string) error {
	info, err := os.Stat(dir)
	switch {
	case os.IsNotExist(err):
		return os.MkdirAll(dir, 0700)
	case err != nil:
		return err
	case !info.IsDir():
		return fmt.Errorf("%s is not a directory", dir)
	case filepath.Base(filepath.Clean(dir)) == ".depsilo":
		// This is Depsilo's dedicated default state/config directory, so it is
		// safe to tighten it to 0700 even when something else created it.
		return os.Chmod(dir, 0700)
	default:
		// ConfigPath may point at an arbitrary project or system directory. Do
		// not change that directory's operator-managed permissions; the config
		// file itself is still atomically replaced with mode 0600.
		return nil
	}
}
