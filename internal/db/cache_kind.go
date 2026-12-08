package db

import "strings"

// GoSumDBKeyPrefix starts every cache key of the Go adapter's checksum
// database relay. The answers are verification data that the go command
// checks against the database's public key itself: metadata, never a
// dependency artifact, and no index an operator can list or refresh.
const GoSumDBKeyPrefix = "go/sumdb/"

// ClassifyCacheKind derives whether a generated adapter cache key is mutable
// metadata or an immutable artifact, so classification remains correct even
// when operators configure ttl_index greater than the tamper-detection
// threshold.
func ClassifyCacheKind(adapterType, key string) string {
	adapterType = strings.ToLower(adapterType)
	if adapterType == "huggingface" {
		if huggingFaceMetadataKey(key) {
			return CacheKindMetadata
		}
		return CacheKindArtifact
	}

	// The relay writes its prefix in lower case and the Go handler matches the
	// "sumdb" path element exactly; a module request spelled "Sumdb" is a
	// module request, so the prefix is tested before the key is folded.
	goSumDB := adapterType == "go" && strings.HasPrefix(key, GoSumDBKeyPrefix)
	key = strings.ToLower(key)
	metadata := false
	switch {
	case adapterType == "relay":
		// Cascade relay entries carry the child's own classification in the key
		// prefix so the parent refreshes metadata synchronously and may serve
		// immutable artifacts stale while verifying them in the background.
		metadata = strings.HasPrefix(key, "relay-v1/index/")
	case strings.Contains(key, "/simple/") && strings.HasSuffix(key, "/index.html"):
		metadata = true // PyPI and configured extra indexes
	case adapterType == "npm":
		metadata = strings.HasSuffix(key, "/metadata.json")
	case adapterType == "apt":
		metadata = hasAnySuffix(key, "inrelease", "release", "release.gpg", "packages", "packages.gz", "packages.xz", "packages.bz2", "sources", "sources.gz", "sources.xz")
	case adapterType == "go":
		// "latest" and lookup answers end in the tree head of the moment, so
		// their bytes legitimately differ from one fetch to the next.
		metadata = goSumDB ||
			strings.HasSuffix(key, "/@v/list") || strings.HasSuffix(key, "/@latest")
	case adapterType == "cargo":
		metadata = key == "cargo/config.json" || strings.HasPrefix(key, "cargo/index/")
	case adapterType == "maven":
		metadata = strings.HasSuffix(key, "maven-metadata.xml") || strings.Contains(key, "-snapshot")
	case adapterType == "rubygems":
		metadata = !(strings.Contains(key, "/gems/") && strings.HasSuffix(key, ".gem")) &&
			!(strings.Contains(key, "/quick/") && strings.HasSuffix(key, ".gemspec.rz"))
	case adapterType == "composer":
		metadata = key == "composer/packages.json" || strings.HasPrefix(key, "composer/p2/")
	case adapterType == "nuget":
		metadata = !strings.HasSuffix(key, ".nupkg")
	case adapterType == "conda":
		metadata = !strings.HasSuffix(key, ".tar.bz2") && !strings.HasSuffix(key, ".conda")
	case adapterType == "cran":
		metadata = !hasAnySuffix(key, ".tar.gz", ".zip", ".tgz")
	case adapterType == "alpine":
		metadata = hasAnySuffix(key, "apkindex.tar.gz", "/apkindex", ".txt")
	case adapterType == "helm":
		metadata = !strings.HasSuffix(key, ".tgz")
	case adapterType == "docker":
		metadata = strings.Contains(key, "/tags/") || dockerTaggedManifestKey(key)
	}
	if metadata {
		return CacheKindMetadata
	}
	return CacheKindArtifact
}

func huggingFaceMetadataKey(key string) bool {
	const prefix = "huggingface/"
	if !strings.HasPrefix(key, prefix) {
		return false
	}

	parts := strings.Split(strings.TrimPrefix(key, prefix), "/")
	if len(parts) >= 4 && parts[0] == "__query__" && isLowerHexSHA256(parts[2]) {
		return parts[1] == "metadata"
	}
	return len(parts) >= 3 && parts[0] == "api" &&
		(parts[1] == "models" || parts[1] == "datasets")
}

func isLowerHexSHA256(value string) bool {
	if len(value) != 64 {
		return false
	}
	for i := range value {
		if (value[i] < '0' || value[i] > '9') && (value[i] < 'a' || value[i] > 'f') {
			return false
		}
	}
	return true
}

func dockerTaggedManifestKey(key string) bool {
	const marker = "/manifests/"
	idx := strings.Index(key, marker)
	if idx < 0 {
		return false
	}
	rest := strings.TrimPrefix(key[idx+len(marker):], "/")
	lastSlash := strings.LastIndex(rest, "/")
	if lastSlash < 0 || lastSlash == len(rest)-1 {
		return false
	}
	reference := rest[lastSlash+1:]
	return !strings.HasPrefix(reference, "sha256__")
}

func hasAnySuffix(value string, suffixes ...string) bool {
	for _, suffix := range suffixes {
		if strings.HasSuffix(value, suffix) {
			return true
		}
	}
	return false
}
