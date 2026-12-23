// Package conda serves conda channels. Files pass through unchanged; the
// release age of a package is approximated by its Last-Modified time.
package conda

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

type Handler struct {
	selector upstream.Selector
	proxy    *adapter.TransparentProxy
	cfg      config.CacheConfig
	// provenanceRequired enables Last-Modified-based provenance. The operator
	// must acknowledge the approximate source before the policy accepts a
	// positive conda threshold.
	provenanceRequired bool
	approximate        *adapter.ApproximateProvenance
}

func New(cacheMgr *cache.Manager, selector upstream.Selector, cfg config.CacheConfig, database *gorm.DB) *Handler {
	proxy := adapter.NewTransparentProxy("conda", cacheMgr, selector, database)
	// Channel mirrors carry identical package files, which conda verifies
	// against the sha256 recorded in repodata.
	proxy.RetryMissingArtifacts = true
	return &Handler{
		selector:    selector,
		proxy:       proxy,
		cfg:         cfg,
		approximate: adapter.NewApproximateProvenance(),
	}
}

func (h *Handler) Type() string { return "conda" }

// SetProvenanceRequired enables Last-Modified-based provenance for conda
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

	// Quarantine gate. Only fires on .conda / .tar.bz2 artifacts;
	// repodata.json and channeldata.json pass through.
	if packagekey.HasFileType(path, ".conda", ".tar.bz2") {
		pkg, version := packagekey.ParseCondaPath(path)
		if pkg == "" {
			adapter.RefuseUnidentified(c, "conda", "<channel>/<platform>/<name>-<version>-<build>.conda or .tar.bz2")
			return
		}
		if h.provenanceRequired {
			provenance, _ := h.approximate.Resolve(c.Request.Context(), h.selector, "conda", path)
			if blocked := adapter.QuarantineGateWithProvenance(c, "conda", pkg, version, provenance); blocked {
				return
			}
		} else if blocked := adapter.QuarantineGate(c, "conda", pkg, version); blocked {
			return
		}
	}

	h.proxy.Serve(c, adapter.TransparentPlan{Path: path, CacheKey: cacheKey})
}
