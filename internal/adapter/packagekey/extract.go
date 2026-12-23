// Package packagekey derives package metadata (name, version, file kind)
// from cache keys. The cache layer is intentionally ignorant of ecosystem
// formats — these helpers translate adapter-shaped keys back into the
// human-readable identifiers used by stats, search, and security scanning.
package packagekey

import (
	"net/url"
	"regexp"
	"strings"

	"depsilo/internal/gomoduleidentity"
)

// NPMExactIdentityCachePrefix namespaces npm cache keys, which keep the exact
// case of the package name: npm package identities are case-sensitive.
const NPMExactIdentityCachePrefix = "npm-exact-v1/"

// ExtractName returns the package name that a cache key establishes, or ""
// when it establishes none. A name is never guessed: a wrong one would put
// another package into scans, project records and the tamper ledger.
func ExtractName(adapterType, key string) string {
	if name, _ := artifactIdentity(adapterType, key); name != "" {
		return name
	}
	return metadataName(adapterType, key)
}

// ExtractVersion returns the version that a cache key establishes, or "" when
// it establishes none.
func ExtractVersion(adapterType, key string) string {
	_, version := artifactIdentity(adapterType, key)
	return version
}

// artifactIdentity reads the package and version of the one artifact a cache
// key stands for. Both come from the same reading of the file name, so they
// cannot name different packages. Names are the ones a client asks for: a
// conda or Alpine name leaves out the channel or repository that Package Rules
// put before it.
func artifactIdentity(adapterType, key string) (name, version string) {
	if speaksPyPI(adapterType) {
		// Artifact links may use arbitrary filenames. Only the strict PEP
		// 427/625 parser is authoritative enough for cache identity.
		if file, ok := strings.CutPrefix(pypiKeyPath(adapterType, key), "/files/"); ok {
			name, version := ParsePypiFilename(file[strings.LastIndexByte(file, '/')+1:])
			return CanonicalPyPIName(name), version
		}
		return "", ""
	}
	path, ok := strings.CutPrefix(key, adapterType+"/")
	if !ok && adapterType != "npm" {
		return "", ""
	}
	filename := path[strings.LastIndexByte(path, '/')+1:]
	switch adapterType {
	case "apt":
		// Repository metadata and source-package files do not identify one
		// installable binary package.
		if base, ok := trimDebianPackageExtension(filename); ok {
			name, rest, _ := strings.Cut(base, "_")
			version, _, _ := strings.Cut(rest, "_")
			return name, version
		}
	case "npm":
		return npmTarballIdentity(key)
	case "go":
		return goModuleFileIdentity(path)
	case "cargo":
		// Sparse-index filenames are lowercased by the protocol even though the
		// package identity inside the index record is case-sensitive, so only
		// the crate file establishes a name.
		if crate, ok := strings.CutPrefix(path, "crates/"); ok {
			name, file, _ := strings.Cut(crate, "/")
			version, isCrate := strings.CutSuffix(file, ".crate")
			if isCrate && name != "" && version != "" && !strings.Contains(version, "/") {
				return name, version
			}
		}
	case "maven":
		return ParseMavenPath(path)
	case "rubygems":
		if gem, ok := strings.CutPrefix(path, "gems/"); ok {
			return ParseRubygemsFilename(gem)
		}
		if spec, ok := strings.CutSuffix(filename, ".gemspec.rz"); ok {
			return ParseRubygemsFilename(spec + ".gem")
		}
	case "composer":
		// The key names the archive by its source reference. Only the adapter
		// knows the version (WithIdentity).
		if strings.HasPrefix(path, "dist/") {
			name, _ := ParseComposerPath(path)
			return name, ""
		}
	case "conda":
		return parseCondaFilename(filename)
	case "cran":
		return ParseCranPath(path)
	case "alpine":
		return parseAlpineFilename(filename)
	case "nuget":
		return parseNugetPackagePath(trimNugetQueryMarker(path))
	case "helm":
		return ParseHelmPath(path)
	case "docker":
		if _, manifest, ok := strings.Cut(path, "/manifests/"); ok {
			if slash := strings.LastIndexByte(manifest, '/'); slash > 0 {
				return manifest[:slash], decodeDigestReference(manifest[slash+1:])
			}
		}
	case "huggingface":
		repo, ref, _ := parseHuggingFaceFileKey(key)
		return repo, ref
	}
	return "", ""
}

// metadataName reads the package that a metadata document describes.
func metadataName(adapterType, key string) string {
	if speaksPyPI(adapterType) {
		if rest, ok := strings.CutPrefix(pypiKeyPath(adapterType, key), "/simple/"); ok {
			name, _, _ := strings.Cut(rest, "/")
			return name
		}
		return ""
	}
	switch adapterType {
	case "npm":
		return npmPackageName(key)
	case "go":
		path := strings.TrimPrefix(key, "go/")
		escaped, _, found := strings.Cut(path, "/@v/")
		if !found {
			escaped, _, found = strings.Cut(path, "/@latest")
		}
		if modulePath, err := gomoduleidentity.DecodeProxyPath(escaped); found && err == nil {
			return modulePath
		}
	case "rubygems":
		if name, ok := strings.CutPrefix(key, "rubygems/info/"); ok {
			return name
		}
	case "composer":
		if name, ok := ParseComposerPath(strings.TrimPrefix(key, "composer/")); ok {
			return name
		}
	case "nuget":
		// v3/registration<variant>/<id>/...
		parts := strings.Split(strings.TrimPrefix(key, "nuget/"), "/")
		if len(parts) >= 4 && parts[0] == "v3" && strings.HasPrefix(parts[1], "registration") {
			return parts[2]
		}
		// <package base address>/<id>/index.json lists the versions.
		if n := len(parts); n >= 3 && parts[n-1] == "index.json" &&
			(parts[n-3] == "v3-flatcontainer" || parts[n-3] == "package") {
			return parts[n-2]
		}
	case "docker":
		if _, image, ok := strings.Cut(key, "/tags/"); ok {
			return strings.TrimSuffix(image, "/list")
		}
	case "huggingface":
		repo, _ := parseHuggingFaceMetadataKey(key)
		return repo
	}
	return ""
}

func npmPackageName(key string) string {
	path, ok := strings.CutPrefix(key, NPMExactIdentityCachePrefix)
	if !ok {
		return ""
	}
	name, rest, _ := strings.Cut(path, "/")
	if strings.HasPrefix(name, "@") {
		if rest == "" {
			return ""
		}
		unscoped, _, _ := strings.Cut(rest, "/")
		return name + "/" + unscoped
	}
	return name
}

func npmTarballIdentity(key string) (name, version string) {
	name = npmPackageName(key)
	base, ok := strings.CutSuffix(key[strings.LastIndexByte(key, '/')+1:], ".tgz")
	if !ok || name == "" {
		return "", ""
	}
	// A version may contain hyphens (1.0.0-beta.1). The conventional
	// <unscoped-name>-<version> prefix separates it exactly; a registry that
	// names its files otherwise leaves the version to be found by its form.
	if version, ok := strings.CutPrefix(base, name[strings.LastIndexByte(name, '/')+1:]+"-"); ok {
		return name, version
	}
	_, version = splitSemVerFilename(base)
	return name, version
}

func goModuleFileIdentity(path string) (module, version string) {
	escaped, file, ok := strings.Cut(path, "/@v/")
	if !ok {
		return "", ""
	}
	for _, extension := range []string{".zip", ".mod", ".info"} {
		escapedVersion, ok := strings.CutSuffix(file, extension)
		if !ok {
			continue
		}
		module, moduleErr := gomoduleidentity.DecodeProxyPath(escaped)
		version, versionErr := gomoduleidentity.DecodeProxyVersion(escapedVersion)
		if moduleErr != nil || versionErr != nil {
			return "", ""
		}
		return module, version
	}
	return "", ""
}

// nugetQueryMarker matches what the NuGet adapter puts before the extension of
// a key whose request carried a query.
var nugetQueryMarker = regexp.MustCompile(`\.__query__\.[0-9a-f]{64}(\.nupkg)$`)

func trimNugetQueryMarker(path string) string {
	return nugetQueryMarker.ReplaceAllString(path, "$1")
}

// parseNugetPackagePath reads <id>/<version>/<id>.<version>.nupkg, or the
// <id>.nuspec beside it, below any package base address: nuget.org uses v3-flatcontainer/, while a private feed
// such as BaGet uses v3/package/.
func parseNugetPackagePath(path string) (id, version string) {
	segments := strings.Split(path, "/")
	if len(segments) < 4 {
		return "", ""
	}
	id, version, filename := segments[len(segments)-3], segments[len(segments)-2], segments[len(segments)-1]
	if strings.EqualFold(filename, id+".nuspec") && version != "" {
		return id, version
	}
	return ParseNugetPath("v3-flatcontainer/" + id + "/" + version + "/" + filename)
}

// decodeDigestReference restores the colon of a digest, which cache keys
// write as two underscores. A tag may contain underscores and stays as it is.
func decodeDigestReference(reference string) string {
	if algorithm, value, ok := strings.Cut(reference, "__"); ok && (algorithm == "sha256" || algorithm == "sha512") {
		return algorithm + ":" + value
	}
	return reference
}

func trimDebianPackageExtension(value string) (string, bool) {
	for _, extension := range []string{".udeb", ".deb"} {
		if strings.HasSuffix(value, extension) {
			return strings.TrimSuffix(value, extension), true
		}
	}
	return value, false
}

func parseHuggingFaceFileKey(key string) (repo, ref string, ok bool) {
	const prefix = "huggingface/"
	if !strings.HasPrefix(key, prefix) {
		return "", "", false
	}

	rest := strings.TrimPrefix(key, prefix)
	if strings.HasPrefix(rest, "__query__/") {
		// Query-bearing representations live in an unreachable structural
		// namespace: __query__/{kind}/{hash}/{original-key-without-prefix}.
		queryParts := strings.Split(rest, "/")
		if len(queryParts) >= 4 &&
			(queryParts[1] == "artifact" || queryParts[1] == "metadata") &&
			isLowerHexSHA256(queryParts[2]) {
			if queryParts[1] != "artifact" {
				return "", "", false
			}
			rest = strings.Join(queryParts[3:], "/")
		}
	}

	parts := strings.Split(rest, "/")
	if len(parts) == 0 || parts[0] == "api" {
		return "", "", false
	}

	maxRepoSegments := 2
	if parts[0] == "datasets" {
		maxRepoSegments = 3
	}
	if maxRepoSegments >= len(parts) {
		maxRepoSegments = len(parts) - 1
	}
	for i := maxRepoSegments; i >= 1; i-- {
		if parts[i] != "resolve" && parts[i] != "raw" {
			continue
		}
		if i+2 >= len(parts) || parts[i+1] == "" ||
			strings.Join(parts[i+2:], "/") == "" {
			return "", "", false
		}
		repoParts := make([]string, i)
		for index, part := range parts[:i] {
			decoded, err := url.PathUnescape(part)
			if err != nil || decoded == "" || decoded == "." || decoded == ".." {
				return "", "", false
			}
			repoParts[index] = decoded
		}
		decodedRef, err := url.PathUnescape(parts[i+1])
		if err != nil || decodedRef == "" || decodedRef == "." || decodedRef == ".." {
			return "", "", false
		}
		repo = strings.Join(repoParts, "/")
		if repo == "" {
			return "", "", false
		}
		return repo, decodedRef, true
	}

	return "", "", false
}

func parseHuggingFaceMetadataKey(key string) (repo string, ok bool) {
	const prefix = "huggingface/"
	if !strings.HasPrefix(key, prefix) {
		return "", false
	}

	rest := strings.TrimPrefix(key, prefix)
	if strings.HasPrefix(rest, "__query__/") {
		// Query-bearing metadata retains the original structural key after the
		// opaque hash, so package-level operations can still find every
		// representation without retaining any query values.
		queryParts := strings.Split(rest, "/")
		if len(queryParts) < 4 ||
			queryParts[1] != "metadata" ||
			!isLowerHexSHA256(queryParts[2]) {
			return "", false
		}
		rest = strings.Join(queryParts[3:], "/")
	}

	parts := strings.Split(rest, "/")
	if len(parts) < 3 || parts[0] != "api" ||
		(parts[1] != "models" && parts[1] != "datasets") {
		return "", false
	}

	route := parts[2:]
	decoded := make([]string, len(route))
	for index, part := range route {
		component, err := url.PathUnescape(part)
		if err != nil || component == "" || component == "." || component == ".." {
			return "", false
		}
		decoded[index] = component
	}

	// Hub repository identifiers contain one component or owner/name. Prefer
	// the two-component boundary because a repository itself may legally be
	// named "tree" or "revision".
	splitAt := -1
	maxSplit := 2
	if len(decoded)-2 < maxSplit {
		maxSplit = len(decoded) - 2
	}
	for index := maxSplit; index >= 1; index-- {
		if decoded[index] == "tree" || decoded[index] == "revision" {
			splitAt = index
			break
		}
	}

	var repoParts []string
	if splitAt < 0 {
		if len(decoded) < 1 || len(decoded) > 2 {
			return "", false
		}
		repoParts = decoded
	} else {
		repoParts = decoded[:splitAt]
		if len(repoParts) < 1 || len(repoParts) > 2 || splitAt+1 >= len(decoded) {
			return "", false
		}
		if decoded[splitAt] == "revision" && splitAt+2 != len(decoded) {
			return "", false
		}
	}

	repo = strings.Join(repoParts, "/")
	if parts[1] == "datasets" {
		repo = "datasets/" + repo
	}
	return repo, repo != ""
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
