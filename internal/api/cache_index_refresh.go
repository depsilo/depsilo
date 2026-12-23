package api

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"depsilo/internal/adapter"
	"depsilo/internal/cache"
	"depsilo/internal/cacheindex"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/traffic"
	"depsilo/internal/upstreamupdates"
)

// indexRefreshResponseWriter drains the internal proxy response without
// buffering a potentially large package index or retaining an upstream error
// body that could contain credentials.
type indexRefreshResponseWriter struct {
	header http.Header
	status int
}

func newIndexRefreshResponseWriter() *indexRefreshResponseWriter {
	return &indexRefreshResponseWriter{header: make(http.Header)}
}

func (w *indexRefreshResponseWriter) Header() http.Header { return w.header }

func (w *indexRefreshResponseWriter) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
	}
}

func (w *indexRefreshResponseWriter) Write(p []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return len(p), nil
}

// Flush lets Gin use this writer for handlers that explicitly flush headers.
func (w *indexRefreshResponseWriter) Flush() {}

func (w *indexRefreshResponseWriter) Status() int {
	if w.status == 0 {
		return http.StatusOK
	}
	return w.status
}

// NewCacheIndexRefresher returns the shared proxy-aware refresh seam used by
// both manual index refreshes and the proactive update producer.
//
// A refresh enters router, the same Gin engine as client requests, so package
// rules middleware decides it exactly as it decides a client's metadata
// request. It deliberately bypasses the server's RequestScope: a background
// metadata refresh is not client traffic, so it writes no access log, audit
// entry, or request metrics, and it never fetches the versioned artifacts that
// quarantine and the npm tarball rule gate evaluate. The upstream traffic it
// causes still reaches background, as rollup-only background traffic.
func NewCacheIndexRefresher(
	router *gin.Engine,
	extraIndexes []config.ExtraIndexConfig,
	dockerConfig config.DockerConfig,
	background func(cache.BackgroundTraffic),
) upstreamupdates.Refresher {
	routes := cacheindex.Routes{ExtraIndexes: extraIndexes, Docker: dockerConfig}
	internalRouter := adapter.SuppressAccessLogging(router)
	return func(ctx context.Context, entry db.CacheEntry) (upstreamupdates.RefreshOutcome, error) {
		proxyPath, err := routes.Path(entry)
		if err != nil {
			return upstreamupdates.RefreshOutcome{}, err
		}

		refreshCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
		defer cancel()
		// A manual refresh runs inside the Admin request that asked for it,
		// whose accumulator must not absorb the refresh's upstream traffic.
		attribution := traffic.NewBackgroundAttribution()
		forceCtx, tracker := cache.WithTrackedForceRefresh(traffic.ReplaceAttribution(refreshCtx, attribution))
		req, err := http.NewRequestWithContext(
			forceCtx,
			http.MethodGet,
			proxyPath,
			nil,
		)
		if err != nil {
			return upstreamupdates.RefreshOutcome{}, fmt.Errorf("build internal index refresh request: %w", err)
		}
		req.RemoteAddr = "127.0.0.1:0"
		req.Header.Set("X-Depsilo-Internal-Refresh", "index")

		writer := newIndexRefreshResponseWriter()
		internalRouter.ServeHTTP(writer, req)

		var cacheOutcome cache.RefreshOutcome
		var trackerErr error
		if tracker.Used() {
			cacheOutcome, trackerErr = tracker.Outcome(refreshCtx)
		}
		if requests, bytes := attribution.Seal(); background != nil && (requests > 0 || bytes > 0) {
			background(cache.BackgroundTraffic{
				AdapterType: entry.AdapterType, Upstream: cacheOutcome.Upstream,
				Requests: requests, Bytes: bytes, At: time.Now().UTC(),
			})
		}
		outcome := upstreamupdates.RefreshOutcome{Upstream: cacheOutcome.Upstream}
		if status := writer.Status(); status < http.StatusOK || status >= http.StatusMultipleChoices {
			return outcome, fmt.Errorf("proxy refresh returned HTTP %d", status)
		}

		if !tracker.Used() {
			return upstreamupdates.RefreshOutcome{}, fmt.Errorf("index proxy did not execute a cache refresh")
		}
		if trackerErr != nil {
			return outcome, fmt.Errorf("persist refreshed index: %w", trackerErr)
		}
		detail := "cached metadata refreshed"
		if cacheOutcome.NotModified {
			detail = "upstream metadata not modified"
		}
		outcome.Changed = !cacheOutcome.NotModified
		outcome.Detail = detail
		return outcome, nil
	}
}
