package adapter

import (
	"github.com/gin-gonic/gin"

	"depsilo/internal/adapter/packagekey"
)

// BindIdentity attaches the artifact identity an adapter established to the
// request, so the cache, the access log and the project record all name the
// same package and version. A client cannot set it: it travels in the request
// context, never in a header or a route parameter.
func BindIdentity(c *gin.Context, ecosystem, packageName, version string) {
	c.Request = c.Request.WithContext(packagekey.WithIdentity(c.Request.Context(), packagekey.Identity{
		Ecosystem: ecosystem, Package: packageName, Version: version,
	}))
}

// BindCacheKey attaches the key under which the requested artifact is cached,
// for the quarantine gates: they are called after it.
func BindCacheKey(c *gin.Context, key string) {
	c.Request = c.Request.WithContext(packagekey.WithCacheKey(c.Request.Context(), key))
}
