// Package nuget serves the NuGet V3 protocol. It points the service index's
// resources at Depsilo and passes the rest through; registrations give a
// package's publish time.
package nuget

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/requestorigin"
	"depsilo/internal/upstream"
)

type Handler struct {
	cacheMgr *cache.Manager
	selector upstream.Selector
	cfg      config.CacheConfig
	db       *gorm.DB
	// provenanceRequired enables registration-backed publish-time evidence.
	// The composition root sets it only when a positive nuget threshold is
	// active, so the default path keeps its zero-overhead behavior.
	provenanceRequired      bool
	provenanceMu            sync.Mutex
	provenanceCache         map[string]nugetProvenanceEntry
	registrationBase        string
	registrationBaseExpires time.Time
}

func New(cacheMgr *cache.Manager, selector upstream.Selector, cfg config.CacheConfig, database *gorm.DB) *Handler {
	return &Handler{cacheMgr: cacheMgr, selector: selector, cfg: cfg, db: database}
}

func (h *Handler) Type() string { return "nuget" }

// SetProvenanceRequired enables registration-backed minimum-release-age
// provenance for flat-container downloads.
func (h *Handler) SetProvenanceRequired(required bool) {
	h.provenanceRequired = required
}

func (h *Handler) Register(rg *gin.RouterGroup) {
	rg.GET("/*path", h.handleRequest)
}

func (h *Handler) handleRequest(c *gin.Context) {
	path := strings.TrimPrefix(c.Param("path"), "/")
	if path == "" {
		c.Status(http.StatusNotFound)
		return
	}

	// Quarantine gate. Only the flat-container .nupkg downloads
	// resolve to (id, version); service-index and registration JSON
	// pass through ungated.
	if id, version := packagekey.ParseNugetPath(path); id != "" && version != "" {
		if h.provenanceRequired {
			provenance := adapter.QuarantineProvenance{SourceID: nugetArtifactSourceID(id, version)}
			if published, ok := h.publishedProvenance(c.Request.Context(), id, version); ok {
				provenance.PublishAt = published
			}
			if blocked := adapter.QuarantineGateWithProvenance(c, "nuget", id, version, provenance); blocked {
				return
			}
		} else if blocked := adapter.QuarantineGate(c, "nuget", id, version); blocked {
			return
		}
	}

	switch {
	case path == "v3/index.json":
		h.handleServiceIndex(c)
	default:
		h.handlePassthrough(c, path)
	}
}

// handleServiceIndex fetches the NuGet V3 service index and rewrites @id fields.
func (h *Handler) handleServiceIndex(c *gin.Context) {
	start := time.Now()
	baseURL := getBaseURL(c)
	cacheKey := CacheKey("v3/index.json")

	result, err := h.cacheMgr.Get(c.Request.Context(), cacheKey, "nuget", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		ups, err := h.selector.Select(ctx)
		if err != nil {
			return nil, "", 0, "", err
		}
		fetchResult, ups, err := adapter.FetchFromPool(ctx, h.selector, ups, false, func(member *upstream.Upstream) (*upstream.FetchResult, error) {
			zap.L().Info("fetching nuget service index from upstream", zap.String("upstream", member.Name))
			return member.FetchWithHeaders(ctx, "/v3/index.json", adapter.RevalidationHeaders(ctx, nil))
		})
		if err != nil {
			return nil, "", 0, "", err
		}
		if adapter.NotModified(fetchResult) {
			return nil, "", 0, ups.Name, cache.ErrNotModified
		}
		body, err := io.ReadAll(fetchResult.Body)
		fetchResult.Body.Close()
		if err != nil {
			return nil, "", 0, "", err
		}

		// Store with placeholder for runtime base URL replacement. Resources
		// are matched against the member that served this index.
		rewritten, err := RewriteServiceIndex(body, "__BASE_URL__", ups.URL)
		if err != nil {
			return nil, "", 0, "", err
		}

		return cache.WithResponseValidators(io.NopCloser(strings.NewReader(string(rewritten))), fetchResult.ETag, fetchResult.LastModified), "application/json", int64(len(rewritten)), ups.Name, nil
	})

	if err != nil {
		zap.L().Error("failed to fetch nuget service index", zap.Error(err))
		h.answerUpstreamFailure(c, cacheKey, start, err)
		return
	}
	defer result.Reader.Close()

	body, err := io.ReadAll(result.Reader)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"code": "INTERNAL_ERROR", "message": "read cache"})
		return
	}

	// Apply runtime base URL
	content := strings.ReplaceAll(string(body), "__BASE_URL__", baseURL)

	c.Header("Content-Type", "application/json")
	c.String(http.StatusOK, content)

	adapter.LogAccess(c.Request.Context(), h.db, "nuget", c.Request.Method, cacheKey, result.Hit, result.Upstream, time.Since(start), http.StatusOK, c.ClientIP(), int64(len(content)))
}

// handlePassthrough proxies all other NuGet requests (registration, package download, search).
func (h *Handler) handlePassthrough(c *gin.Context, path string) {
	start := time.Now()
	rawQuery := c.Request.URL.RawQuery
	cacheKey := queryCacheKey(path, rawQuery)
	upstreamPath := "/" + path
	if rawQuery != "" {
		upstreamPath += "?" + rawQuery
	}

	result, err := h.cacheMgr.Get(c.Request.Context(), cacheKey, "nuget", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		ups, err := h.selector.Select(ctx)
		if err != nil {
			return nil, "", 0, "", err
		}
		// No path moves on a 404: registration and flat-container indexes
		// must not mix mirror snapshots, and a .nupkg is not bound to a hash
		// in that metadata the way artifacts that may move on are (see
		// adapter.TransparentProxy.RetryMissingArtifacts).
		fetchResult, ups, err := adapter.FetchFromPool(ctx, h.selector, ups, false, func(member *upstream.Upstream) (*upstream.FetchResult, error) {
			zap.L().Info("fetching from nuget upstream", zap.String("path", path), zap.String("upstream", member.Name))
			return member.FetchWithHeaders(ctx, upstreamPath, adapter.RevalidationHeaders(ctx, nil))
		})
		if err != nil {
			return nil, "", 0, "", err
		}
		if adapter.NotModified(fetchResult) {
			return nil, "", 0, ups.Name, cache.ErrNotModified
		}
		return cache.WithResponseValidators(fetchResult.Body, fetchResult.ETag, fetchResult.LastModified), fetchResult.ContentType, fetchResult.Size, ups.Name, nil
	})

	if err != nil {
		zap.L().Error("failed to fetch nuget resource", zap.String("path", path), zap.Error(err))
		h.answerUpstreamFailure(c, cacheKey, start, err)
		return
	}
	defer result.Reader.Close()

	ct := result.ContentType
	if ct == "" {
		ct = "application/octet-stream"
	}
	c.Header("Content-Type", ct)
	if result.Size > 0 {
		c.Header("Content-Length", fmt.Sprintf("%d", result.Size))
	}
	c.Status(http.StatusOK)
	written, copyErr := io.Copy(c.Writer, result.Reader)
	if copyErr != nil {
		zap.L().Warn("copy to client failed", zap.String("key", cacheKey), zap.Error(copyErr))
	}

	adapter.LogAccessDelivery(c.Request.Context(), h.db, "nuget", c.Request.Method, cacheKey, result.Hit, result.Upstream, time.Since(start), http.StatusOK, c.ClientIP(), written, copyErr)
}

// answerUpstreamFailure answers and records a request the pool could not
// serve.
func (h *Handler) answerUpstreamFailure(c *gin.Context, cacheKey string, start time.Time, err error) {
	status, code := adapter.UpstreamFailureStatus(err)
	adapter.LogAccess(c.Request.Context(), h.db, "nuget", c.Request.Method, cacheKey, false, "", time.Since(start), status, c.ClientIP(), 0)
	c.JSON(status, gin.H{"code": code, "message": err.Error()})
}

func getBaseURL(c *gin.Context) string {
	return requestorigin.Scheme(c.Request) + "://" + c.Request.Host
}
