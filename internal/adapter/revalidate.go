package adapter

import (
	"context"
	"net/http"

	"depsilo/internal/cache"
	"depsilo/internal/upstream"
)

// RevalidationHeaders returns headers plus If-None-Match and
// If-Modified-Since for the cached copy a fetch is revalidating, if any. A
// first fill, and a refill that must replace its copy, sends headers alone.
func RevalidationHeaders(ctx context.Context, headers map[string]string) map[string]string {
	return withConditionalHeaders(headers, cache.ConditionalHeaders(ctx))
}

// RevalidationHeadersFor is RevalidationHeaders for a copy that the adapter
// prepares for the member that serves it (cache.WithSource), such as an npm
// packument whose tarball references name that member's provenance source:
// the stored validators go only to the member whose source ID the copy was
// prepared for. Any other member, including one whose identity changed since
// the fill, is asked without them, so its answer replaces the copy.
func RevalidationHeadersFor(ctx context.Context, sourceID string, headers map[string]string) map[string]string {
	return withConditionalHeaders(headers, cache.ConditionalHeadersFor(ctx, sourceID))
}

func withConditionalHeaders(headers, conditional map[string]string) map[string]string {
	if len(conditional) == 0 {
		return headers
	}
	merged := make(map[string]string, len(headers)+len(conditional))
	for name, value := range headers {
		merged[name] = value
	}
	for name, value := range conditional {
		merged[name] = value
	}
	return merged
}

// NotModified reports whether a fetch answered 304 to the stored validators,
// closing the response body when it did. The caller returns
// cache.ErrNotModified, so the cached copy is kept and extended; a 304 is the
// pool's answer and never moves on to another member.
func NotModified(result *upstream.FetchResult) bool {
	if result == nil || result.StatusCode != http.StatusNotModified {
		return false
	}
	if result.Body != nil {
		_ = result.Body.Close()
	}
	return true
}
