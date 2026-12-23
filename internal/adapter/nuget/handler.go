// Package nuget serves the NuGet V3 protocol. It points the service index's
// resources at Depsilo and passes the rest through; registrations give a
// package's publish time.
package nuget

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	pathpkg "path"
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
	"depsilo/internal/packagepolicy"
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
// provenance for package downloads.
func (h *Handler) SetProvenanceRequired(required bool) {
	h.provenanceRequired = required
}

func (h *Handler) Register(rg *gin.RouterGroup) {
	rg.GET("/*path", h.handleRequest)
}

func (h *Handler) handleRequest(c *gin.Context) {
	path := strings.TrimPrefix(c.Param("path"), "/")
	if path == "" || strings.HasPrefix(path, registrationKeyPrefix) {
		c.Status(http.StatusNotFound)
		return
	}

	// Quarantine gate. Only .nupkg downloads resolve to (id, version);
	// service-index and registration JSON pass through ungated.
	id, version, identified := packageOf(path)
	if identified {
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
	} else if namesUnidentifiedPackage(path) {
		refuseUnidentifiedPackage(c)
		return
	}

	switch {
	case path == "v3/index.json":
		h.handleServiceIndex(c)
	default:
		h.handlePassthrough(c, path, identified)
	}
}

// packageOf returns the package and version that a download path names. An ID
// or version that NuGet does not allow names none: policy has nothing to
// compare it with, while a lenient feed may read "1.0.0 " as 1.0.0.
func packageOf(path string) (id, version string, ok bool) {
	id, version = packagekey.ParseNugetPath(path)
	dialect, err := packagepolicy.DialectFor("nuget")
	if err != nil || dialect.ValidateVersion(version) != nil {
		return "", "", false
	}
	if _, err := dialect.NormalizePackageName(id); err != nil {
		return "", "", false
	}
	return id, version, true
}

// namesUnidentifiedPackage reports whether a path that packageOf cannot read
// still asks for a package: a package file under another name, also where a
// server ignores a trailing slash or a ";" parameter, or the V2 download route.
func namesUnidentifiedPackage(path string) bool {
	path = strings.ToLower(path)
	file := strings.TrimRight(path, "/")
	file, _, _ = strings.Cut(file[strings.LastIndexByte(file, '/')+1:], ";")
	return strings.HasSuffix(file, ".nupkg") || strings.HasSuffix(file, ".snupkg") ||
		strings.Contains("/"+path, "/api/v2/package/")
}

// carriesPackage reports whether a response is a package, from its first
// bytes or, because an archive may have other bytes before its first entry,
// from a binary type on a path that names no known document.
func carriesPackage(path, contentType string, head []byte) bool {
	if string(head) == zipSignature {
		return true
	}
	mediaType, _, _ := strings.Cut(contentType, ";")
	switch strings.ToLower(strings.TrimSpace(mediaType)) {
	case "application/zip", "application/x-zip-compressed", "application/octet-stream", "binary/octet-stream":
	default:
		return false
	}
	name := strings.ToLower(path[strings.LastIndexByte(path, '/')+1:])
	switch name {
	case "icon", "license", "readme":
		return false
	}
	switch pathpkg.Ext(name) {
	case ".json", ".nuspec", ".xml", ".txt", ".md":
		return false
	}
	return true
}

// refuseUnidentifiedPackage answers a request for a package whose path does
// not name it as the protocol does, so that no policy can decide on it:
// nuget.org's /packages/<id>.<version>.nupkg or the V2 api/v2/package/ route.
// A client that follows the service index never asks for one.
func refuseUnidentifiedPackage(c *gin.Context) {
	adapter.LogPolicyBlock(c.Request.Context(), "nuget", "", "", http.StatusForbidden, c.ClientIP())
	c.JSON(http.StatusForbidden, gin.H{
		"code": "PACKAGE_UNIDENTIFIED",
		"message": "this address does not name the package it delivers, so package policy cannot be applied; " +
			"download it from <package base address>/<id>/<version>/<id>.<version>.nupkg, as the service index announces",
	})
}

// handleServiceIndex fetches the NuGet V3 service index and rewrites @id fields.
func (h *Handler) handleServiceIndex(c *gin.Context) {
	start := time.Now()
	baseURL := adapter.BaseURL(c)
	cacheKey := CacheKey("v3/index.json")

	result, err := h.serviceIndex(c.Request.Context(), cacheKey)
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
	content := strings.ReplaceAll(string(body), baseURLPlaceholder, baseURL)

	c.Header("Content-Type", "application/json")
	c.String(http.StatusOK, content)

	adapter.LogAccess(c.Request.Context(), h.db, "nuget", c.Request.Method, cacheKey, result.Hit, result.Upstream, time.Since(start), http.StatusOK, c.ClientIP(), int64(len(content)))
}

// baseURLPlaceholder stands for the address of this service in the stored
// service index.
const baseURLPlaceholder = "__BASE_URL__"

// serviceIndex returns the rewritten service index through the cache.
func (h *Handler) serviceIndex(ctx context.Context, cacheKey string) (*cache.GetResult, error) {
	return h.cacheMgr.Get(ctx, cacheKey, "nuget", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		ups, err := h.selector.Select(ctx)
		if err != nil {
			return nil, "", 0, "", err
		}
		fetchResult, ups, err := adapter.FetchFromPool(ctx, h.selector, ups, false, func(member *upstream.Upstream) (*upstream.FetchResult, error) {
			zap.L().Info("fetching nuget service index from upstream", zap.String("upstream", member.Name))
			return member.FetchWithHeaders(ctx, "/v3/index.json", adapter.RevalidationHeadersFor(ctx, member.ProvenanceSourceID(), nil))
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
		rewritten, err := RewriteServiceIndex(body, baseURLPlaceholder, ups.URL)
		if err != nil {
			return nil, "", 0, "", err
		}

		// Only that member may confirm the copy later: under another URL its
		// resources have to be matched again.
		stored := cache.WithResponseValidators(io.NopCloser(bytes.NewReader(rewritten)), fetchResult.ETag, fetchResult.LastModified)
		return cache.WithSource(stored, ups.ProvenanceSourceID()), "application/json", int64(len(rewritten)), ups.Name, nil
	})
}

// zipSignature starts every .nupkg.
const zipSignature = "PK\x03\x04"

// handlePassthrough proxies all other NuGet requests (registration, package
// download, search). Unless identified says that the gate knows the package,
// a response that turns out to be one is refused.
func (h *Handler) handlePassthrough(c *gin.Context, path string, identified bool) {
	start := time.Now()
	rawQuery := c.Request.URL.RawQuery
	cacheKey := queryCacheKey(path, rawQuery)
	// Escape the path again, so that the Upstream reads the one the gate read.
	target := (&url.URL{Path: "/" + path, RawQuery: rawQuery}).RequestURI()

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
			return member.FetchWithHeaders(ctx, target, adapter.RevalidationHeaders(ctx, nil))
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

	body := io.Reader(result.Reader)
	if !identified {
		buffered := bufio.NewReaderSize(result.Reader, 32<<10)
		if head, _ := buffered.Peek(len(zipSignature)); carriesPackage(path, result.ContentType, head) {
			refuseUnidentifiedPackage(c)
			return
		}
		body = buffered
	}

	ct := result.ContentType
	if ct == "" {
		ct = "application/octet-stream"
	}
	c.Header("Content-Type", ct)
	if result.Size > 0 {
		c.Header("Content-Length", fmt.Sprintf("%d", result.Size))
	}
	c.Status(http.StatusOK)
	written, copyErr := io.Copy(c.Writer, body)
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
