package api

import (
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/compilecache"
)

// CCacheHandler implements the HTTP remote-storage contract used by stock
// ccache. It is a data-plane endpoint, not a JSON API.
type CCacheHandler struct {
	compileCacheTransport
}

// NewCCacheHandler constructs the stock ccache HTTP remote-storage Adapter.
func NewCCacheHandler(enabled bool, service *compilecache.Service, authorizer *compilecache.Authorizer) *CCacheHandler {
	return &CCacheHandler{compileCacheTransport{
		enabled: enabled, service: service, authorizer: authorizer,
		protocol: compilecache.ProtocolCCache, logName: "compiler-cache",
	}}
}

// Handle serves one ccache data-plane request.
func (h *CCacheHandler) Handle(c *gin.Context) {
	// Disabled, unauthorized and cold-miss responses must not be retained by a
	// reverse proxy; otherwise enabling the service or populating a key can
	// remain hidden behind a cached 404/401.
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	operation := "other"
	switch c.Request.Method {
	case http.MethodHead, http.MethodGet, http.MethodPut, http.MethodDelete:
		operation = strings.ToLower(c.Request.Method)
	}
	started := time.Now()
	defer func() {
		M.CompileCacheDuration.WithLabelValues(string(compilecache.ProtocolCCache), operation).Observe(time.Since(started).Seconds())
	}()
	if c.Request.Method == http.MethodPut && h.enabled && h.service != nil {
		finishDeadline := h.installUploadDeadline(c)
		defer finishDeadline()
	}
	if (c.Request.Method == http.MethodGet || c.Request.Method == http.MethodHead) && h.enabled && h.service != nil {
		finishDeadline := h.installDownloadDeadline(c)
		defer finishDeadline()
	}

	write := c.Request.Method == http.MethodPut || c.Request.Method == http.MethodDelete
	namespace, ok := h.admit(c, operation, write)
	if !ok {
		return
	}
	id, err := compilecache.ParseCCacheArtifact(namespace, c.Param("key"))
	if err != nil {
		h.protocolError(c, operation, http.StatusBadRequest, "invalid ccache key")
		return
	}
	// GET, HEAD and DELETE have no request-body semantics in ccache's HTTP
	// backend. Reject a declared or chunked body before net/http attempts its
	// automatic post-handler drain; a slow client could otherwise pin a
	// connection after an otherwise successful response.
	if (c.Request.Method == http.MethodGet || c.Request.Method == http.MethodHead || c.Request.Method == http.MethodDelete) &&
		c.Request.ContentLength != 0 {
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
	case http.MethodDelete:
		h.delete(c, id)
	default:
		c.Header("Allow", "HEAD, GET, PUT, DELETE")
		h.protocolError(c, operation, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (h *CCacheHandler) delete(c *gin.Context, id compilecache.ArtifactID) {
	deleted, err := h.service.Delete(c.Request.Context(), id)
	if err != nil {
		h.serviceError(c, "delete", err)
		return
	}
	result := "missing"
	if deleted {
		result = "deleted"
	}
	h.record("delete", result)
	c.Status(http.StatusNoContent)
}
