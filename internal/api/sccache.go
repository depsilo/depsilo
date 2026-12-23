package api

import (
	"encoding/xml"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/compilecache"
)

const (
	methodPropfind          = "PROPFIND"
	methodMkcol             = "MKCOL"
	sccacheCheckPath        = ".sccache_check"
	sccacheProbeBody        = "Hello, World!"
	maxWebDAVRequestBody    = int64(16 << 10)
	webDAVCollectionModTime = "Thu, 01 Jan 1970 00:00:00 GMT"
)

// SCCacheHandler implements only the WebDAV operations used by sccache's
// OpenDAL backend. It deliberately is not a general-purpose WebDAV server:
// virtual directories and the startup probe stay in this Adapter, while only
// validated 64-byte artifact identities enter the shared cache Module.
type SCCacheHandler struct {
	compileCacheTransport
}

// NewSCCacheHandler constructs the narrow WebDAV Adapter used by sccache.
func NewSCCacheHandler(enabled bool, service *compilecache.Service, authorizer *compilecache.Authorizer) *SCCacheHandler {
	return &SCCacheHandler{compileCacheTransport{
		enabled: enabled, service: service, authorizer: authorizer,
		protocol: compilecache.ProtocolSCCache, logName: "sccache",
	}}
}

// Handle serves one sccache WebDAV data-plane request.
func (h *SCCacheHandler) Handle(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	operation := strings.ToLower(c.Request.Method)
	switch c.Request.Method {
	case http.MethodHead, http.MethodGet, http.MethodPut, methodPropfind, methodMkcol:
	default:
		operation = "other"
	}
	started := time.Now()
	defer func() {
		M.CompileCacheDuration.WithLabelValues(string(compilecache.ProtocolSCCache), operation).Observe(time.Since(started).Seconds())
	}()

	if (c.Request.Method == http.MethodPut || c.Request.Method == methodPropfind) && h.enabled && h.service != nil {
		finishDeadline := h.installUploadDeadline(c)
		defer finishDeadline()
	}
	if (c.Request.Method == http.MethodGet || c.Request.Method == http.MethodHead) && h.enabled && h.service != nil {
		finishDeadline := h.installDownloadDeadline(c)
		defer finishDeadline()
	}

	write := c.Request.Method == http.MethodPut || c.Request.Method == methodMkcol
	namespace, ok := h.admit(c, operation, write)
	if !ok {
		return
	}

	rawPath := strings.TrimPrefix(c.Param("path"), "/")
	if rawPath == sccacheCheckPath {
		h.handleCheck(c, operation)
		return
	}
	if c.Request.Method == methodPropfind || c.Request.Method == methodMkcol {
		h.handleCollection(c, rawPath, operation)
		return
	}
	id, err := compilecache.ParseSCCacheArtifact(namespace, rawPath)
	if err != nil {
		h.protocolError(c, operation, http.StatusBadRequest, "invalid sccache artifact path")
		return
	}
	if (c.Request.Method == http.MethodGet || c.Request.Method == http.MethodHead) && c.Request.ContentLength != 0 {
		h.protocolError(c, operation, http.StatusBadRequest, "request body is not allowed")
		return
	}
	switch c.Request.Method {
	case http.MethodHead:
		h.head(c, id)
	case http.MethodGet:
		h.get(c, id)
	case http.MethodPut:
		h.put(c, id)
	default:
		c.Header("Allow", "HEAD, GET, PUT, PROPFIND, MKCOL")
		h.protocolError(c, operation, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (h *SCCacheHandler) handleCheck(c *gin.Context, operation string) {
	switch c.Request.Method {
	case http.MethodHead:
		if c.Request.ContentLength != 0 {
			h.protocolError(c, operation, http.StatusBadRequest, "request body is not allowed")
			return
		}
		c.Header("Content-Type", "application/octet-stream")
		c.Header("Content-Length", strconv.Itoa(len(sccacheProbeBody)))
		h.record(operation, "hit")
		c.Status(http.StatusOK)
	case http.MethodGet:
		if c.Request.ContentLength != 0 {
			h.protocolError(c, operation, http.StatusBadRequest, "request body is not allowed")
			return
		}
		h.record(operation, "hit")
		M.CompileCacheBytes.WithLabelValues(string(compilecache.ProtocolSCCache), "served").Add(float64(len(sccacheProbeBody)))
		c.Data(http.StatusOK, "application/octet-stream", []byte(sccacheProbeBody))
	case http.MethodPut:
		if c.Request.ContentLength < 0 {
			h.protocolError(c, operation, http.StatusLengthRequired, "Content-Length is required")
			return
		}
		if c.Request.ContentLength > int64(len(sccacheProbeBody)) {
			h.protocolError(c, operation, http.StatusRequestEntityTooLarge, "invalid sccache check body")
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, int64(len(sccacheProbeBody))+1)
		body, err := io.ReadAll(c.Request.Body)
		if err != nil || string(body) != sccacheProbeBody || int64(len(body)) != c.Request.ContentLength {
			h.protocolError(c, operation, http.StatusBadRequest, "invalid sccache check body")
			return
		}
		if err := h.service.CheckWritable(c.Request.Context()); err != nil {
			h.serviceError(c, operation, err)
			return
		}
		h.record(operation, "accepted")
		c.Status(http.StatusNoContent)
	default:
		c.Header("Allow", "HEAD, GET, PUT")
		h.protocolError(c, operation, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (h *SCCacheHandler) handleCollection(c *gin.Context, rawPath, operation string) {
	canonical, ok := canonicalSCCacheDirectory(rawPath)
	if !ok {
		h.protocolError(c, operation, http.StatusBadRequest, "invalid sccache collection path")
		return
	}
	switch c.Request.Method {
	case methodPropfind:
		if c.GetHeader("Depth") != "0" {
			h.protocolError(c, operation, http.StatusBadRequest, "only WebDAV Depth: 0 is supported")
			return
		}
		if c.Request.ContentLength > maxWebDAVRequestBody {
			h.protocolError(c, operation, http.StatusRequestEntityTooLarge, "WebDAV request body is too large")
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxWebDAVRequestBody)
		if _, err := io.Copy(io.Discard, c.Request.Body); err != nil {
			h.protocolError(c, operation, http.StatusBadRequest, "invalid WebDAV request body")
			return
		}
		h.record(operation, "collection")
		c.Data(http.StatusMultiStatus, "application/xml; charset=utf-8", webDAVCollectionResponse(c.Request.URL.EscapedPath(), canonical))
	case methodMkcol:
		if c.Request.ContentLength != 0 {
			h.protocolError(c, operation, http.StatusBadRequest, "MKCOL request body is not supported")
			return
		}
		h.record(operation, "created")
		c.Status(http.StatusCreated)
	}
}

func canonicalSCCacheDirectory(raw string) (string, bool) {
	path := strings.Trim(raw, "/")
	if path == "" {
		return "", true
	}
	parts := strings.Split(path, "/")
	if len(parts) > 3 {
		return "", false
	}
	for _, part := range parts {
		if len(part) != 1 || !strings.ContainsRune("0123456789abcdef", rune(part[0])) {
			return "", false
		}
	}
	return strings.Join(parts, "/") + "/", true
}

func webDAVCollectionResponse(requestPath, canonical string) []byte {
	href := requestPath
	if href == "" {
		href = "/"
	}
	if canonical != "" && !strings.HasSuffix(href, "/") {
		href += "/"
	}
	var escaped strings.Builder
	_ = xml.EscapeText(&escaped, []byte(href))
	return []byte(`<?xml version="1.0" encoding="utf-8"?>` +
		`<D:multistatus xmlns:D="DAV:"><D:response><D:href>` + escaped.String() + `</D:href>` +
		`<D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype>` +
		`<D:getlastmodified>` + webDAVCollectionModTime + `</D:getlastmodified><D:getcontentlength>0</D:getcontentlength>` +
		`</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`)
}
