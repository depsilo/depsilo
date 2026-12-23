package pypi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	stdhtml "html"
	"io"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"go.uber.org/zap"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/packagepolicy"
	"depsilo/internal/upstream"
)

// errArtifactIdentityUnavailable marks /files artifacts whose package and
// version cannot be proven from the strict PEP 427 / PEP 625 filename or from
// the declaring package's simple index. The minimum-release-age gate refuses
// them; the known-malicious dataset alone refuses one only when a reading of
// its filename is known-malicious or snapshot-only mode excludes every
// reading.
var errArtifactIdentityUnavailable = errors.New("pypi artifact identity is unavailable")

// identityEcosystem is the dialect and blocklist ecosystem every PyPI-shaped
// route (including extra indexes) canonicalizes to.
const identityEcosystem = "pypi"

const (
	// Artifact identities are immutable, so a resolved identity stays valid
	// for a long time; negative results retry quickly.
	artifactIdentityPositiveTTL = time.Hour
	artifactIdentityNegativeTTL = 30 * time.Second
	artifactIdentityCacheLimit  = 4096
	// artifactIndexBodyLimit bounds how much of one project index page is
	// read while verifying a legacy filename.
	artifactIndexBodyLimit = 16 << 20
)

// archiveSuffixes are the files that Python packages are delivered in, in lower
// case: what pip installs, and the installers and system packages that older
// versions of PyPI took. Only wheels and strict PEP 625 .tar.gz names prove a
// package and version; the others need index verification.
var archiveSuffixes = []string{
	".whl", ".egg", ".zip", ".tar.gz", ".tgz", ".tar.bz2", ".tbz", ".tbz2", ".tar.xz", ".txz",
	".tar.lzma", ".tar.lz", ".tlz", ".tar.zst", ".tar.z", ".tar", ".exe", ".msi", ".rpm", ".deb", ".dmg",
}

var (
	simpleAnchorRe = regexp.MustCompile(`(?is)<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>(.*?)</a>`)
	htmlTagRe      = regexp.MustCompile(`(?s)<[^>]*>`)
)

// artifactIdentity is one authoritative (package, version) pair for a /files
// download.
type artifactIdentity struct {
	pkg     string
	version string
}

func (i artifactIdentity) ok() bool {
	return i.pkg != "" && i.version != ""
}

type artifactIdentityMemo struct {
	mu    sync.Mutex
	cache map[string]artifactIdentityEntry
}

type artifactIdentityEntry struct {
	identity  artifactIdentity
	expiresAt time.Time
}

// identityRequired reports whether a legacy archive's identity is resolved
// through its package index: the known-malicious dataset consults the
// blocklist with it, and the minimum-release-age gate ages the release.
func (h *Handler) identityRequired() bool {
	return h.provenanceRequired || h.blocklistCovered
}

// SetBlocklistCovered records that the synced known-malicious dataset covers
// PyPI, so legacy archives are resolved through their index and checked
// against the blocklist; one the index cannot prove is checked by every
// reading of its filename.
func (h *Handler) SetBlocklistCovered(covered bool) {
	h.blocklistCovered = covered
}

// resolveArtifactIdentity returns the identity for a /files download. PEP 427
// wheels and PEP 625 sdists carry it in the filename; every other archive
// shape is verified against the upstream simple index of each candidate
// package. Results are memoized per filename.
func (h *Handler) resolveArtifactIdentity(ctx context.Context, filename string) (artifactIdentity, error) {
	if identity, ok := strictArtifactIdentity(filename); ok {
		return identity, nil
	}
	if h.selector == nil {
		return artifactIdentity{}, fmt.Errorf("%w: no upstream selector", errArtifactIdentityUnavailable)
	}
	now := time.Now()
	if h.identityMemo != nil {
		h.identityMemo.mu.Lock()
		if entry, found := h.identityMemo.cache[filename]; found && now.Before(entry.expiresAt) {
			identity := entry.identity
			h.identityMemo.mu.Unlock()
			return identity, nil
		}
		h.identityMemo.mu.Unlock()
	}

	identity, err := h.lookupArtifactIdentity(ctx, filename)
	if err != nil {
		zap.L().Warn("pypi artifact identity is unavailable from its package index",
			zap.String("filename", filename),
			zap.Error(err),
		)
	}
	if h.identityMemo != nil {
		ttl := artifactIdentityPositiveTTL
		if !identity.ok() {
			ttl = artifactIdentityNegativeTTL
		}
		h.identityMemo.mu.Lock()
		if h.identityMemo.cache == nil {
			h.identityMemo.cache = make(map[string]artifactIdentityEntry)
		}
		h.identityMemo.cache[filename] = artifactIdentityEntry{identity: identity, expiresAt: now.Add(ttl)}
		for len(h.identityMemo.cache) > artifactIdentityCacheLimit {
			for cachedKey := range h.identityMemo.cache {
				delete(h.identityMemo.cache, cachedKey)
				break
			}
		}
		h.identityMemo.mu.Unlock()
	}
	return identity, err
}

func (h *Handler) lookupArtifactIdentity(ctx context.Context, filename string) (artifactIdentity, error) {
	base, ok := stripArchiveSuffix(filename)
	if !ok {
		return artifactIdentity{}, fmt.Errorf("%w: %s is not a recognizable Python artifact", errArtifactIdentityUnavailable, filename)
	}
	matches := make([]artifactIdentity, 0, 1)
	seen := make(map[string]bool, 4)
	dialect, err := packagepolicy.DialectFor(identityEcosystem)
	if err != nil {
		return artifactIdentity{}, fmt.Errorf("%w: %v", errArtifactIdentityUnavailable, err)
	}
	for _, candidate := range legacyCandidateSplits(base) {
		normalizedName, err := dialect.NormalizePackageName(candidate.pkg)
		if err != nil || seen[normalizedName] {
			continue
		}
		seen[normalizedName] = true
		version, err := packagepolicy.NormalizeVersion(identityEcosystem, candidate.version)
		if err != nil {
			continue
		}
		declared, err := h.simpleIndexDeclaresFile(ctx, normalizedName, filename)
		if err != nil {
			return artifactIdentity{}, err
		}
		if declared {
			matches = append(matches, artifactIdentity{pkg: normalizedName, version: version})
		}
	}
	if len(matches) != 1 {
		return artifactIdentity{}, fmt.Errorf("%w: %d simple-index candidates for %s", errArtifactIdentityUnavailable, len(matches), filename)
	}
	return matches[0], nil
}

// simpleIndexDeclaresFile reads one project index through the index cache and
// reports whether it declares exactly this artifact filename. A cached index
// answers while the upstream is unreachable: an artifact filename names the
// same project and version for as long as it exists.
func (h *Handler) simpleIndexDeclaresFile(ctx context.Context, pkg, filename string) (bool, error) {
	result, _, err := h.projectIndex(ctx, pkg)
	if err != nil {
		if upstream.IsNotFound(err) {
			return false, nil
		}
		return false, fmt.Errorf("%w: simple index for %s: %v", errArtifactIdentityUnavailable, pkg, err)
	}
	defer result.Reader.Close()
	body, err := io.ReadAll(io.LimitReader(result.Reader, artifactIndexBodyLimit+1))
	if err != nil {
		return false, fmt.Errorf("%w: read simple index for %s: %v", errArtifactIdentityUnavailable, pkg, err)
	}
	if len(body) > artifactIndexBodyLimit {
		return false, fmt.Errorf("%w: simple index for %s exceeds %d bytes", errArtifactIdentityUnavailable, pkg, artifactIndexBodyLimit)
	}
	declared, err := simpleIndexDeclaresFile(body, result.ContentType, filename)
	if err != nil {
		return false, fmt.Errorf("%w: %v", errArtifactIdentityUnavailable, err)
	}
	return declared, nil
}

// simpleIndexDeclaresFile inspects a PEP 691 JSON or PEP 503 HTML document for
// the exact artifact filename. Both the declared filename field and the URL
// basename are accepted; HTML pages are matched by anchor text or URL basename.
func simpleIndexDeclaresFile(body []byte, contentType, filename string) (bool, error) {
	trimmed := bytes.TrimSpace(body)
	if strings.Contains(strings.ToLower(contentType), "json") || (len(trimmed) > 0 && trimmed[0] == '{') {
		var document struct {
			Files []struct {
				Filename string `json:"filename"`
				URL      string `json:"url"`
			} `json:"files"`
		}
		if err := json.Unmarshal(trimmed, &document); err != nil {
			return false, fmt.Errorf("decode PyPI simple index: %w", err)
		}
		for _, file := range document.Files {
			if file.Filename == filename {
				return true, nil
			}
			if file.Filename == "" && linkBasename(file.URL) == filename {
				return true, nil
			}
		}
		return false, nil
	}
	for _, match := range simpleAnchorRe.FindAllStringSubmatch(string(body), -1) {
		href := match[1]
		if href == "" {
			href = match[2]
		}
		if linkBasename(href) == filename {
			return true, nil
		}
		text := strings.TrimSpace(stdhtml.UnescapeString(htmlTagRe.ReplaceAllString(match[3], "")))
		if text == filename {
			return true, nil
		}
	}
	return false, nil
}

func strictArtifactIdentity(filename string) (artifactIdentity, bool) {
	pkg, version := packagekey.ParsePypiFilename(filename)
	if pkg == "" || version == "" {
		return artifactIdentity{}, false
	}
	return artifactIdentity{pkg: packagekey.CanonicalPyPIName(pkg), version: version}, true
}

// coreMetadataArtifact returns the artifact whose PEP 658 core metadata is
// served as filename (the artifact filename plus ".metadata"), or filename
// itself when it is not a core-metadata file.
func coreMetadataArtifact(filename string) string {
	if artifact, ok := strings.CutSuffix(filename, ".metadata"); ok && artifact != "" {
		return artifact
	}
	return filename
}

func stripArchiveSuffix(filename string) (string, bool) {
	lower := strings.ToLower(filename)
	for _, suffix := range archiveSuffixes {
		if !strings.HasSuffix(lower, suffix) {
			continue
		}
		base := filename[:len(filename)-len(suffix)]
		if base == "" {
			return "", false
		}
		return base, true
	}
	return "", false
}

type legacyCandidate struct {
	pkg     string
	version string
}

// filenameIdentityCandidates reads an archive filename at every hyphen,
// for an artifact whose package index could not prove its identity: the name
// in the PyPI dialect's normal form, and as the version both the rest of the
// filename and its first hyphen-free segment (an egg's or a platform
// archive's release), each kept only when it is a PEP 440 version. A wheel
// needs it when its name breaks PEP 427, as evil-v1.0-py3-none-any.whl does: pip
// installs that as 1.0. A filename that is no archive has no reading.
func filenameIdentityCandidates(filename string) []adapter.PackageIdentity {
	base, ok := stripArchiveSuffix(filename)
	if !ok {
		return nil
	}
	dialect, err := packagepolicy.DialectFor(identityEcosystem)
	if err != nil {
		return nil
	}
	candidates := make([]adapter.PackageIdentity, 0, 2)
	seen := make(map[adapter.PackageIdentity]bool, 4)
	for _, split := range legacyCandidateSplits(base) {
		name, err := dialect.NormalizePackageName(split.pkg)
		if err != nil {
			continue
		}
		release, _, _ := strings.Cut(split.version, "-")
		for _, raw := range []string{split.version, releaseVersion(release)} {
			version, err := packagepolicy.NormalizeVersion(identityEcosystem, raw)
			if err != nil {
				continue
			}
			candidate := adapter.PackageIdentity{Package: name, Version: version}
			if !seen[candidate] {
				seen[candidate] = true
				candidates = append(candidates, candidate)
			}
		}
	}
	return candidates
}

// releaseVersion cuts the platform that old distutils archives add to a version
// (1.0.win32, 1.0.linux). A value without a PEP 440 version stays as it is.
func releaseVersion(value string) string {
	for version := value; version != ""; version = version[:max(strings.LastIndexByte(version, '.'), 0)] {
		if _, err := packagepolicy.NormalizeVersion(identityEcosystem, version); err == nil {
			return version
		}
	}
	return value
}

// legacyCandidateSplits tries every hyphen boundary. Verification against the
// declaring package index rejects the wrong splits, exactly like the RubyGems
// and Helm resolvers.
func legacyCandidateSplits(base string) []legacyCandidate {
	candidates := make([]legacyCandidate, 0, strings.Count(base, "-"))
	for index := 1; index < len(base)-1; index++ {
		if base[index] != '-' {
			continue
		}
		pkg, version := base[:index], base[index+1:]
		if pkg == "" || version == "" {
			continue
		}
		candidates = append(candidates, legacyCandidate{pkg: pkg, version: version})
	}
	return candidates
}

func linkBasename(raw string) string {
	raw = strings.TrimSpace(stdhtml.UnescapeString(raw))
	if raw == "" {
		return ""
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	escaped := parsed.EscapedPath()
	index := strings.LastIndex(escaped, "/")
	name, err := url.PathUnescape(escaped[index+1:])
	if err != nil {
		return ""
	}
	return name
}
