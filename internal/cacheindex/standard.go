// Package cacheindex maps the cache key of a package index back to the public
// route that fills it: the inverse of each adapter's cache-key function. A
// refresh replays that route.
package cacheindex

import (
	"errors"
	"fmt"
	"net/url"
	"strings"

	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/db"
)

// StandardPath maps a persisted cache key back to the public GET route
// that originally populated it. Only standard mutable index shapes are
// accepted; artifacts, custom adapter IDs and unsafe paths are rejected.
func StandardPath(entry db.CacheEntry) (string, error) {
	if entry.CacheKind != db.CacheKindMetadata {
		return "", fmt.Errorf("cache entry %d is not index metadata", entry.ID)
	}

	var publicPath string

	switch entry.AdapterType {
	case "pypi":
		const prefix, suffix = "pypi/simple/", "/index.html"
		if !strings.HasPrefix(entry.Key, prefix) || !strings.HasSuffix(entry.Key, suffix) {
			return "", unsupportedIndexKey(entry)
		}
		pkg := strings.TrimSuffix(strings.TrimPrefix(entry.Key, prefix), suffix)
		if pkg == "" || strings.Contains(pkg, "/") {
			return "", unsupportedIndexKey(entry)
		}
		publicPath = "/pypi/simple/" + pkg + "/"

	case "npm":
		const suffix = "/metadata.json"
		prefix := packagekey.NPMExactIdentityCachePrefix
		if !strings.HasPrefix(entry.Key, prefix) || !strings.HasSuffix(entry.Key, suffix) {
			return "", unsupportedIndexKey(entry)
		}
		name := strings.TrimSuffix(strings.TrimPrefix(entry.Key, prefix), suffix)
		parts := strings.Split(name, "/")
		validScopedName := len(parts) == 2 && len(parts[0]) > 1 &&
			strings.HasPrefix(parts[0], "@") && parts[1] != ""
		if name == "" || (len(parts) != 1 && !validScopedName) {
			return "", unsupportedIndexKey(entry)
		}
		publicPath = "/npm/" + name

	case "go":
		rest, ok := trimCachePrefix(entry.Key, "go/")
		if !ok || IsGoChecksumDatabase(entry) {
			return "", unsupportedIndexKey(entry)
		}
		if !strings.HasSuffix(rest, "/@v/list") && !strings.HasSuffix(rest, "/@latest") {
			return "", unsupportedIndexKey(entry)
		}
		publicPath = "/go/" + rest

	case "cargo":
		switch {
		case entry.Key == "cargo/config.json":
			publicPath = "/crates/config.json"
		case strings.HasPrefix(entry.Key, "cargo/index/"):
			rest, ok := trimCachePrefix(entry.Key, "cargo/index/")
			if !ok {
				return "", unsupportedIndexKey(entry)
			}
			publicPath = "/crates/" + rest
		default:
			return "", unsupportedIndexKey(entry)
		}

	case "maven", "rubygems", "composer", "nuget", "conda", "cran", "alpine", "helm":
		prefix := entry.AdapterType + "/"
		rest, ok := trimCachePrefix(entry.Key, prefix)
		if !ok {
			return "", unsupportedIndexKey(entry)
		}
		publicPath = "/" + entry.AdapterType + "/" + rest

	case "huggingface":
		rest, ok := trimCachePrefix(entry.Key, "huggingface/")
		if !ok ||
			(!strings.HasPrefix(rest, "api/models/") && !strings.HasPrefix(rest, "api/datasets/")) ||
			strings.HasPrefix(rest, "__query__/") {
			return "", unsupportedIndexKey(entry)
		}
		publicPath = "/huggingface/" + rest

	case "apt":
		rest, ok := trimCachePrefix(entry.Key, "apt/")
		if !ok {
			return "", unsupportedIndexKey(entry)
		}
		repo, storedPath, ok := strings.Cut(rest, "/")
		if !ok || repo == "" || storedPath == "" {
			return "", unsupportedIndexKey(entry)
		}
		// CacheKey(repo, upstreamPath) stores both repo and the full
		// upstream path, so normal keys contain repo twice.
		if !strings.HasPrefix(storedPath, repo+"/") {
			return "", unsupportedIndexKey(entry)
		}
		storedPath = strings.TrimPrefix(storedPath, repo+"/")
		if !strings.HasPrefix(storedPath, "dists/") && !strings.HasPrefix(storedPath, "pool/") {
			return "", unsupportedIndexKey(entry)
		}
		publicPath = "/apt/" + repo + "/" + storedPath

	default:
		return "", fmt.Errorf("index refresh is not supported for adapter %q", entry.AdapterType)
	}

	if err := validateInternalProxyPath(publicPath); err != nil {
		return "", fmt.Errorf("unsafe cache index path for %q: %w", entry.Key, err)
	}
	return publicPath, nil
}

// IsGoChecksumDatabase reports whether entry holds an answer of the Go
// checksum database relay. Such an entry is cached as metadata, but it is
// verification data the go command asks for by itself, not an index.
func IsGoChecksumDatabase(entry db.CacheEntry) bool {
	return entry.AdapterType == "go" && strings.HasPrefix(entry.Key, db.GoSumDBKeyPrefix)
}

func trimCachePrefix(key, prefix string) (string, bool) {
	if !strings.HasPrefix(key, prefix) {
		return "", false
	}
	rest := strings.TrimPrefix(key, prefix)
	return rest, rest != ""
}

func unsupportedIndexKey(entry db.CacheEntry) error {
	return fmt.Errorf("unsupported %s index cache key %q", entry.AdapterType, entry.Key)
}

func validateInternalProxyPath(path string) error {
	if path == "" || !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		return errors.New("invalid absolute path")
	}
	decoded := path
	for {
		if strings.ContainsAny(decoded, "\\?#\x00\r\n") {
			return errors.New("path contains a forbidden character")
		}
		unescaped, err := url.PathUnescape(decoded)
		if err != nil {
			return errors.New("path contains invalid escaping")
		}
		if unescaped == decoded {
			break
		}
		decoded = unescaped
	}
	if strings.Contains(decoded, "//") {
		return errors.New("path contains an empty segment")
	}
	for _, r := range decoded {
		if r < 0x20 || r == 0x7f {
			return errors.New("path contains a control character")
		}
	}
	for _, segment := range strings.Split(decoded, "/") {
		if segment == "." || segment == ".." {
			return errors.New("path traversal is not allowed")
		}
	}
	return nil
}
