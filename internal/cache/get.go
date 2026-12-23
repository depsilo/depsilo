package cache

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"

	"go.uber.org/zap"

	"depsilo/internal/cascade"
	"depsilo/internal/db"
	"depsilo/internal/digest"
)

// GetResult holds the result of a cache get operation.
// Upstream is populated on miss only — hits do not contact any upstream.
type GetResult struct {
	Reader      io.ReadCloser
	ContentType string
	Size        int64
	Hit         bool
	Upstream    string
	Headers     http.Header
}

// Get implements policy-aware caching:
//  1. Immutable entry → return it; it never contacts the Upstream
//  2. Revalidated entry still fresh → return it
//  3. Revalidated entry stale → refresh synchronously with its validators;
//     stale-if-error and a bounded wait
//  4. Cache miss → fetch from upstream → store → return
//  5. Upstream fail + stale cache exists → return stale cache
func (m *Manager) Get(ctx context.Context, key string, adapterType string, fetchFn FetchFunc) (*GetResult, error) {
	return m.get(ctx, key, adapterType, fetchFn)
}

// Prefetch resolves a cache entry without returning its body to a downstream
// client. On a miss it drains and closes Get's streaming reader, then waits
// until both storage and cache metadata are durable before returning. A fresh
// hit is consumed normally and does not force an upstream refresh.
func (m *Manager) Prefetch(ctx context.Context, key string, adapterType string, fetchFn FetchFunc) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	operationCtx, operationCancel := m.bindLifecycle(ctx)
	defer operationCancel()
	if err := operationCtx.Err(); err != nil {
		return err
	}
	// bindLifecycle deliberately detaches values from the caller context.
	// Carry the transfer hints, the cascade chain, the caller's traffic
	// attribution and its integrity hints across that lifecycle seam.
	operationCtx = carryRequestValues(operationCtx, ctx)

	trackedCtx, tracker := withTrackedPrefetch(operationCtx)
	result, err := m.Get(trackedCtx, key, adapterType, fetchFn)
	if err != nil {
		return err
	}
	if result == nil || result.Reader == nil {
		return errors.New("cache prefetch returned no reader")
	}

	// Get deliberately detaches an ordinary client stream from its request so
	// a disconnect does not abandon a cache fill. Prefetch is itself the only
	// consumer, so close its reader when the operation context is cancelled.
	// The context-bound fetch/store path below then unwinds the inflight entry.
	closeDone := make(chan struct{})
	stopClose := context.AfterFunc(operationCtx, func() {
		_ = result.Reader.Close()
		close(closeDone)
	})
	_, drainErr := io.Copy(io.Discard, result.Reader)
	if !stopClose() {
		<-closeDone
	}
	closeErr := result.Reader.Close()

	var commitErr error
	if tracker.Used() {
		commitErr = tracker.Wait(operationCtx)
	}
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	if lifecycleErr := m.lifecycleCtx.Err(); lifecycleErr != nil {
		return lifecycleErr
	}
	return errors.Join(
		wrapPrefetchError("drain cache response", drainErr),
		wrapPrefetchError("close cache response", closeErr),
		wrapPrefetchError("commit cache entry", commitErr),
	)
}

func wrapPrefetchError(operation string, err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("prefetch %s: %w", operation, err)
}

func (m *Manager) get(ctx context.Context, key string, adapterType string, fetchFn FetchFunc) (*GetResult, error) {
	forced := forceRefreshRequested(ctx)
	result, joined, err := m.joinInflight(ctx, key, adapterType)
	// A refresh flight may have started from an existing entry. Let the
	// common error path attempt a stale snapshot without requiring another
	// unlocked metadata preflight.
	exists := joined

	// A forced refresh never serves the cached snapshot, so it must not wait
	// behind an older writer before contacting upstream. In particular, an
	// authoritative upstream response must be able to publish its tombstone
	// immediately and bound the subsequent cleanup wait.
	if !joined && !forced {
		var snapshot snapshotOutcome
		snapshot, err = m.readSnapshot(ctx, key, adapterType)
		if err != nil || snapshot.hit != nil {
			return snapshot.hit, err
		}
		exists = snapshot.exists
		if snapshot.revalidate {
			ctx = withStoredValidators(ctx, snapshot.validators)
		}
	}
	if forced && !joined {
		ctx = m.withRowValidators(ctx, key)
	}

	// Cache miss — fetch from upstream via singleflight
	if !joined {
		result, err = m.fill(ctx, key, adapterType, fetchFn, exists)
	}
	if err != nil {
		return m.recoverFromFetchError(ctx, err, exists, forced, key, adapterType, fetchFn)
	}
	return result, nil
}

// withRowValidators attaches the cached row's validators, and the source the
// row was prepared for, for a forced refresh, which skips the snapshot read
// that would otherwise supply them.
func (m *Manager) withRowValidators(ctx context.Context, key string) context.Context {
	var row struct {
		ETag         string `gorm:"column:etag"`
		LastModified string
		SourceID     string
	}
	if err := m.db.WithContext(ctx).Model(&db.CacheEntry{}).Select("etag", "last_modified", "source_id").
		Where("key = ?", key).Limit(1).Scan(&row).Error; err != nil {
		return ctx
	}
	return withStoredValidators(ctx, storedValidators{etag: row.ETag, lastModified: row.LastModified, sourceID: row.SourceID})
}

// joinInflight follows a fetch already in flight for key. Followers must join
// before waiting on the publication gate: the writer holds that gate until
// object and metadata commit, while followers are intentionally waiting for
// that same commit. joined reports whether a flight existed; when it did,
// result and err are that flight's outcome (or a stale copy served instead of
// waiting longer).
func (m *Manager) joinInflight(ctx context.Context, key, adapterType string) (result *GetResult, joined bool, err error) {
	m.inflightMu.Lock()
	flight, ok := m.inflight[key]
	if !ok {
		m.inflightMu.Unlock()
		return nil, false, nil
	}
	if tracker := refreshTrackerFrom(ctx); tracker != nil {
		tracker.markUsed()
		flight.trackers = append(flight.trackers, tracker)
	}
	m.inflightMu.Unlock()
	result, err = m.followInflightWithin(ctx, m.lifecycleCtx, key, flight, m.staleWaitBudget(ctx, adapterType, key))
	if errors.Is(err, errStaleRefreshPending) {
		if stale, staleErr := m.serveStale(ctx, key, adapterType); staleErr == nil {
			logSlowRefresh(key)
			return stale, true, nil
		}
		// Without a stale copy this flight is a first fill: keep waiting.
		result, err = m.followInflight(ctx, m.lifecycleCtx, key, flight)
	}
	return result, true, err
}

// snapshotOutcome is what readSnapshot found. hit is set when the cached copy
// answers. Otherwise exists reports whether a copy the error path may still
// serve as stale was found, and revalidate whether the refill may send the
// copy's validators instead of downloading it in full.
type snapshotOutcome struct {
	hit        *GetResult
	exists     bool
	revalidate bool
	validators storedValidators
}

// readSnapshot serves key from cache when it may: an immutable entry, or a
// revalidated entry that is still fresh.
//
// It opens the metadata row and storage reader under the same per-key gate
// used by writers. Storage.Get returns a stable object snapshot (an open file
// or S3 response body), so the gate can be released before downstream drains
// it while still preventing new-body/old-metadata combinations.
func (m *Manager) readSnapshot(ctx context.Context, key, adapterType string) (outcome snapshotOutcome, err error) {
	unlockRead, lockErr := m.lockSnapshot(ctx, key)
	if lockErr != nil {
		return snapshotOutcome{}, lockErr
	}
	unlocked := false
	unlock := func() {
		if !unlocked {
			unlocked = true
			unlockRead()
		}
	}
	defer unlock()
	if !m.invalidations.readable(key) {
		return snapshotOutcome{}, nil
	}
	var entry db.CacheEntry
	if dbErr := m.db.WithContext(ctx).Where("key = ?", key).First(&entry).Error; dbErr != nil {
		return snapshotOutcome{}, nil
	}
	// A request that declares a digest the stored copy contradicts would
	// reject those bytes anyway: refill, and never fall back to them.
	if digest.StoredContradicts(expectedDigestsFrom(ctx), entry.ContentSHA256) {
		zap.L().Info("cached copy contradicts the digest this request declares; refilling", zap.String("key", key))
		return snapshotOutcome{}, nil
	}
	exists, existsErr := m.storage.Exists(ctx, entry.StoragePath)
	if existsErr != nil {
		zap.L().Warn("cache exists check failed", zap.String("key", key), zap.Error(existsErr))
		exists = false
	}
	if !exists {
		return snapshotOutcome{}, nil
	}
	keyClass := class(adapterType, key)
	fresh := keyClass.Immutable() || entry.ExpiresAt != nil && time.Now().Before(*entry.ExpiresAt)
	if revalidateRequested(ctx) {
		fresh = false
	}
	if fresh && !keyClass.Immutable() && sourceRetired(ctx, entry.SourceID) {
		// The copy was prepared for a source this request's pool no longer
		// has, such as an npm packument whose tarballs would not resolve.
		zap.L().Debug("cached copy names a source that no longer exists; refreshing it",
			zap.String("key", key),
			zap.String("adapter_type", adapterType),
		)
		fresh = false
	}
	if !fresh {
		// Serving stale metadata before refreshing it makes a new release
		// invisible for exactly one install attempt. Fall through to a
		// conditional refresh; the common error path still serves this entry
		// when the Upstream is unavailable.
		zap.L().Debug("cached copy requires revalidation",
			zap.String("key", key),
			zap.String("adapter_type", adapterType),
		)
		return snapshotOutcome{exists: true, revalidate: true, validators: storedValidators{
			etag: entry.ETag, lastModified: entry.LastModified, sourceID: entry.SourceID,
		}}, nil
	}
	if !m.invalidations.readable(key) {
		return snapshotOutcome{exists: true}, nil
	}
	reader, size, readErr := m.storage.Get(ctx, entry.StoragePath)
	if readErr != nil {
		zap.L().Warn("cache read failed despite exists", zap.String("key", key), zap.Error(readErr))
		return snapshotOutcome{exists: true}, nil
	}
	unlock()
	if !storageSizeMatches(entry, size) {
		_ = reader.Close()
		m.invalidateSizeMismatch(entry, size)
		return snapshotOutcome{}, nil
	}
	// Keep the hit path free of SQLite writes and per-request
	// goroutines. The single bounded worker merges counts by entry ID.
	m.recordHit(entry.ID, time.Now())

	zap.L().Debug("cache hit", zap.String("key", key))

	m.publishEvent(key, adapterType, entry.PackageName, true, 0)

	return snapshotOutcome{hit: &GetResult{
		Reader:      m.verifiedHitReader(entry, reader),
		ContentType: entry.ContentType,
		Size:        size,
		Hit:         true,
		Headers:     decodeStoredResponseMetadata(entry.ResponseHeaders, entry.ETag, entry.LastModified),
	}, exists: true}, nil
}

// fill fetches key from upstream as the singleflight leader. A request that
// already holds a stale copy waits at most the stale wait budget.
func (m *Manager) fill(ctx context.Context, key, adapterType string, fetchFn FetchFunc, exists bool) (*GetResult, error) {
	if budget := m.staleWaitBudget(ctx, adapterType, key); exists && budget > 0 {
		return m.refreshWithin(ctx, budget, key, adapterType, fetchFn)
	}
	return m.fetchAndStore(ctx, key, adapterType, fetchFn)
}

// recoverFromFetchError decides what a failed fetch returns: a revalidated or
// stale copy, a direct passthrough when only persistence failed, or err.
func (m *Manager) recoverFromFetchError(ctx context.Context, err error, exists, forced bool, key, adapterType string, fetchFn FetchFunc) (*GetResult, error) {
	if errors.Is(err, ErrNotModified) && (exists || forced) {
		// fetchAndStore already extended the entry under the mutation gate.
		return m.serveStale(ctx, key, adapterType)
	}
	if !allowStaleFallback(err) {
		return nil, err
	}
	// An operator-triggered refresh must report an upstream failure to the
	// admin UI. The old cache entry is deliberately left untouched so normal
	// traffic can continue to use it; automatic expiry refreshes retain the
	// stale-if-error behavior below.
	if forceRefreshRequested(ctx) {
		return nil, err
	}
	// A persistence-only failure must not turn a healthy upstream response
	// into a failed package install. A stale object is the cheapest fallback;
	// without one, fetch directly for this caller and skip the unavailable
	// cache path. Persistence-required Prefetch/refresh callers are handled by
	// the force-refresh branch above or retain the error below.
	if isCachePersistenceError(err) && !persistenceRequired(ctx) {
		if exists {
			zap.L().Warn("cache persistence failed while refreshing; serving stale cache",
				zap.String("key", key),
				zap.Error(err),
			)
			if stale, staleErr := m.serveStale(ctx, key, adapterType); staleErr == nil {
				return stale, nil
			} else {
				zap.L().Warn("stale cache unavailable after persistence failure; bypassing cache",
					zap.String("key", key),
					zap.Error(staleErr),
				)
			}
		}
		return m.fetchPassthrough(ctx, key, adapterType, fetchFn)
	}
	// Transient upstream failures may use stale data as a last resort.
	// Authoritative errors (for example a package becoming private or being
	// removed) must reach the client instead of being rewritten to stale 200.
	if exists && allowStaleFallback(err) {
		zap.L().Warn("upstream failed, serving stale cache",
			zap.String("key", key),
			zap.Error(err),
		)
		if stale, staleErr := m.serveStale(ctx, key, adapterType); staleErr == nil {
			return stale, nil
		} else {
			// A joined miss has no unlocked metadata preflight, so
			// "exists" only means stale data might be available. Preserve
			// the real upstream failure when that optimistic lookup misses.
			zap.L().Debug("stale cache unavailable after upstream failure",
				zap.String("key", key),
				zap.Error(staleErr),
			)
		}
	}
	return nil, err
}

// fetchPassthrough gives an ordinary follower an independent upstream stream
// after the flight it joined failed only at the cache persistence layer. It
// deliberately skips another cache attempt: during a storage outage, repeatedly
// serialising followers behind doomed fills creates long tail latency.
func (m *Manager) fetchPassthrough(
	ctx context.Context,
	key string,
	adapterType string,
	fetchFn FetchFunc,
) (*GetResult, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	_, finishOwned, admitted := m.beginOwned()
	if !admitted {
		return nil, ErrManagerClosed
	}
	operationCtx, operationCancel := m.bindLifecycle(ctx)
	operationCtx = carryRequestValues(operationCtx, ctx)
	operationCtx = m.withCascadeHints(operationCtx, ctx, adapterType, key)
	fetchCtx, fetchCancel, cancelFetchWithCause := newFetchContext(operationCtx, fetchTimeoutFrom(ctx))
	var cleanupOnce sync.Once
	cleanup := func() {
		cleanupOnce.Do(func() {
			fetchCancel()
			operationCancel()
			finishOwned()
		})
	}
	body, contentType, size, upstreamName, err := fetchFn(fetchCtx)
	if err != nil {
		if body != nil {
			_ = body.Close()
		}
		cleanup()
		return nil, err
	}
	if body == nil {
		cleanup()
		return nil, errors.New("upstream returned a nil body")
	}
	headers := responseMetadataFrom(body)
	body = WithBodyIdleTimeout(body, fetchIdleTimeoutFrom(ctx), cancelFetchWithCause)
	stopContextClose := context.AfterFunc(fetchCtx, func() {
		_ = body.Close()
		cleanup()
	})
	return &GetResult{
		Reader: &cancelOnDoneReadCloser{
			ReadCloser: body,
			onDone: func() {
				m.recordLateTraffic(fetchCtx, adapterType, upstreamName)
				// If the context callback has already started, it owns cleanup
				// and releases the lifecycle reservation only after body.Close
				// returns. Releasing here would let Manager.Close return while
				// that callback is still running.
				if stopContextClose() {
					cleanup()
				}
			},
		},
		ContentType: contentType,
		Size:        size,
		Hit:         false,
		Upstream:    upstreamName,
		Headers:     cloneResponseMetadata(headers),
	}, nil
}

// withCascadeHints tells a cascade parent how to keep what it relays for this
// key: the wire kind from the key's class, an index TTL only for a
// revalidated key, and the digests the child expects (the key's own and the
// request's declarations).
func (m *Manager) withCascadeHints(target, request context.Context, adapterType, key string) context.Context {
	keyClass := class(adapterType, key)
	target = cascade.WithFetchKind(target, relayFetchKind(keyClass))
	if !keyClass.Immutable() {
		target = cascade.WithFetchTTL(target, m.revalidationTTL(request))
	}
	var declared []digest.Digest
	for _, expectation := range append(keyClass.AddressExpectations(), expectedDigestsFrom(request)...) {
		declared = append(declared, expectation.AnyOf...)
	}
	return cascade.WithFetchDigests(target, declared)
}
