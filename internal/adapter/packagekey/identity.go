package packagekey

import "context"

// Identity is the one artifact a request is for. Version is empty when only
// the package is known.
type Identity struct {
	Ecosystem string
	Package   string
	Version   string
}

type identityContextKey struct{}

// WithIdentity returns a context carrying the identity an adapter established
// for the artifact of a request, from the route or the package index rather
// than from the shape of a file name. An incomplete identity is not carried.
func WithIdentity(ctx context.Context, identity Identity) context.Context {
	if identity.Ecosystem == "" || identity.Package == "" || identity.Version == "" {
		return ctx
	}
	return context.WithValue(ctx, identityContextKey{}, identity)
}

// IdentityFrom returns the identity an adapter established for the request.
func IdentityFrom(ctx context.Context) (Identity, bool) {
	if ctx == nil {
		return Identity{}, false
	}
	identity, ok := ctx.Value(identityContextKey{}).(Identity)
	return identity, ok
}

// IdentityOf returns the identity of the object under key: the one the
// request's adapter established, or else what the key itself establishes.
// Metadata read while serving an artifact always speaks for itself.
func IdentityOf(ctx context.Context, adapterType, key string) Identity {
	if identity, ok := IdentityFrom(ctx); ok && identity.Ecosystem == adapterType && !Classify(adapterType, key).Metadata {
		return identity
	}
	return Identity{Ecosystem: adapterType, Package: ExtractName(adapterType, key), Version: ExtractVersion(adapterType, key)}
}

type cacheKeyContextKey struct{}

// WithCacheKey returns a context carrying the key under which the requested
// artifact is cached. An active snapshot finds a pinned file by it when the
// file's name does not establish the package and version.
func WithCacheKey(ctx context.Context, key string) context.Context {
	return context.WithValue(ctx, cacheKeyContextKey{}, key)
}

// CacheKeyFrom returns the cache key of the requested artifact, or "".
func CacheKeyFrom(ctx context.Context) string {
	key, _ := ctx.Value(cacheKeyContextKey{}).(string)
	return key
}
