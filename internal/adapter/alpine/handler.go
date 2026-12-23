// Package alpine serves Alpine apk repositories. Files pass through
// unchanged, because the index carries the repository's signature.
package alpine

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/upstream"
)

// Handler proxies Alpine Linux (apk) repositories. Alpine repos are a plain
// signed file tree (APKINDEX.tar.gz + *.apk), so this is a pure passthrough
// adapter — the response body is never modified, preserving the index signature.
type Handler struct {
	selector           upstream.Selector
	proxy              *adapter.TransparentProxy
	cfg                config.CacheConfig
	provenanceRequired bool
	approximate        *adapter.ApproximateProvenance
}

func New(cacheMgr *cache.Manager, selector upstream.Selector, cfg config.CacheConfig, database *gorm.DB) *Handler {
	proxy := adapter.NewTransparentProxy("alpine", cacheMgr, selector, database)
	// Repository mirrors carry identical packages, which apk verifies against
	// the checksums of the signed APKINDEX.
	proxy.RetryMissingArtifacts = true
	return &Handler{
		selector:    selector,
		proxy:       proxy,
		cfg:         cfg,
		approximate: adapter.NewApproximateProvenance(),
	}
}

func (h *Handler) Type() string { return "alpine" }

// SetProvenanceRequired enables approximate Last-Modified provenance for APK
// artifacts.
func (h *Handler) SetProvenanceRequired(required bool) {
	h.provenanceRequired = required
}

func (h *Handler) Register(rg *gin.RouterGroup) {
	rg.GET("/*path", h.handleRequest)
}

func (h *Handler) handleRequest(c *gin.Context) {
	path := adapter.RequestPath(c)
	if path == "" {
		c.Status(http.StatusNotFound)
		return
	}

	cacheKey := CacheKey(path)
	adapter.BindCacheKey(c, cacheKey)

	// Quarantine gate. Only fires on .apk artifact paths;
	// APKINDEX.tar.gz and DESCRIPTION text files pass through.
	if packagekey.HasFileType(path, ".apk") {
		pkg, version := packagekey.ParseAlpinePath(path)
		if pkg == "" {
			adapter.RefuseUnidentified(c, "alpine", "<branch>/<repository>/<architecture>/<name>-<version>.apk")
			return
		}
		if h.provenanceRequired {
			provenance, _ := h.approximate.Resolve(c.Request.Context(), h.selector, "alpine", path)
			if blocked := adapter.QuarantineGateWithProvenance(c, "alpine", pkg, version, provenance); blocked {
				return
			}
		} else if blocked := adapter.QuarantineGate(c, "alpine", pkg, version); blocked {
			return
		}
	}

	h.proxy.Serve(c, adapter.TransparentPlan{Path: path, CacheKey: cacheKey})
}
