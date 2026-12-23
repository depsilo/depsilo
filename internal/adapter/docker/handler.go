// Package docker serves the OCI distribution protocol under /v2/ for the
// registries that config.toml names. It owns their clients, tokens and
// egress checks: registries are not Upstreams and have no pool.
package docker

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/adapter"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/egress"
	"depsilo/internal/requestid"
)

const manifestAccept = "application/vnd.docker.distribution.manifest.v2+json, " +
	"application/vnd.docker.distribution.manifest.list.v2+json, " +
	"application/vnd.oci.image.manifest.v1+json, " +
	"application/vnd.oci.image.index.v1+json, " +
	"*/*"

// quarantineProvenanceFirstObserved mirrors
// quarantine.ProvenanceKindFirstObserved without making the adapter package
// import the checker (the string is part of the adapter→checker contract).
const quarantineProvenanceFirstObserved = "first_observed"

// errMissingManifestDigest marks a registry that answered a manifest request
// without Docker-Content-Digest: identity cannot be proven, so the armed gate
// refuses instead of guessing.
var errMissingManifestDigest = &refusal{text: "docker registry did not return a manifest digest"}

// requestIDField names the request in a log line, so an operator can find
// the line from the request ID of a 502 body, an access log or the
// X-Request-ID header.
func requestIDField(c *gin.Context) zap.Field {
	return zap.String("request_id", requestid.FromContext(c.Request.Context()))
}

// writeBadGateway answers 502 with err explained for this request; see
// clientErrorMessage.
func writeBadGateway(c *gin.Context, code string, err error) {
	c.JSON(http.StatusBadGateway, gin.H{
		"code":    code,
		"message": clientErrorMessage(err, requestid.FromContext(c.Request.Context())),
	})
}

// answerFetchFailure answers a manifest, blob or tag list that Depsilo could
// not fetch, and logs why. A 404 of the registry passes on as a 404: clients
// ask for content that need not exist, such as the sha256-<digest> tag under
// which Docker 29 looks for an image's attestations, and give up the pull
// when the answer is a gateway error instead. Everything else is a 502.
func (h *Handler) answerFetchFailure(c *gin.Context, reg *Registry, cacheKey string, start time.Time, err error, event string, fields ...zap.Field) {
	fields = append([]zap.Field{requestIDField(c)}, append(fields, logError(err))...)
	status := http.StatusBadGateway
	if code, missing := missingContentCode(err); missing {
		status = http.StatusNotFound
		zap.L().Info(event, fields...)
		message := clientErrorMessage(err, requestid.FromContext(c.Request.Context()))
		c.JSON(status, gin.H{
			"code":    code,
			"message": message,
			// The distribution specification's form, which clients read.
			"errors": []gin.H{{"code": code, "message": message}},
		})
	} else {
		zap.L().Error(event, fields...)
		writeBadGateway(c, "UPSTREAM_UNAVAILABLE", err)
	}
	adapter.LogAccess(c.Request.Context(), h.db, "docker", c.Request.Method, cacheKey, false, reg.Name, time.Since(start), status, c.ClientIP(), 0)
}

type Handler struct {
	cacheMgr *cache.Manager
	cacheCfg config.CacheConfig
	db       *gorm.DB
	resolver *Resolver
	auth     *AuthManager
	// observationRequired enables the first-observation age gate: tag
	// references are resolved to a digest, the digest is observed, the gate
	// decides, and the manifest is then fetched by that exact digest so the
	// served bytes match the decision.
	observationRequired bool
	observations        *observationStore
}

// New builds the Docker Registry handler. egressPolicy supplies the default
// proxy for registries without their own and, for registries that no proxy
// carries, allow_fake_ip. dial opens every connection of the registry
// clients, to a proxy or to an address that a client resolved and checked
// itself; nil selects a net.Dialer. The composition root's tests pass their
// own to keep those connections on the test machine.
func New(
	cacheMgr *cache.Manager,
	cacheCfg config.CacheConfig,
	database *gorm.DB,
	dockerCfg config.DockerConfig,
	egressPolicy egress.Policy,
	dial func(ctx context.Context, network, address string) (net.Conn, error),
) *Handler {
	return &Handler{
		cacheMgr:     cacheMgr,
		cacheCfg:     cacheCfg,
		db:           database,
		resolver:     newResolver(dockerCfg, egressPolicy, systemNetwork{net.DefaultResolver}, dial),
		auth:         NewAuthManager(),
		observations: newObservationStore(database),
	}
}

// SetProvenanceRequired enables first-observation provenance for manifest
// requests. The composition root sets it when a positive docker threshold is
// active.
func (h *Handler) SetProvenanceRequired(required bool) {
	h.observationRequired = required
}

func (h *Handler) Register(rg *gin.RouterGroup) {
	rg.HEAD("/*path", h.handleRequest)
	rg.GET("/*path", h.handleRequest)
}

func (h *Handler) handleRequest(c *gin.Context) {
	path := strings.TrimPrefix(c.Param("path"), "/")

	// GET /v2/ — version check
	if path == "" || path == "/" {
		c.JSON(http.StatusOK, gin.H{})
		return
	}

	start := time.Now()

	reg, imageName, endpoint := h.resolver.Resolve(path)
	if reg == nil || imageName == "" || endpoint == "" {
		c.JSON(http.StatusNotFound, gin.H{"code": "NOT_FOUND", "message": "invalid path"})
		adapter.LogAccess(c.Request.Context(), h.db, "docker", c.Request.Method, "docker/unknown/"+path, false, "", time.Since(start), http.StatusNotFound, c.ClientIP(), 0)
		return
	}

	if strings.HasPrefix(endpoint, "manifests/") {
		h.handleManifest(c, reg, imageName, endpoint, start)
	} else if strings.HasPrefix(endpoint, "blobs/") {
		h.handleBlob(c, reg, imageName, endpoint, start)
	} else if strings.HasPrefix(endpoint, "tags/") {
		h.handleTagList(c, reg, imageName, c.Request.URL.RawQuery, start)
	} else {
		c.JSON(http.StatusNotFound, gin.H{"code": "NOT_FOUND", "message": "unsupported endpoint"})
		adapter.LogAccess(c.Request.Context(), h.db, "docker", c.Request.Method, "docker/unknown/"+path, false, "", time.Since(start), http.StatusNotFound, c.ClientIP(), 0)
	}
}

func (h *Handler) handleManifest(c *gin.Context, reg *Registry, imageName, endpoint string, start time.Time) {
	reference := strings.TrimPrefix(endpoint, "manifests/")
	resolved := reference
	cacheKey := ManifestCacheKey(reg.Name, imageName, reference)
	adapter.BindIdentity(c, "docker", imageName, reference)

	if h.observationRequired {
		digest, status, err := h.resolveManifestDigest(c.Request.Context(), reg, imageName, reference)
		switch {
		case errors.Is(err, errMissingManifestDigest):
			adapter.LogPolicyBlock(c.Request.Context(), "docker", imageName, reference, http.StatusUnavailableForLegalReasons, c.ClientIP())
			c.JSON(http.StatusUnavailableForLegalReasons, gin.H{
				"code":    "QUARANTINED",
				"message": "docker registry did not return a manifest digest; refusing to serve while the observation-age gate is enabled",
			})
			return
		case err != nil:
			if _, missing := missingContentCode(err); missing {
				h.answerFetchFailure(c, reg, cacheKey, start, err, "docker manifest digest resolution failed", zap.String("image", imageName), zap.String("ref", reference))
				return
			}
			if status != 0 {
				adapter.LogPolicyBlock(c.Request.Context(), "docker", imageName, reference, status, c.ClientIP())
				c.Status(status)
				return
			}
			zap.L().Error("docker manifest digest resolution failed", requestIDField(c), zap.String("image", imageName), zap.String("ref", reference), logError(err))
			adapter.LogAccess(c.Request.Context(), h.db, "docker", c.Request.Method, cacheKey, false, reg.Name, time.Since(start), http.StatusBadGateway, c.ClientIP(), 0)
			writeBadGateway(c, "UPSTREAM_UNAVAILABLE", err)
			return
		}
		firstSeen, err := h.observations.Observe(c.Request.Context(), reg.Name, digest)
		if err != nil {
			zap.L().Error("docker observation failed", requestIDField(c), zap.String("image", imageName), zap.String("digest", digest), zap.Error(err))
			c.JSON(http.StatusInternalServerError, gin.H{"code": "OBSERVATION_FAILED", "message": "docker observation store unavailable"})
			return
		}
		provenance := adapter.QuarantineProvenance{
			SourceID:  dockerObservationSourceID(reg.Name, digest),
			PublishAt: firstSeen,
			Kind:      quarantineProvenanceFirstObserved,
		}
		if blocked := adapter.QuarantineGateWithProvenance(c, "docker", imageName, digest, provenance); blocked {
			return
		}
		// Pin the fetch to the digest that was just gated: a tag move between
		// the decision and the fetch must not serve unchecked bytes.
		resolved = digest
	} else if !strings.HasPrefix(reference, "sha256:") {
		// Without an armed observation gate, digest pulls are content
		// addressed and cannot be freshly repointed, so only tags need the
		// blocklist gate.
		if blocked := adapter.QuarantineGate(c, "docker", imageName, reference); blocked {
			return
		}
	}

	scope := fmt.Sprintf("repository:%s:pull", imageName)

	if c.Request.Method == "HEAD" {
		h.handleHead(c, reg, imageName, "manifests/"+resolved, scope, cacheKey, start)
		return
	}

	result, err := h.cacheMgr.Get(c.Request.Context(), cacheKey, "docker", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		body, ct, sz, err := h.fetchFromUpstream(ctx, reg, imageName, "manifests/"+resolved, scope, stageManifest)
		return body, ct, sz, reg.Name, err
	})
	if err != nil {
		h.answerFetchFailure(c, reg, cacheKey, start, err, "docker manifest fetch failed", zap.String("image", imageName), zap.String("ref", reference))
		return
	}
	defer result.Reader.Close()

	h.streamResponse(c, result, cacheKey, start)
}

func (h *Handler) handleBlob(c *gin.Context, reg *Registry, imageName, endpoint string, start time.Time) {
	digest := strings.TrimPrefix(endpoint, "blobs/")
	cacheKey := BlobCacheKey(reg.Name, digest)
	scope := fmt.Sprintf("repository:%s:pull", imageName)

	result, err := h.cacheMgr.Get(c.Request.Context(), cacheKey, "docker", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		body, ct, sz, err := h.fetchFromUpstream(ctx, reg, imageName, "blobs/"+digest, scope, stageBlob)
		return body, ct, sz, reg.Name, err
	})
	if err != nil {
		h.answerFetchFailure(c, reg, cacheKey, start, err, "docker blob fetch failed", zap.String("digest", digest))
		return
	}
	defer result.Reader.Close()

	c.Header("Docker-Content-Digest", digest)
	h.streamResponse(c, result, cacheKey, start)
}

func (h *Handler) handleTagList(c *gin.Context, reg *Registry, imageName, rawQuery string, start time.Time) {
	cacheKey := tagListCacheKey(reg.Name, imageName, rawQuery)
	scope := fmt.Sprintf("repository:%s:pull", imageName)
	upstreamEndpoint := "tags/list"
	if rawQuery != "" {
		upstreamEndpoint += "?" + rawQuery
	}

	result, err := h.cacheMgr.Get(c.Request.Context(), cacheKey, "docker", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		body, ct, sz, err := h.fetchFromUpstream(ctx, reg, imageName, upstreamEndpoint, scope, stageTagList)
		return body, ct, sz, reg.Name, err
	})
	if err != nil {
		h.answerFetchFailure(c, reg, cacheKey, start, err, "docker tags list failed", zap.String("image", imageName))
		return
	}
	defer result.Reader.Close()

	h.streamResponse(c, result, cacheKey, start)
}

// resolveManifestDigest returns the immutable digest a manifest request refers
// to. Digest references already are the identity; tags are resolved with a
// HEAD against the same registry (and the same token scope) that will serve
// the manifest.
func (h *Handler) resolveManifestDigest(ctx context.Context, reg *Registry, imageName, reference string) (string, int, error) {
	if strings.HasPrefix(reference, "sha256:") {
		return reference, 0, nil
	}
	scope := fmt.Sprintf("repository:%s:pull", imageName)
	token, err := h.auth.GetToken(ctx, reg.Client, reg.URL, reg.Name, reg.Username, reg.Password, scope)
	if err != nil {
		return "", 0, err
	}
	upstreamURL := fmt.Sprintf("%s/v2/%s/manifests/%s", reg.URL, imageName, reference)
	request, err := http.NewRequestWithContext(ctx, http.MethodHead, upstreamURL, nil)
	if err != nil {
		return "", 0, err
	}
	request.Header.Set("User-Agent", "docker/27.0.0 depsilo")
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	request.Header.Set("Accept", manifestAccept)

	response, err := reg.Client.Do(request)
	if err != nil {
		return "", 0, transportFailure(stageTagResolution, request, response, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		failure := statusFailure(stageTagResolution, request, response)
		if response.StatusCode >= 400 && response.StatusCode < 500 {
			return "", response.StatusCode, failure
		}
		return "", 0, failure
	}
	_, _ = io.Copy(io.Discard, response.Body)
	digest := strings.TrimSpace(response.Header.Get("Docker-Content-Digest"))
	if digest == "" {
		return "", 0, errMissingManifestDigest
	}
	return digest, 0, nil
}

func (h *Handler) handleHead(c *gin.Context, reg *Registry, imageName, endpoint, scope, cacheKey string, start time.Time) {
	token, err := h.auth.GetToken(c.Request.Context(), reg.Client, reg.URL, reg.Name, reg.Username, reg.Password, scope)
	if err != nil {
		if h.headFromCache(c, reg, cacheKey, start, err) {
			return
		}
		// A HEAD answer has no body, so only the log carries the reason.
		zap.L().Error("docker manifest HEAD failed", requestIDField(c), zap.String("image", imageName), zap.String("endpoint", redactLogURL(endpoint)), logError(err))
		writeBadGateway(c, "AUTH_FAILED", err)
		adapter.LogAccess(c.Request.Context(), h.db, "docker", http.MethodHead, cacheKey, false, reg.Name, time.Since(start), http.StatusBadGateway, c.ClientIP(), 0)
		return
	}

	upstreamURL := fmt.Sprintf("%s/v2/%s/%s", reg.URL, imageName, endpoint)
	req, err := http.NewRequestWithContext(c.Request.Context(), "HEAD", upstreamURL, nil)
	if err != nil {
		// The parse error quotes the registry URL, userinfo included, so
		// only the log carries it.
		zap.L().Error("docker manifest HEAD request invalid", requestIDField(c), zap.String("image", imageName), zap.String("endpoint", redactLogURL(endpoint)), logError(err))
		c.JSON(http.StatusInternalServerError, gin.H{"code": "REQUEST_ERROR", "message": "invalid Docker request path"})
		adapter.LogAccess(c.Request.Context(), h.db, "docker", http.MethodHead, cacheKey, false, reg.Name, time.Since(start), http.StatusInternalServerError, c.ClientIP(), 0)
		return
	}
	req.Header.Set("User-Agent", "docker/27.0.0 depsilo")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("Accept", manifestAccept)

	resp, err := reg.Client.Do(req)
	if err != nil {
		failure := transportFailure(stageManifestHead, req, resp, err)
		if h.headFromCache(c, reg, cacheKey, start, failure) {
			return
		}
		zap.L().Error("docker manifest HEAD failed", requestIDField(c), zap.String("image", imageName), zap.String("endpoint", redactLogURL(endpoint)), logError(failure))
		writeBadGateway(c, "UPSTREAM_UNAVAILABLE", failure)
		adapter.LogAccess(c.Request.Context(), h.db, "docker", http.MethodHead, cacheKey, false, reg.Name, time.Since(start), http.StatusBadGateway, c.ClientIP(), 0)
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		failure := statusFailure(stageManifestHead, req, resp)
		if resp.StatusCode >= http.StatusInternalServerError {
			if h.headFromCache(c, reg, cacheKey, start, failure) {
				return
			}
			// The registry's own 5xx passes on without a body, so only the
			// log carries the reason.
			zap.L().Error("docker manifest HEAD failed", requestIDField(c), zap.String("image", imageName), zap.String("endpoint", redactLogURL(endpoint)), logError(failure))
		}
		c.Status(resp.StatusCode)
		adapter.LogAccess(c.Request.Context(), h.db, "docker", http.MethodHead, cacheKey, false, reg.Name, time.Since(start), resp.StatusCode, c.ClientIP(), 0)
		return
	}
	_, _ = io.Copy(io.Discard, resp.Body)

	if ct := resp.Header.Get("Content-Type"); ct != "" {
		c.Header("Content-Type", ct)
	}
	if digest := resp.Header.Get("Docker-Content-Digest"); digest != "" {
		c.Header("Docker-Content-Digest", digest)
	}
	if cl := resp.Header.Get("Content-Length"); cl != "" {
		c.Header("Content-Length", cl)
	}
	c.Status(http.StatusOK)

	adapter.LogAccess(c.Request.Context(), h.db, "docker", "HEAD", cacheKey, false, reg.Name, time.Since(start), http.StatusOK, c.ClientIP(), 0)
}

// maxCachedManifestBytes matches the registry limit on manifest size.
const maxCachedManifestBytes = 4 << 20

// headFromCache answers a manifest HEAD from the cached manifest when the
// registry cannot answer it, so clients that resolve a tag with HEAD keep
// pulling images cached before the outage. It never fetches: a manifest GET
// counts against registry pull limits where a HEAD does not. It reports false
// when nothing is cached.
func (h *Handler) headFromCache(c *gin.Context, reg *Registry, cacheKey string, start time.Time, cause error) bool {
	result, err := h.cacheMgr.Get(c.Request.Context(), cacheKey, "docker", func(context.Context) (io.ReadCloser, string, int64, string, error) {
		return nil, "", 0, reg.Name, cause
	})
	if err != nil {
		return false
	}
	defer result.Reader.Close()
	manifest, err := io.ReadAll(io.LimitReader(result.Reader, maxCachedManifestBytes+1))
	if err != nil || len(manifest) > maxCachedManifestBytes {
		return false
	}
	zap.L().Warn("docker registry unavailable; answering manifest HEAD from cache",
		requestIDField(c), zap.String("key", cacheKey), logError(cause))
	if result.ContentType != "" {
		c.Header("Content-Type", result.ContentType)
	}
	c.Header("Docker-Content-Digest", fmt.Sprintf("sha256:%x", sha256.Sum256(manifest)))
	c.Header("Content-Length", strconv.Itoa(len(manifest)))
	c.Status(http.StatusOK)
	adapter.LogAccess(c.Request.Context(), h.db, "docker", http.MethodHead, cacheKey, true, reg.Name, time.Since(start), http.StatusOK, c.ClientIP(), 0)
	return true
}

// fetchFromUpstream GETs a manifest, blob or tag list from the registry.
// stage only names the request in its failures; the endpoint decides how
// the request is made.
func (h *Handler) fetchFromUpstream(ctx context.Context, reg *Registry, imageName, endpoint, scope string, stage registryStage) (io.ReadCloser, string, int64, error) {
	token, err := h.auth.GetToken(ctx, reg.Client, reg.URL, reg.Name, reg.Username, reg.Password, scope)
	if err != nil {
		return nil, "", 0, err
	}

	upstreamURL := fmt.Sprintf("%s/v2/%s/%s", reg.URL, imageName, endpoint)
	req, err := http.NewRequestWithContext(ctx, "GET", upstreamURL, nil)
	if err != nil {
		return nil, "", 0, err
	}
	req.Header.Set("User-Agent", "docker/27.0.0 depsilo")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if strings.HasPrefix(endpoint, "manifests/") {
		req.Header.Set("Accept", manifestAccept)
	}

	zap.L().Info("fetching from docker upstream",
		zap.String("registry", reg.Name),
		zap.String("image", imageName),
		zap.String("endpoint", redactLogURL(endpoint)),
	)

	resp, err := reg.Client.Do(req)
	if err != nil {
		return nil, "", 0, transportFailure(stage, req, resp, err)
	}

	if resp.StatusCode != http.StatusOK {
		failure := statusFailure(stage, req, resp)
		_ = resp.Body.Close()
		return nil, "", 0, failure
	}

	return resp.Body, resp.Header.Get("Content-Type"), resp.ContentLength, nil
}

func (h *Handler) streamResponse(c *gin.Context, result *cache.GetResult, cacheKey string, start time.Time) {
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
		zap.L().Warn("copy to client failed", requestIDField(c), zap.String("key", cacheKey), logError(copyErr))
	}

	adapter.LogAccessDelivery(c.Request.Context(), h.db, "docker", c.Request.Method, cacheKey, result.Hit, result.Upstream, time.Since(start), http.StatusOK, c.ClientIP(), written, copyErr)
}
