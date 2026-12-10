package pypi

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// IndexCacheKey returns the cache key for a package's simple index page.
func IndexCacheKey(prefix, packageName string) string {
	return prefix + "/simple/" + canonicalProjectName(packageName) + "/index.html"
}

// signedIndexCacheKey versions cached index HTML by both token format and
// signing key. Cached pages contain signed artifact references, so neither an
// old token format nor references signed by a rotated key may be reused.
func signedIndexCacheKey(prefix, packageName string, signingKey []byte) string {
	digest := sha256.Sum256(signingKey)
	return prefix + "/simple/" + canonicalProjectName(packageName) +
		"/_signed/" + externalArtifactTokenVersion + "/" + hex.EncodeToString(digest[:]) + "/index.html"
}

// canonicalProjectName applies the PEP 503 identity rule used by PyPI: ASCII
// case-folding plus collapse of every run of '.', '_' and '-' to one '-'.
// Request validation owns rejection of malformed names; cache identity must at
// least ensure every valid alias reaches the same object.
func canonicalProjectName(packageName string) string {
	var normalized strings.Builder
	normalized.Grow(len(packageName))
	separator := false
	for _, character := range strings.ToLower(packageName) {
		if character == '.' || character == '_' || character == '-' {
			separator = true
			continue
		}
		if separator {
			normalized.WriteByte('-')
			separator = false
		}
		normalized.WriteRune(character)
	}
	if separator {
		normalized.WriteByte('-')
	}
	return normalized.String()
}

// IndexPackageFromCacheKey extracts the project name from either the unsigned
// index-key shape or the versioned signed shape used by extra indexes.
func IndexPackageFromCacheKey(prefix, key string) (string, bool) {
	rest, ok := strings.CutPrefix(key, prefix+"/simple/")
	if !ok {
		return "", false
	}
	parts := strings.Split(rest, "/")
	if len(parts) == 2 && validIndexPackage(parts[0]) && parts[1] == "index.html" {
		return parts[0], true
	}
	if len(parts) == 5 && validIndexPackage(parts[0]) && parts[1] == "_signed" &&
		validTokenCacheVersion(parts[2]) && validLowerHexSHA256(parts[3]) && parts[4] == "index.html" {
		return parts[0], true
	}
	return "", false
}

func validIndexPackage(value string) bool {
	return value != "" && value != "." && value != ".." && !strings.ContainsAny(value, "\\?#\x00\r\n")
}

func validTokenCacheVersion(value string) bool {
	if len(value) < 2 || value[0] != 'v' {
		return false
	}
	for _, character := range value[1:] {
		if character < '0' || character > '9' {
			return false
		}
	}
	return true
}

func validLowerHexSHA256(value string) bool {
	if len(value) != sha256.Size*2 {
		return false
	}
	for _, character := range value {
		if (character < '0' || character > '9') && (character < 'a' || character > 'f') {
			return false
		}
	}
	return true
}

// FileCacheKey returns the cache key for a package file.
func FileCacheKey(prefix, filepath string) string {
	return prefix + "/files/" + strings.TrimPrefix(filepath, "/")
}

// ExternalFileCacheKey gives a fixed external target one compact cache
// identity without storing its full URL (or a reversible token) in cache
// metadata and storage paths. When the index declared the file's SHA-256 the
// key ends in it, so the cache verifies the download against its own key and
// a republished file under the same URL gets a new key.
func ExternalFileCacheKey(prefix, targetURL, declaredSHA256 string) string {
	digest := sha256.Sum256([]byte(targetURL))
	key := prefix + "/files/_external/sha256/" + hex.EncodeToString(digest[:])
	if validLowerHexSHA256(declaredSHA256) {
		key += "/" + declaredSHA256
	}
	return key
}
