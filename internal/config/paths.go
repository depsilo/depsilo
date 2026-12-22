package config

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Filesystem paths in the configuration follow one rule: a relative path
// resolves against the state directory, the directory that holds config.toml
// or will hold it once setup writes it, whether the value comes from
// config.toml, a DEPSILO_* variable or a default. The working directory of the
// process does not matter, so the official container image, which starts in
// /app, and a service manager, which usually starts in /, find the same state
// as a shell. Only a process that knows no state directory, with neither
// DEPSILO_CONFIG nor a home directory, resolves them against its working
// directory. Paths given to CLI commands on the command line are not
// configuration and resolve against the working directory.
//
// The paths are resolved once, while the configuration is decoded, so every
// consumer of a Config holds absolute paths. Code that writes config.toml
// records a path inside the state directory relative to it (statePath,
// stateSQLiteDSN), so a state directory can be moved or restored elsewhere.

// pathBase is the directory the relative paths of the configuration loaded
// from configPath resolve against: the state directory, or the working
// directory when no state directory is known.
func pathBase(configPath string) (string, error) {
	if configPath == "" {
		directory, err := os.Getwd()
		if err != nil {
			return "", fmt.Errorf("resolve the working directory: %w", err)
		}
		return directory, nil
	}
	directory, err := filepath.Abs(filepath.Dir(configPath))
	if err != nil {
		return "", fmt.Errorf("resolve the directory of %s: %w", configPath, err)
	}
	return directory, nil
}

// documentPathBase is the directory the relative paths of a document stored,
// or about to be stored, at configPath resolve against. A document without a
// location has none, and its paths stay as written.
func documentPathBase(configPath string) string {
	if configPath == "" {
		return ""
	}
	return filepath.Dir(configPath)
}

// resolveConfigPaths makes every relative filesystem path setting of cfg
// absolute against base. An empty base leaves the values as written.
//
// Settings that hold PEM text (an LDAP CA), a URL or a URL path are not
// filesystem paths and are left alone.
func resolveConfigPaths(cfg *Config, base string) error {
	if base == "" {
		return nil
	}
	base, err := filepath.Abs(base)
	if err != nil {
		return fmt.Errorf("resolve the state directory: %w", err)
	}
	// Another driver's DSN would not name a file; SQLite is the only one.
	if cfg.Database.Driver == "sqlite" {
		cfg.Database.DSN = resolveSQLiteDSN(cfg.Database.DSN, base)
	}
	for _, path := range []*string{
		&cfg.Storage.Path,
		&cfg.CompileCache.Storage.Path,
		&cfg.Distribution.Storage.Path,
		&cfg.Distribution.TransferSigningKeyFile,
		&cfg.Audit.CheckpointFile,
		&cfg.Compliance.SigningKeyFile,
		&cfg.Server.TLSCertFile,
		&cfg.Server.TLSKeyFile,
	} {
		*path = resolvePath(*path, base)
	}
	return nil
}

// HTTPSFiles returns the PEM files of the HTTPS certificate chain and its
// private key. Without [server] tls_cert_file and tls_key_file they are
// tls/fullchain.pem and tls/privkey.pem in the state directory, certbot's
// names, and configured is false: HTTPS is then on once both files exist.
func (cfg *Config) HTTPSFiles() (certificate, key string, configured bool, err error) {
	if cfg.Server.TLSCertFile != "" {
		return cfg.Server.TLSCertFile, cfg.Server.TLSKeyFile, true, nil
	}
	base, err := pathBase(cfg.ConfigPath)
	if err != nil {
		return "", "", false, err
	}
	directory := filepath.Join(base, "tls")
	return filepath.Join(directory, "fullchain.pem"), filepath.Join(directory, "privkey.pem"), false, nil
}

// resolvePath resolves one path. Space around a path is not part of it, as
// the database lease, the CLI commands and the audit anchor already read it.
// A value of nothing else stays as written: the settings read it as unset.
func resolvePath(value, base string) string {
	path := strings.TrimSpace(value)
	if path == "" {
		return value
	}
	if filepath.IsAbs(path) {
		return path
	}
	return filepath.Join(base, path)
}

// resolveSQLiteDSN resolves the database file a SQLite DSN names. The rest of
// the DSN, including its connection options, stays as written; space around
// the DSN is not part of it.
func resolveSQLiteDSN(dsn, base string) string {
	trimmed := strings.TrimSpace(dsn)
	if trimmed == "" {
		return dsn
	}
	parsed, ok := parseSQLiteDSN(trimmed)
	if !ok || filepath.IsAbs(parsed.path) {
		return trimmed
	}
	parsed.path = filepath.Join(base, parsed.path)
	return parsed.String()
}

// statePath is how config.toml records a filesystem path: relative to the
// state directory, which must be absolute, when the path lies inside it, and
// absolute otherwise. A relative path is taken to be relative to the state
// directory already.
func statePath(path, stateDirectory string) string {
	if !filepath.IsAbs(path) {
		path = filepath.Join(stateDirectory, path)
	}
	relative, err := filepath.Rel(stateDirectory, path)
	if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return path
	}
	return filepath.ToSlash(relative)
}

// stateSQLiteDSN is how config.toml records a SQLite DSN: its database file as
// statePath records a path, and the rest as written.
func stateSQLiteDSN(dsn, stateDirectory string) string {
	parsed, ok := parseSQLiteDSN(dsn)
	if !ok {
		return dsn
	}
	parsed.path = statePath(parsed.path, stateDirectory)
	return parsed.String()
}

// sqliteDSN is a SQLite DSN split around the database file it names, in the
// forms the database layer accepts: a plain path, which ends at the first "?"
// that starts the connection options, and a "file:" URI, whose path ends at
// its query or fragment.
type sqliteDSN struct {
	uri bool
	// path is the database file, as written in a plain DSN and decoded from a
	// URI; suffix is what follows it, as written.
	path, suffix string
}

// parseSQLiteDSN splits dsn, without the space around it. ok is false when the
// DSN names no local file: it is empty, an in-memory database, or a file: URI
// that does not parse or names another host.
func parseSQLiteDSN(dsn string) (parsed sqliteDSN, ok bool) {
	dsn = strings.TrimSpace(dsn)
	if dsn == "" || strings.HasPrefix(dsn, ":memory:") {
		return sqliteDSN{}, false
	}
	if !strings.HasPrefix(dsn, "file:") {
		parsed.path = dsn
		if index := strings.IndexByte(dsn, '?'); index >= 0 {
			parsed.path, parsed.suffix = dsn[:index], dsn[index:]
		}
		return parsed, parsed.path != ""
	}
	uri, err := url.Parse(dsn)
	if err != nil || uri.Host != "" && uri.Host != "localhost" || strings.EqualFold(uri.Query().Get("mode"), "memory") {
		return sqliteDSN{}, false
	}
	path := uri.Path
	if path == "" {
		if path, err = url.PathUnescape(uri.Opaque); err != nil {
			return sqliteDSN{}, false
		}
	}
	if path == "" || path == ":memory:" {
		return sqliteDSN{}, false
	}
	// SQLite writes a Windows drive as file:///C:/...
	if runtime.GOOS == "windows" && len(path) >= 3 && path[0] == '/' && path[2] == ':' {
		path = path[1:]
	}
	parsed = sqliteDSN{uri: true, path: filepath.FromSlash(path)}
	if index := strings.IndexAny(dsn, "?#"); index >= 0 {
		parsed.suffix = dsn[index:]
	}
	return parsed, true
}

func (d sqliteDSN) String() string {
	if !d.uri {
		return d.path + d.suffix
	}
	return "file:" + (&url.URL{Path: filepath.ToSlash(d.path)}).EscapedPath() + d.suffix
}
