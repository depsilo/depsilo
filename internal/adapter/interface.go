// Package adapter owns what the package-protocol adapters share: the Adapter
// interface, the per-request release-age, malware and package-rule gates,
// access and audit logging, revalidation, and TransparentProxy, the whole
// request path of a protocol whose files pass through unchanged. One
// subpackage per ecosystem owns its URLs, cache keys and rewrites. An
// adapter must not select or probe Upstreams itself: internal/upstream does.
package adapter

import "github.com/gin-gonic/gin"

// Adapter defines the interface for a package source adapter.
type Adapter interface {
	// Register mounts the adapter's routes onto the given router group.
	Register(rg *gin.RouterGroup)
	// Type returns the adapter type identifier (e.g. "pypi", "apt").
	Type() string
}
