// Package npm serves the npm registry protocol. It rewrites the tarball
// addresses of a packument into signed ones, which bind a tarball to the
// Upstream, publish time and digest that the packument gave, and refuses
// tarball addresses it did not issue.
package npm

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/adapter"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/digest"
	"depsilo/internal/requestorigin"
	"depsilo/internal/upstream"
)

type Handler struct {
	cacheMgr *cache.Manager
	selector upstream.Selector
	cfg      config.CacheConfig
	db       *gorm.DB
	signer   *tarballSigner
}

var errInvalidPackumentProvenance = errors.New("invalid npm packument provenance")

func New(
	cacheMgr *cache.Manager,
	selector upstream.Selector,
	cfg config.CacheConfig,
	database *gorm.DB,
	tarballSigningKey []byte,
) *Handler {
	signer, err := newTarballSigner(tarballSigningKey)
	if err != nil {
		// The composition root must inject a domain-separated deployment key.
		// Continuing without one would turn an internal route into a bypass.
		panic(fmt.Sprintf("initialize npm tarball provenance: %v", err))
	}
	return newHandlerWithSigner(cacheMgr, selector, cfg, database, signer)
}

func newHandlerWithSigner(
	cacheMgr *cache.Manager,
	selector upstream.Selector,
	cfg config.CacheConfig,
	database *gorm.DB,
	signer *tarballSigner,
) *Handler {
	if signer == nil {
		panic("initialize npm tarball provenance: nil signer")
	}
	return &Handler{cacheMgr: cacheMgr, selector: selector, cfg: cfg, db: database, signer: signer}
}

func (h *Handler) Type() string { return "npm" }

func (h *Handler) Register(rg *gin.RouterGroup) {
	// Authenticated tarball routes must precede the legacy direct routes. Only
	// these routes carry a packument-derived version into policy checks.
	rg.GET("/:package/-/"+SignedTarballRouteSegment+"/:token/:filename", h.handleSignedTarball)
	rg.GET("/@:scope/:package/-/"+SignedTarballRouteSegment+"/:token/:filename", h.handleScopedSignedTarball)
	// Legacy tarball routes (must be registered before metadata to avoid
	// conflicts with /:package) are explicit rejection endpoints. Keeping them
	// registered prevents a client from bypassing the signed provenance route.
	rg.GET("/:package/-/:filename", h.handleTarball)
	rg.GET("/@:scope/:package/-/:filename", h.handleScopedTarball)
	// Metadata routes
	rg.GET("/:package", h.handleMetadata)
	rg.GET("/@:scope/:package", h.handleScopedMetadata)
}

func (h *Handler) handleMetadata(c *gin.Context) {
	pkg := c.Param("package")
	if pkg == "-" {
		c.Status(http.StatusNotFound)
		return
	}
	h.proxyMetadata(c, pkg, MetadataCacheKey(pkg), "/"+pkg)
}

func (h *Handler) handleScopedMetadata(c *gin.Context) {
	scope := c.Param("scope")
	pkg := c.Param("package")
	fullName := "@" + scope + "/" + pkg
	h.proxyMetadata(c, fullName, ScopedMetadataCacheKey(scope, pkg), "/"+fullName)
}

func (h *Handler) proxyMetadata(c *gin.Context, fullName, cacheKey, upstreamPath string) {
	start := time.Now()
	baseURL := getBaseURL(c)
	routePrefix, audience := npmRouteContext(c)
	acceptHeader := c.GetHeader("Accept")
	cacheKey = metadataCacheKeyForAccept(cacheKey, acceptHeader)

	// A cached packument binds its tarballs to the provenance source that
	// served it, and the signed tarball route resolves exactly that source.
	// A copy whose source the pool no longer has, because its Upstream was
	// renamed, pointed elsewhere, given another proxy, or imported again with
	// a new row (as first-run setup does), is prepared again before it is
	// served, even while it is fresh.
	ctx := cache.WithSourceCheck(c.Request.Context(), h.sourceResolves)
	result, err := h.cacheMgr.Get(ctx, cacheKey, "npm", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		ups, err := h.selector.Select(ctx)
		if err != nil {
			return nil, "", 0, "", err
		}

		// A packument never moves on a 404: one member's answer that the
		// package does not exist is the pool's answer. The stored validators
		// go only to the source the cached copy was prepared for: a 304 from
		// any other source would keep tarball references to a source that
		// may no longer resolve, so that source's answer replaces the copy.
		fetchResult, ups, err := adapter.FetchFromPool(ctx, h.selector, ups, false, func(member *upstream.Upstream) (*upstream.FetchResult, error) {
			zap.L().Info("fetching npm metadata from upstream",
				zap.String("package", fullName),
				zap.String("upstream", member.Name),
			)
			return member.FetchWithHeaders(ctx, upstreamPath, adapter.RevalidationHeadersFor(ctx, member.ProvenanceSourceID(), map[string]string{
				"Accept": acceptHeader,
			}))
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

		// Validate and retain the exact metadata source + dist target before the
		// cache commits. Runtime responses sign these stable placeholders.
		sourceID := ups.ProvenanceSourceID()
		rewritten, err := PreparePackument(
			body,
			fullName,
			fetchResult.URL,
			sourceID,
		)
		if err != nil {
			return nil, "", 0, ups.Name, fmt.Errorf("%w: %v", errInvalidPackumentProvenance, err)
		}

		ct := fetchResult.ContentType
		if ct == "" {
			ct = "application/json"
		}

		// The upstream validators describe the packument the prepared copy
		// was derived from, and the copy is bound to the source that sent
		// it: the next revalidation is conditional only towards that source.
		prepared := cache.WithResponseValidators(io.NopCloser(strings.NewReader(string(rewritten))), fetchResult.ETag, fetchResult.LastModified)
		return cache.WithSource(prepared, sourceID), ct, int64(len(rewritten)), ups.Name, nil
	})

	if err != nil {
		zap.L().Error("failed to get npm metadata", zap.String("package", fullName), zap.Error(err))
		status, code := adapter.UpstreamFailureStatus(err)
		message := err.Error()
		if errors.Is(err, errInvalidPackumentProvenance) {
			status, code = http.StatusBadGateway, "UPSTREAM_INVALID_METADATA"
			message = "npm metadata could not be verified"
		}
		adapter.LogAccess(c.Request.Context(), h.db, "npm", c.Request.Method, cacheKey, false, "", time.Since(start), status, c.ClientIP(), 0)
		c.JSON(status, errorBody(code, message))
		return
	}
	defer result.Reader.Close()

	body, err := io.ReadAll(result.Reader)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"code": "INTERNAL_ERROR", "message": "read cache"})
		return
	}

	// Sign from the cached packument's versions map on every response. The
	// cache remains process-independent and never stores the private-key token.
	content, err := signRuntimeTarballURLs(
		body,
		baseURL,
		routePrefix,
		audience,
		fullName,
		h.signer,
	)
	if err != nil {
		zap.L().Error("failed to establish npm tarball provenance",
			zap.String("package", fullName),
			zap.Error(err),
		)
		adapter.LogAccess(c.Request.Context(), h.db, "npm", c.Request.Method, cacheKey, result.Hit, result.Upstream, time.Since(start), http.StatusBadGateway, c.ClientIP(), 0)
		c.JSON(http.StatusBadGateway, errorBody("UPSTREAM_INVALID_METADATA", "npm metadata could not be verified"))
		return
	}

	ct := result.ContentType
	if ct == "" {
		ct = "application/json"
	}
	c.Header("Content-Type", ct)
	c.Header("Vary", "Accept")
	c.String(http.StatusOK, string(content))

	adapter.LogAccess(c.Request.Context(), h.db, "npm", c.Request.Method, cacheKey, result.Hit, result.Upstream, time.Since(start), http.StatusOK, c.ClientIP(), int64(len(content)))
}

// sourceResolves reports whether a provenance source still names a member of
// the pool, which the signed tarball route requires before it serves a
// tarball bound to it.
func (h *Handler) sourceResolves(sourceID string) bool {
	resolver, ok := h.selector.(upstream.ProvenanceSourceResolver)
	if !ok {
		// Without a resolver no signed tarball resolves; refreshing the
		// packument would not change that.
		return true
	}
	_, err := resolver.ResolveProvenanceSource(sourceID)
	return err == nil
}

// unsignedTarballMessage tells the person behind a failed install why a
// conventional registry tarball path is refused and how to get a served URL.
const unsignedTarballMessage = "The lockfile or client asked for a tarball URL that was not issued by this Depsilo. " +
	"npm tarballs are served only through the URLs in package metadata returned by Depsilo. " +
	"Reinstall so the client reads package metadata through Depsilo; for package-lock.json, rewrite it with " +
	"\"npm install --package-lock-only --omit-lockfile-registry-resolved\"."

// errorBody is the standard error body plus the registry's "error" field. The
// npm client builds its failure text from that field alone, so an explanation
// carried only in "message" never reaches the terminal of the person
// installing.
func errorBody(code, message string) gin.H {
	return gin.H{"code": code, "message": message, "error": message}
}

func (h *Handler) handleTarball(c *gin.Context) {
	// A direct archive URL has no authenticated packument version. Serving it
	// would let an End User bypass hard malware decisions by skipping metadata.
	h.rejectUnsignedTarball(c, c.Param("package"))
}

func (h *Handler) handleScopedTarball(c *gin.Context) {
	h.rejectUnsignedTarball(c, "@"+c.Param("scope")+"/"+c.Param("package"))
}

func (h *Handler) rejectUnsignedTarball(c *gin.Context, fullName string) {
	start := time.Now()
	c.JSON(http.StatusNotFound, errorBody("NPM_UNSIGNED_TARBALL", unsignedTarballMessage))
	h.logRejectedTarball(c, fullName, c.Param("filename"), start)
}

// logRejectedSignedTarball records a refused signed URL. The key keeps the
// signed route segment, which tells these rows apart from unsigned paths (the
// remedies differ), and leaves out the token: it is a capability.
func (h *Handler) logRejectedSignedTarball(c *gin.Context, fullName string, start time.Time) {
	h.logRejectedTarball(c, fullName, SignedTarballRouteSegment+"/"+c.Param("filename"), start)
}

// logRejectedTarball records a refused tarball request so Admin logs show the
// 404 a client received. The key names the requested path only, and no version
// is decided for it, so the audit entry names none.
func (h *Handler) logRejectedTarball(c *gin.Context, fullName, file string, start time.Time) {
	adapter.LogRefusedAccess(c.Request.Context(), h.db, "npm", c.Request.Method, TarballCacheKey(fullName, file), time.Since(start), http.StatusNotFound, c.ClientIP())
}

func (h *Handler) handleSignedTarball(c *gin.Context) {
	fullName := c.Param("package")
	h.proxyAuthenticatedTarball(c, fullName)
}

func (h *Handler) handleScopedSignedTarball(c *gin.Context) {
	scope := c.Param("scope")
	packageName := c.Param("package")
	fullName := "@" + scope + "/" + packageName
	h.proxyAuthenticatedTarball(c, fullName)
}

func (h *Handler) proxyAuthenticatedTarball(c *gin.Context, fullName string) {
	start := time.Now()
	filename := c.Param("filename")
	_, audience := npmRouteContext(c)
	claims, valid := h.signer.verify(c.Param("token"), audience, fullName, filename)
	if !valid {
		// Do not reveal whether the key, claims, package, or filename differed.
		c.Status(http.StatusNotFound)
		h.logRejectedSignedTarball(c, fullName, start)
		return
	}
	resolver, ok := h.selector.(upstream.ProvenanceSourceResolver)
	if !ok {
		c.Status(http.StatusNotFound)
		h.logRejectedSignedTarball(c, fullName, start)
		return
	}
	source, err := resolver.ResolveProvenanceSource(claims.Source)
	if err != nil {
		// A token may not fail over to another mirror when its original source
		// disappears or changes configuration.
		c.Status(http.StatusNotFound)
		h.logRejectedSignedTarball(c, fullName, start)
		return
	}
	adapter.BindAuthenticatedArtifactCoordinate(c, "npm", claims.Package, claims.Version)
	if blocked := adapter.PackageRuleGate(c, "npm", claims.Package, claims.Version); blocked {
		return
	}
	h.proxyTarball(c, claims, source, authenticatedTarballCacheKey(claims))
}

func (h *Handler) proxyTarball(
	c *gin.Context,
	claims tarballClaims,
	source *upstream.Upstream,
	cacheKey string,
) {
	provenance := adapter.QuarantineProvenance{SourceID: claims.Source}
	if claims.PublishAt > 0 {
		provenance.PublishAt = time.Unix(claims.PublishAt, 0).UTC()
	}
	if blocked := adapter.QuarantineGateWithProvenance(c, "npm", claims.Package, claims.Version, provenance); blocked {
		return
	}
	start := time.Now()

	result, err := h.cacheMgr.Get(tarballExpectation(c.Request.Context(), claims), cacheKey, "npm", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		zap.L().Info("fetching npm tarball from upstream",
			zap.String("package", claims.Package),
			zap.String("version", claims.Version),
			zap.String("filename", claims.Filename),
			zap.String("upstream", source.Name),
		)

		fetchResult, err := source.FetchProvenanceURL(ctx, claims.Source, claims.Target)
		if err != nil {
			return nil, "", 0, "", err
		}

		return fetchResult.Body, fetchResult.ContentType, fetchResult.Size, source.Name, nil
	})

	if err != nil {
		zap.L().Error("failed to get npm tarball", zap.String("package", claims.Package), zap.Error(err))
		status, code := adapter.UpstreamFailureStatus(err)
		adapter.LogAccess(c.Request.Context(), h.db, "npm", c.Request.Method, cacheKey, false, "", time.Since(start), status, c.ClientIP(), 0)
		c.JSON(status, errorBody(code, err.Error()))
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

	adapter.LogAccessDelivery(c.Request.Context(), h.db, "npm", c.Request.Method, cacheKey, result.Hit, result.Upstream, time.Since(start), http.StatusOK, c.ClientIP(), written, copyErr)
}

func getBaseURL(c *gin.Context) string {
	return requestorigin.Scheme(c.Request) + "://" + c.Request.Host
}

func npmRouteContext(c *gin.Context) (routePrefix, audience string) {
	if slug := c.Param("slug"); slug != "" {
		return "/p/" + url.PathEscape(slug) + "/npm", "project:" + slug
	}
	return "/npm", "global"
}

// tarballExpectation declares the digest the packument published for a
// tarball: its SRI integrity, or its hex shasum when the integrity yields
// nothing usable. The cache verifies the download against it before it
// commits the tarball; npm verifies it again on install.
func tarballExpectation(ctx context.Context, claims tarballClaims) context.Context {
	if integrity := digest.ParseSRI(claims.Integrity); len(integrity) > 0 {
		return cache.WithExpectation(ctx, integrity...)
	}
	return cache.WithExpectation(ctx, digest.ParseSHA1Hex(claims.Shasum)...)
}
