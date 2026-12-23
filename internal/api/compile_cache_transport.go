package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"depsilo/internal/compilecache"
)

// compileCacheTransport is the part of the compiler-cache data plane that
// ccache and sccache share: admission, artifact reads and writes, connection
// deadlines, and the mapping of errors to responses. Each protocol handler
// embeds it and keeps its own methods, key layout, and choice of deadlines.
type compileCacheTransport struct {
	enabled    bool
	service    *compilecache.Service
	authorizer *compilecache.Authorizer
	protocol   compilecache.Protocol
	// logName names the protocol in log messages.
	logName string
}

// admit returns the namespace of a request that may continue, or answers it.
func (h *compileCacheTransport) admit(c *gin.Context, operation string, write bool) (namespace string, ok bool) {
	// Keep the routes registered while disabled so the SPA fallback can never
	// return index.html with a misleading HTTP 200 to a compiler-cache client.
	if !h.enabled || h.service == nil || h.authorizer == nil {
		h.record(operation, "disabled")
		preventRequestBodyDrain(c)
		c.Status(http.StatusNotFound)
		return "", false
	}
	namespace, err := compilecache.NormalizeNamespace(c.Param("namespace"))
	if err != nil {
		h.protocolError(c, operation, http.StatusBadRequest, "invalid namespace")
		return "", false
	}
	if _, err := h.authorizer.Authenticate(c.Request.Context(), c.GetHeader("Authorization"), namespace, write); err != nil {
		switch {
		case errors.Is(c.Request.Context().Err(), context.DeadlineExceeded):
			h.protocolError(c, operation, http.StatusRequestTimeout, "compiler-cache request timed out")
		case errors.Is(err, compilecache.ErrAuthUnavailable):
			h.protocolError(c, operation, http.StatusServiceUnavailable, "credential service is unavailable")
		case errors.Is(err, compilecache.ErrForbidden):
			h.protocolError(c, operation, http.StatusForbidden, "credential does not grant this access")
		default:
			c.Header("WWW-Authenticate", `Bearer realm="depsilo-compile-cache"`)
			h.protocolError(c, operation, http.StatusUnauthorized, "invalid or expired credential")
		}
		return "", false
	}
	return namespace, true
}

func (h *compileCacheTransport) head(c *gin.Context, id compilecache.ArtifactID) {
	size, err := h.service.Stat(c.Request.Context(), id)
	if err != nil {
		h.serviceError(c, "head", err)
		return
	}
	c.Header("Content-Type", "application/octet-stream")
	c.Header("Content-Length", strconv.FormatInt(size, 10))
	h.record("head", "hit")
	c.Status(http.StatusOK)
}

func (h *compileCacheTransport) get(c *gin.Context, id compilecache.ArtifactID) {
	entry, err := h.service.Open(c.Request.Context(), id)
	if err != nil {
		h.serviceError(c, "get", err)
		return
	}
	closed := make(chan struct{})
	stopClose := context.AfterFunc(c.Request.Context(), func() {
		_ = entry.Body.Close()
		close(closed)
	})
	defer func() {
		if !stopClose() {
			<-closed
		}
		if err := entry.Body.Close(); err != nil {
			zap.L().Debug("close "+h.logName+" response", zap.Error(err))
		}
	}()
	h.record("get", "hit")
	M.CompileCacheBytes.WithLabelValues(string(h.protocol), "served").Add(float64(entry.Size))
	c.DataFromReader(http.StatusOK, entry.Size, "application/octet-stream", entry.Body, nil)
}

func (h *compileCacheTransport) put(c *gin.Context, id compilecache.ArtifactID) {
	size := c.Request.ContentLength
	if size < 0 {
		h.protocolError(c, "put", http.StatusLengthRequired, "Content-Length is required")
		return
	}
	if size > h.service.MaxEntryBytes() {
		h.protocolError(c, "put", http.StatusRequestEntityTooLarge, "entry exceeds max_entry_size_mb")
		return
	}
	// Service reads at most declared-size+1 so it can distinguish an overlong
	// body from a valid entry. Permit that single sentinel byte here as well.
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, h.service.MaxEntryBytes()+1)
	result, err := h.service.Put(c.Request.Context(), id, c.Request.Body, size)
	if err != nil {
		h.serviceError(c, "put", err)
		return
	}
	M.CompileCacheBytes.WithLabelValues(string(h.protocol), "stored").Add(float64(result.Size))
	if result.Created {
		h.record("put", "created")
		c.Status(http.StatusCreated)
		return
	}
	h.record("put", "overwritten")
	c.Status(http.StatusNoContent)
}

// installUploadDeadline covers authentication, queueing and body transfer.
// On HTTP/1, Request.Body.Close cannot reliably interrupt a blocked Read, so
// the response controller moves the underlying connection's read deadline to
// now when the context expires. Body.Close remains a fallback for test and
// custom writers that do not expose connection deadlines.
func (h *compileCacheTransport) installUploadDeadline(c *gin.Context) func() {
	uploadCtx, cancel := context.WithTimeout(c.Request.Context(), h.service.UploadTimeout())
	c.Request = c.Request.WithContext(uploadCtx)
	controller := http.NewResponseController(c.Writer)
	body := c.Request.Body
	finished := make(chan struct{})
	stop := context.AfterFunc(uploadCtx, func() {
		_ = controller.SetReadDeadline(time.Now())
		_ = body.Close()
		close(finished)
	})
	return func() {
		if !stop() {
			<-finished
		}
		cancel()
	}
}

func (h *compileCacheTransport) installDownloadDeadline(c *gin.Context) func() {
	downloadCtx, cancel := context.WithTimeout(c.Request.Context(), h.service.DownloadTimeout())
	c.Request = c.Request.WithContext(downloadCtx)
	controller := http.NewResponseController(c.Writer)
	finished := make(chan struct{})
	stop := context.AfterFunc(downloadCtx, func() {
		_ = controller.SetWriteDeadline(time.Now())
		close(finished)
	})
	return func() {
		if !stop() {
			<-finished
		}
		cancel()
	}
}

func (h *compileCacheTransport) serviceError(c *gin.Context, operation string, err error) {
	switch {
	case errors.Is(err, compilecache.ErrNotFound):
		h.protocolError(c, operation, http.StatusNotFound, "cache miss")
	case errors.Is(err, compilecache.ErrInvalidKey), errors.Is(err, compilecache.ErrInvalidNamespace),
		errors.Is(err, compilecache.ErrInvalidProtocol), errors.Is(err, compilecache.ErrInvalidSize),
		errors.Is(err, compilecache.ErrSizeMismatch):
		h.protocolError(c, operation, http.StatusBadRequest, "invalid cache entry")
	case errors.Is(err, compilecache.ErrTooLarge):
		h.protocolError(c, operation, http.StatusRequestEntityTooLarge, "entry is too large")
	case errors.Is(err, compilecache.ErrInsufficientStorage):
		h.protocolError(c, operation, http.StatusInsufficientStorage, "compiler cache is full")
	case errors.Is(err, compilecache.ErrUploadBusy):
		c.Header("Retry-After", "1")
		h.protocolError(c, operation, http.StatusServiceUnavailable, "compiler-cache upload queue is full")
	case errors.Is(err, compilecache.ErrDownloadBusy):
		c.Header("Retry-After", "1")
		h.protocolError(c, operation, http.StatusServiceUnavailable, "compiler-cache download concurrency is full")
	case errors.Is(err, context.DeadlineExceeded):
		message := "compiler-cache request timed out"
		if operation == "put" && h.protocol == compilecache.ProtocolCCache {
			message = "compiler-cache upload timed out"
		}
		h.protocolError(c, operation, http.StatusRequestTimeout, message)
	case errors.Is(err, context.Canceled):
		h.protocolError(c, operation, http.StatusServiceUnavailable, "compiler-cache request was canceled")
	default:
		zap.L().Warn(h.logName+" operation failed", zap.String("operation", operation), zap.Error(err))
		h.protocolError(c, operation, http.StatusServiceUnavailable, "compiler-cache storage is unavailable")
	}
}

func (h *compileCacheTransport) protocolError(c *gin.Context, operation string, status int, message string) {
	preventRequestBodyDrain(c)
	h.record(operation, resultForStatus(status))
	c.Data(status, "text/plain; charset=utf-8", []byte(message+"\n"))
}

func preventRequestBodyDrain(c *gin.Context) {
	if c.Request == nil || c.Request.Body == nil || c.Request.ContentLength == 0 {
		return
	}
	c.Request.Close = true
	if c.Request.ProtoMajor == 1 {
		c.Header("Connection", "close")
	}
}

func (h *compileCacheTransport) record(operation, result string) {
	M.CompileCacheRequests.WithLabelValues(string(h.protocol), operation, result).Inc()
}

func resultForStatus(status int) string {
	switch status {
	case http.StatusBadRequest, http.StatusLengthRequired, http.StatusRequestEntityTooLarge:
		return "rejected"
	case http.StatusUnauthorized:
		return "unauthorized"
	case http.StatusForbidden:
		return "forbidden"
	case http.StatusNotFound:
		return "miss"
	case http.StatusInsufficientStorage:
		return "full"
	case http.StatusRequestTimeout:
		return "timeout"
	case http.StatusMethodNotAllowed:
		return "method_not_allowed"
	default:
		if status >= 500 {
			return "error"
		}
		return fmt.Sprintf("status_%d", status)
	}
}
