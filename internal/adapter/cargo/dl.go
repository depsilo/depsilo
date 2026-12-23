package cargo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strings"
	"sync"
	"time"

	"go.uber.org/zap"

	"depsilo/internal/adapter"
	"depsilo/internal/packagepolicy"
	"depsilo/internal/upstream"
)

// Every member of a cargo group declares where its crates download from in
// the dl key of its own config.json, and the index path Depsilo serves says
// nothing about it: crates.io serves crates from static.crates.io and rsproxy
// from its CDN, neither under the index URL. Depsilo therefore resolves each
// member's dl the way cargo does and downloads through that member.

// dlMarkers are the placeholders cargo substitutes in a dl template.
var dlMarkers = []string{"{crate}", "{version}", "{prefix}", "{lowerprefix}", "{sha256-checksum}"}

// dlFailureTTL bounds how long a member whose config.json could not be read
// uses the fallback download path before Depsilo asks again.
const dlFailureTTL = 30 * time.Second

// maxConfigJSONBytes bounds a member's config.json.
const maxConfigJSONBytes = 64 << 10

var errUnsafeDL = errors.New("cargo dl would download over plain http from an https registry")

type dlMemo struct {
	mu      sync.Mutex
	entries map[string]dlEntry
}

type dlEntry struct {
	template  string
	expiresAt time.Time
}

// memberDLTemplate returns the dl template of member: its own config.json's
// dl, kept for the metadata TTL and never stored in the shared cache, or
// "<URL>/api/v1/crates" when config.json has none or cannot be read.
func (h *Handler) memberDLTemplate(ctx context.Context, member *upstream.Upstream) (string, error) {
	key := fmt.Sprintf("%d\x00%s", member.ID, member.URL)
	now := time.Now()
	h.dl.mu.Lock()
	if entry, ok := h.dl.entries[key]; ok && now.Before(entry.expiresAt) {
		h.dl.mu.Unlock()
		return entry.template, checkDLScheme(member, entry.template)
	}
	h.dl.mu.Unlock()

	template, err := fetchDLTemplate(ctx, member)
	ttl := h.cfg.MetadataTTL
	if err != nil || template == "" {
		if err != nil {
			zap.L().Info("cargo registry config.json unavailable; downloading from the index URL",
				zap.String("upstream", member.Name), zap.Error(err))
		}
		template = strings.TrimSuffix(member.URL, "/") + "/api/v1/crates"
		ttl = min(ttl, dlFailureTTL)
	}
	if ttl > 0 {
		h.dl.mu.Lock()
		if h.dl.entries == nil {
			h.dl.entries = make(map[string]dlEntry)
		}
		h.dl.entries[key] = dlEntry{template: template, expiresAt: now.Add(ttl)}
		h.dl.mu.Unlock()
	}
	return template, checkDLScheme(member, template)
}

func fetchDLTemplate(ctx context.Context, member *upstream.Upstream) (string, error) {
	result, err := member.Fetch(ctx, "/config.json")
	if err != nil {
		return "", err
	}
	defer result.Body.Close()
	body, err := io.ReadAll(io.LimitReader(result.Body, maxConfigJSONBytes+1))
	if err != nil {
		return "", err
	}
	if len(body) > maxConfigJSONBytes {
		return "", errors.New("config.json is too large")
	}
	var document struct {
		DL string `json:"dl"`
	}
	if err := json.Unmarshal(body, &document); err != nil {
		return "", fmt.Errorf("decode config.json: %w", err)
	}
	template := strings.TrimSpace(document.DL)
	if template == "" {
		return "", nil
	}
	parsed, err := url.Parse(template)
	if err != nil || !parsed.IsAbs() || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", fmt.Errorf("config.json dl %q is not an absolute http(s) URL", template)
	}
	return template, nil
}

// checkDLScheme refuses a dl that would download over plain http from a
// registry reached over https: cargo still checks the crate's checksum, but
// a downgrade exposes which crates the network asks for.
func checkDLScheme(member *upstream.Upstream, template string) error {
	if strings.HasPrefix(strings.ToLower(member.URL), "https://") && strings.HasPrefix(strings.ToLower(template), "http://") {
		return errUnsafeDL
	}
	return nil
}

// downloadURL expands a dl template with cargo's rules: the markers are
// substituted, and a template without any of them gets
// /{crate}/{version}/download appended. {sha256-checksum} is the checksum the
// member's own index declares for the version.
func (h *Handler) downloadURL(ctx context.Context, member *upstream.Upstream, template, crate, version string) (string, error) {
	hasMarker := false
	for _, marker := range dlMarkers {
		if strings.Contains(template, marker) {
			hasMarker = true
			break
		}
	}
	if !hasMarker {
		return strings.TrimSuffix(template, "/") + "/" + url.PathEscape(crate) + "/" + url.PathEscape(version) + "/download", nil
	}
	prefix := cratePrefix(crate)
	replacements := []string{
		"{crate}", url.PathEscape(crate),
		"{version}", url.PathEscape(version),
		"{prefix}", prefix,
		"{lowerprefix}", strings.ToLower(prefix),
	}
	if strings.Contains(template, "{sha256-checksum}") {
		checksum, err := memberIndexChecksum(ctx, member, crate, version)
		if err != nil {
			return "", err
		}
		replacements = append(replacements, "{sha256-checksum}", checksum)
	}
	return strings.NewReplacer(replacements...).Replace(template), nil
}

// cratePrefix is cargo's index directory prefix of a crate name, with the
// name's own spelling: "1", "2", "3/{first}", or "{first two}/{next two}".
func cratePrefix(crate string) string {
	switch len(crate) {
	case 0:
		return ""
	case 1:
		return "1"
	case 2:
		return "2"
	case 3:
		return "3/" + crate[:1]
	default:
		return crate[:2] + "/" + crate[2:4]
	}
}

// memberIndexChecksum reads the checksum of crate@version from the member's
// own index file, so the URL a member builds from its checksum marker names
// the bytes that member declares.
func memberIndexChecksum(ctx context.Context, member *upstream.Upstream, crate, version string) (string, error) {
	prefix, name, ok := cargoIndexPath(crate)
	if !ok {
		return "", errors.New("invalid crate name")
	}
	result, err := member.Fetch(ctx, adapter.UpstreamPath(prefix+"/"+name))
	if err != nil {
		return "", fmt.Errorf("read the index of %s for its checksum: %w", crate, err)
	}
	defer result.Body.Close()
	dialect, err := packagepolicy.DialectFor("cargo")
	if err != nil {
		return "", err
	}
	decoder := json.NewDecoder(result.Body)
	for {
		var entry cargoIndexEntry
		if err := decoder.Decode(&entry); err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			return "", fmt.Errorf("decode the index of %s: %w", crate, err)
		}
		if comparison, err := dialect.CompareVersions(entry.Version, version); err == nil && comparison == 0 && entry.CKSum != "" {
			return strings.ToLower(entry.CKSum), nil
		}
	}
	return "", fmt.Errorf("the index of %s has no checksum for %s", crate, version)
}

// fetchCrate downloads crate@version through member from the location its
// dl declares. A location under the member's own URL is fetched as part of
// that member, so its health accounting stays as before.
func (h *Handler) fetchCrate(ctx context.Context, member *upstream.Upstream, crate, version string) (*upstream.FetchResult, error) {
	template, err := h.memberDLTemplate(ctx, member)
	if err != nil {
		return nil, err
	}
	target, err := h.downloadURL(ctx, member, template, crate, version)
	if err != nil {
		return nil, err
	}
	base := strings.TrimSuffix(member.URL, "/") + "/"
	if rest, ok := strings.CutPrefix(target, base); ok {
		return member.Fetch(ctx, "/"+rest)
	}
	return member.FetchURL(ctx, target)
}
