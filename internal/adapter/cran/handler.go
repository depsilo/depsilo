// Package cran serves CRAN mirrors. Files pass through unchanged; the
// release age of a package comes from its DESCRIPTION or is approximated by
// its Last-Modified time.
package cran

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
	cacheMgr *cache.Manager
	selector upstream.Selector
	proxy    *adapter.TransparentProxy
	cfg      config.CacheConfig
	// provenanceRequired enables DESCRIPTION/Last-Modified provenance. The
	// operator must acknowledge the approximate CRAN source before the policy
	// accepts a positive threshold.
	provenanceRequired bool
	provenanceMemo     *cranProvenanceMemo
}

func New(cacheMgr *cache.Manager, selector upstream.Selector, cfg config.CacheConfig, database *gorm.DB) *Handler {
	proxy := adapter.NewTransparentProxy("cran", cacheMgr, selector, database)
	// Members of one group mirror one repository and source and binary
	// packages are immutable, so one a member lacks may come from another;
	// PACKAGES never moves on (packagekey.Classify).
	proxy.RetryMissingArtifacts = true
	return &Handler{
		cacheMgr:       cacheMgr,
		selector:       selector,
		proxy:          proxy,
		cfg:            cfg,
		provenanceMemo: &cranProvenanceMemo{},
	}
}

func (h *Handler) Type() string { return "cran" }

// SetProvenanceRequired enables DESCRIPTION/Last-Modified provenance for CRAN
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

	// Quarantine gate. Package files name themselves; indexes and installers
	// pass through.
	if pkg, version := packagekey.ParseCranPath(path); pkg != "" && version != "" {
		if h.provenanceRequired {
			provenance := adapter.QuarantineProvenance{}
			if published, upstreamSource, exact, ok := h.publishedProvenance(c.Request.Context(), path, pkg, version); ok {
				provenance = adapter.QuarantineProvenance{
					SourceID:  cranArtifactSourceID(upstreamSource, path, exact),
					PublishAt: published,
				}
			}
			if blocked := adapter.QuarantineGateWithProvenance(c, "cran", pkg, version, provenance); blocked {
				return
			}
		} else if blocked := adapter.QuarantineGate(c, "cran", pkg, version); blocked {
			return
		}
	} else if packagekey.IsUnidentifiedCranPackage(path) {
		adapter.RefuseUnidentified(c, "cran", "a contrib directory, as <package>_<version> with the extension of a package")
		return
	}

	h.proxy.Serve(c, adapter.TransparentPlan{Path: path, CacheKey: cacheKey})
}
