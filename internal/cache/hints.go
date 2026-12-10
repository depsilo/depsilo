package cache

import (
	"context"
	"io"
	"time"

	"depsilo/internal/digest"
)

type expectedDigestsContextKey struct{}
type metadataTTLContextKey struct{}
type revalidateContextKey struct{}
type storedValidatorsContextKey struct{}

// WithExpectedDigests declares digests the content of this request's key must
// match, such as npm integrity, a resolved Cargo or RubyGems checksum, a PyPI
// index hash or a cascade child's declaration. Each digest is its own fact;
// pass alternatives for one fact through WithExpectation instead. Invalid
// digests are ignored.
func WithExpectedDigests(ctx context.Context, digests ...digest.Digest) context.Context {
	expectations := make([]digest.Expectation, 0, len(digests))
	for _, d := range digests {
		if d.Valid() {
			expectations = append(expectations, digest.Expectation{Source: digest.SourceMetadata, AnyOf: []digest.Digest{d}})
		}
	}
	return withExpectations(ctx, expectations...)
}

// WithExpectation declares one fact any of whose digests the content must
// match, as for every value of the strongest SRI algorithm.
func WithExpectation(ctx context.Context, anyOf ...digest.Digest) context.Context {
	valid := make([]digest.Digest, 0, len(anyOf))
	for _, d := range anyOf {
		if d.Valid() {
			valid = append(valid, d)
		}
	}
	if len(valid) == 0 {
		return ctx
	}
	return withExpectations(ctx, digest.Expectation{Source: digest.SourceMetadata, AnyOf: valid})
}

func withExpectations(ctx context.Context, expectations ...digest.Expectation) context.Context {
	if len(expectations) == 0 {
		return ctx
	}
	merged := append(expectedDigestsFrom(ctx), expectations...)
	return context.WithValue(ctx, expectedDigestsContextKey{}, merged)
}

// expectedDigestsFrom returns a copy of the request's declared expectations.
func expectedDigestsFrom(ctx context.Context) []digest.Expectation {
	if ctx == nil {
		return nil
	}
	expectations, _ := ctx.Value(expectedDigestsContextKey{}).([]digest.Expectation)
	return append([]digest.Expectation(nil), expectations...)
}

// WithMetadataTTL overrides the validity a revalidating entry receives when
// this request refreshes it. The cascade relay uses it for the child's
// clamped index TTL.
func WithMetadataTTL(ctx context.Context, ttl time.Duration) context.Context {
	if ttl <= 0 {
		return ctx
	}
	return context.WithValue(ctx, metadataTTLContextKey{}, ttl)
}

func metadataTTLFrom(ctx context.Context) (time.Duration, bool) {
	if ctx == nil {
		return 0, false
	}
	ttl, ok := ctx.Value(metadataTTLContextKey{}).(time.Duration)
	return ttl, ok && ttl > 0
}

// WithRevalidate makes this request treat a cached copy, immutable or not, as
// stale: it is refreshed with a conditional request and served again only
// when the Upstream confirms it or is unreachable. A cascade parent uses it
// when its child sends Cache-Control: no-cache after a purge.
func WithRevalidate(ctx context.Context) context.Context {
	return context.WithValue(ctx, revalidateContextKey{}, true)
}

func revalidateRequested(ctx context.Context) bool {
	if ctx == nil {
		return false
	}
	requested, _ := ctx.Value(revalidateContextKey{}).(bool)
	return requested
}

type storedValidators struct {
	etag         string
	lastModified string
}

func withStoredValidators(ctx context.Context, etag, lastModified string) context.Context {
	if etag == "" && lastModified == "" {
		return ctx
	}
	return context.WithValue(ctx, storedValidatorsContextKey{}, storedValidators{etag: etag, lastModified: lastModified})
}

// StoredValidators returns the validators of the cached copy a FetchFunc is
// refreshing, so it can send If-None-Match and If-Modified-Since and report a
// 304 as ErrNotModified. ok is false on a first fill and whenever the cached
// copy must be replaced rather than revalidated.
func StoredValidators(ctx context.Context) (etag, lastModified string, ok bool) {
	if ctx == nil {
		return "", "", false
	}
	validators, found := ctx.Value(storedValidatorsContextKey{}).(storedValidators)
	if !found {
		return "", "", false
	}
	return validators.etag, validators.lastModified, true
}

// ConditionalHeaders returns If-None-Match and If-Modified-Since for the
// stored validators, or nil when there are none.
func ConditionalHeaders(ctx context.Context) map[string]string {
	etag, lastModified, ok := StoredValidators(ctx)
	if !ok {
		return nil
	}
	headers := make(map[string]string, 2)
	if etag != "" {
		headers["If-None-Match"] = etag
	}
	if lastModified != "" {
		headers["If-Modified-Since"] = lastModified
	}
	return headers
}

// WithResponseDigests annotates a fetched body with digests its response
// declared, such as the Hugging Face X-Linked-Etag. The Manager verifies the
// streamed bytes against them before it commits the object.
func WithResponseDigests(body io.ReadCloser, digests ...digest.Digest) io.ReadCloser {
	if body == nil {
		return nil
	}
	valid := make([]digest.Digest, 0, len(digests))
	for _, d := range digests {
		if d.Valid() {
			valid = append(valid, d)
		}
	}
	if len(valid) == 0 {
		return body
	}
	wrapped, ok := body.(*responseMetadataReadCloser)
	if !ok {
		wrapped = &responseMetadataReadCloser{ReadCloser: body, headers: make(map[string][]string)}
	}
	wrapped.digests = append(wrapped.digests, valid...)
	return wrapped
}

// responseExpectationsFrom returns the digests a fetched body's response
// declared, as one expectation.
func responseExpectationsFrom(body io.ReadCloser) []digest.Expectation {
	wrapped, ok := body.(*responseMetadataReadCloser)
	if !ok || len(wrapped.digests) == 0 {
		return nil
	}
	return []digest.Expectation{{Source: digest.SourceResponse, AnyOf: append([]digest.Digest(nil), wrapped.digests...)}}
}
