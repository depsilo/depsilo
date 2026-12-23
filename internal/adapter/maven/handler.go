// Package maven serves Maven repositories. Files pass through unchanged; the
// release age of an artifact is approximated by its Last-Modified time.
package maven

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
	selector           upstream.Selector
	proxy              *adapter.TransparentProxy
	cfg                config.CacheConfig
	provenanceRequired bool
	approximate        *adapter.ApproximateProvenance
}

func New(cacheMgr *cache.Manager, selector upstream.Selector, cfg config.CacheConfig, database *gorm.DB) *Handler {
	proxy := adapter.NewTransparentProxy("maven", cacheMgr, selector, database)
	// Members of one group mirror one repository and an artifact's
	// coordinates are immutable, so an artifact one member lacks may come
	// from another; metadata never moves on (packagekey.Classify).
	proxy.RetryMissingArtifacts = true
	return &Handler{
		selector:    selector,
		proxy:       proxy,
		cfg:         cfg,
		approximate: adapter.NewApproximateProvenance(),
	}
}

func (h *Handler) Type() string { return "maven" }

// SetProvenanceRequired enables approximate Last-Modified provenance for
// Maven artifacts.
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

	// Quarantine gate. Maven packaging extensions are open-ended, so the
	// repository layout identifies artifacts; metadata paths pass through.
	coord, version, unidentified := packagekey.MavenCoordinate(path)
	if unidentified {
		adapter.RefuseUnidentified(c, "maven", "<group>/<artifact>/<version>/<file>")
		return
	}
	if coord != "" {
		if h.provenanceRequired {
			provenance, _ := h.approximate.Resolve(c.Request.Context(), h.selector, "maven", path)
			if blocked := adapter.QuarantineGateWithProvenance(c, "maven", coord, version, provenance); blocked {
				return
			}
		} else if blocked := adapter.QuarantineGate(c, "maven", coord, version); blocked {
			return
		}
	}

	h.proxy.Serve(c, adapter.TransparentPlan{
		Path:     path,
		CacheKey: cacheKey,
	})
}
