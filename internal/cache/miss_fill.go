package cache

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"go.uber.org/zap"
	"gorm.io/gorm/clause"

	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/cascade"
	"depsilo/internal/db"
	"depsilo/internal/digest"
	"depsilo/internal/traffic"
)

// inflightFetch tracks a miss-path fetch that is currently streaming. Followers
// (concurrent requests for the same key) block on done until the storage write
// commits, then read from cache. Same semantics as a singleflight that releases
// when storage is durable — not when the leader's client finishes reading.
type inflightFetch struct {
	identity       packagekey.Identity
	transfer       *traffic.TransferHandle
	done           chan struct{}
	err            error
	committedEntry *db.CacheEntry
	refreshOutcome RefreshOutcome
	trackers       []*RefreshTracker // guarded by Manager.inflightMu
}

// fetchAndStore opens the upstream and returns a reader that streams bytes to
// the client AS they arrive (proxy-like first-byte latency), while a background
// goroutine simultaneously drains the same stream into storage and commits the
// DB entry on success.
//
// Concurrency model — a custom inflight tracker (not singleflight.Group) is
// used because singleflight.Do blocks until its callback returns, which is
// incompatible with returning the live reader to the leader before the
// upstream→storage pump is finished. Semantics match the original spec:
//
//   - Leader (first request for the key) gets the live stream.
//   - Followers wait for a durable commit, then read from cache. If only
//     persistence fails, ordinary followers use stale bytes or an independent
//     pass-through; persistence-required operations retain the commit error.
//   - Client disconnect does not abort a healthy cache fill. If storage has
//     already failed too, the pump stops because no useful consumer remains.
//   - Upstream open failure: synchronous error to leader. Followers, if any,
//     wake up with the same error and propagate.
//   - Upstream mid-stream failure: leader's client read surfaces the error;
//     storage.Put returns error; no DB entry is committed (LocalStorage's
//     tmp+rename pattern also leaves no orphan file). On the next request the
//     key is treated as a miss again.
//   - Storage/DB failure: a normal leader continues streaming upstream bytes;
//     Prefetch and tracked/forced refresh remain fail-closed.
//   - Integrity failure (the bytes do not match a digest the key, the adapter
//     or the response declared): the leader's stream completes unchanged,
//     because the native client verifies those digests itself, while storage
//     discards the object exactly as for a storage failure.
func (m *Manager) fetchAndStore(ctx context.Context, key string, adapterType string, fetchFn FetchFunc) (*GetResult, error) {
	lifecycleCtx, finishOwned, admitted := m.beginOwned()
	if !admitted {
		return nil, ErrManagerClosed
	}
	defer finishOwned()

	// The fill outlives the request, whose context alone carries the identity
	// the adapter established, so the identity is read here once.
	identity := packagekey.IdentityOf(ctx, adapterType, key)
	request := refreshRequestFrom(ctx)
	tracker := request.tracker
	m.inflightMu.Lock()
	if flight, ok := m.inflight[key]; ok {
		if tracker != nil {
			tracker.markUsed()
			flight.trackers = append(flight.trackers, tracker)
		}
		m.inflightMu.Unlock()
		return m.followInflight(ctx, lifecycleCtx, key, flight)
	}
	flight := &inflightFetch{identity: identity, done: make(chan struct{}), transfer: m.transfers.Start(adapterType, traffic.TransferName(ctx))}
	if tracker != nil {
		tracker.markUsed()
		flight.trackers = append(flight.trackers, tracker)
	}
	m.inflight[key] = flight
	m.inflightMu.Unlock()
	writeGeneration := m.invalidations.beginWrite(key)

	// Open upstream synchronously so connect/auth errors surface to the caller
	// before we hand back a reader. A 10-minute ceiling matches the previous
	// behavior. Ordinary client requests are detached because the pump must
	// outlive a disconnect; a Prefetch has no downstream consumer and binds the
	// fill to its operation context so cancellation can unwind the inflight slot.
	fetchBase := lifecycleCtx
	storeCtx := lifecycleCtx
	if request.contextBound {
		fetchBase = ctx
		storeCtx = ctx
	}
	fetchCtx, fetchCancel, cancelFetchWithCause := newFetchContext(fetchBase, fetchTimeoutFrom(ctx))
	// An ordinary client fill runs on the manager lifecycle context, which
	// deliberately drops request values. Re-attach the caller's origin
	// accumulator across that seam so the bytes the pump reads from upstream
	// land on the access-log row that caused the fetch. The process-wide meter
	// counts every exchange regardless; this only restores per-request
	// attribution. A coalesced follower keeps its own (empty) accumulator —
	// the leader performed the exchange, so the bytes are charged once.
	fetchCtx = traffic.WithAttribution(fetchCtx, traffic.AttributionFromContext(ctx))
	fetchCtx = traffic.WithTransfer(fetchCtx, flight.transfer)
	// Cache fills run on a detached lifecycle context, so the cascade chain,
	// the freshness hints and the stored validators must cross the same seam.
	fetchCtx = cascade.WithChain(fetchCtx, cascade.ChainFrom(ctx))
	fetchCtx = m.withCascadeHints(fetchCtx, ctx, adapterType, key)
	if stored, ok := storedValidatorsFrom(ctx); ok {
		fetchCtx = withStoredValidators(fetchCtx, stored)
	}
	if m.revalidateParentsFor(key) {
		// A purge removed this key: the cascade parent must not answer the
		// refill with the copy that was purged.
		fetchCtx = cascade.WithRevalidate(fetchCtx)
	}
	keyClass := class(adapterType, key)
	expectations := append(keyClass.AddressExpectations(), expectedDigestsFrom(ctx)...)
	body, contentType, size, upstreamName, err := fetchFn(fetchCtx)
	flight.refreshOutcome = RefreshOutcome{
		Upstream:    upstreamName,
		NotModified: errors.Is(err, ErrNotModified),
	}
	if errors.Is(err, ErrNotModified) {
		// Extend the entry before the flight is released, so followers and a
		// refresh that outlived its requester both see the confirmation.
		if extendErr := m.extendRevalidated(ctx, key, keyClass); extendErr != nil {
			zap.L().Warn("cache validator touch failed", zap.String("key", key), zap.Error(extendErr))
			if persistenceRequired(ctx) {
				err = extendErr
			}
		}
	}
	if err != nil {
		// Publish an authoritative result only after its tombstone is visible and
		// cleanup has been attempted. Releasing the flight first would let a new
		// request fresh-hit revoked bytes in the gap before get() invalidated them.
		if !allowStaleFallback(err) {
			if invalidateErr := m.invalidateCachedEntry(ctx, key); invalidateErr != nil {
				zap.L().Error("failed to invalidate cache after authoritative upstream response",
					zap.String("key", key),
					zap.Error(invalidateErr),
				)
			}
		}
		if body != nil {
			_ = body.Close()
		}
		fetchCancel()
		m.invalidations.abortWrite(key)
		m.releaseInflight(key, flight, err)
		return nil, err
	}
	if body == nil {
		fetchCancel()
		err = errors.New("upstream returned a nil body")
		m.invalidations.abortWrite(key)
		m.releaseInflight(key, flight, err)
		return nil, err
	}
	headers := responseMetadataFrom(body)
	validators := responseValidatorsFromMetadata(headers)
	sourceID := responseSourceFrom(body)
	check := &fillCheck{
		key: key, identity: identity, upstream: upstreamName,
		expectations: append(expectations, responseExpectationsFrom(body)...),
	}
	check.hasher = digest.NewMultiHasher(check.expectations)
	if err := storeCtx.Err(); err != nil {
		_ = body.Close()
		fetchCancel()
		m.invalidations.abortWrite(key)
		m.releaseInflight(key, flight, err)
		return nil, err
	}
	body = WithBodyIdleTimeout(body, fetchIdleTimeoutFrom(ctx), cancelFetchWithCause)
	flight.transfer.Downloading(size, upstreamName)
	body = traffic.ObserveTransferBody(body, flight.transfer)

	// Two detachable pipes fan out from a single source. Either consumer may
	// disappear independently: a client disconnect still allows a healthy cache
	// fill, while a cache backend failure still allows a healthy download.
	clientPipeR, clientW := io.Pipe()
	storageR, storageW := io.Pipe()
	streamState := newMissStreamState(fetchCancel, persistenceRequired(ctx))
	storeOperationCtx, cancelStore := context.WithCancelCause(storeCtx)
	storageFanout := newMissStorageFanout(storageW, streamState, cancelStore)
	clientR := &observedPipeReader{
		PipeReader: clientPipeR,
		onDone:     streamState.downstreamClosed,
	}

	// The upstream/client pump, bounded storage fan-out, and persistence writer
	// are admitted as one lifecycle unit. Shutdown can therefore never start
	// only part of the pipeline and strand a pipe or queue.
	started := m.goOwned(
		func(context.Context) {
			defer m.recordLateTraffic(fetchCtx, adapterType, upstreamName)
			m.pumpUpstream(fetchCtx, body, fetchCancel, streamState, storageFanout, clientW, check)
		},
		func(context.Context) {
			storageFanout.run(storeOperationCtx)
		},
		func(context.Context) {
			defer cancelStore(nil)
			m.storeAndCommit(storeOperationCtx, streamState, fillTarget{
				key: key, identity: identity, class: keyClass, ttl: m.revalidationTTL(ctx), sourceID: sourceID,
			}, contentType, size, validators, headers, storageR, flight, writeGeneration, check)
		},
	)
	if !started {
		startErr := storeCtx.Err()
		if startErr == nil {
			startErr = ErrManagerClosed
		}
		_ = body.Close()
		fetchCancel()
		cancelStore(startErr)
		storageFanout.closeInput(startErr)
		_ = storageW.CloseWithError(startErr)
		_ = clientW.CloseWithError(startErr)
		_ = storageR.CloseWithError(startErr)
		_ = clientPipeR.CloseWithError(startErr)
		m.invalidations.abortWrite(key)
		m.releaseInflight(key, flight, startErr)
		return nil, startErr
	}

	return &GetResult{
		Reader:      clientR,
		ContentType: contentType,
		Size:        size,
		Hit:         false,
		Upstream:    upstreamName,
		Headers:     cloneResponseMetadata(headers),
	}, nil
}

// followInflight waits for the leader to commit storage, then serves from cache.
func (m *Manager) followInflight(ctx, lifecycleCtx context.Context, key string, flight *inflightFetch) (*GetResult, error) {
	return m.followInflightWithin(ctx, lifecycleCtx, key, flight, 0)
}

// followInflightWithin waits for flight to commit and then reads its entry. A
// positive budget bounds only the wait, never the read that follows, and
// reports errStaleRefreshPending when it expires first.
func (m *Manager) followInflightWithin(ctx, lifecycleCtx context.Context, key string, flight *inflightFetch, budget time.Duration) (*GetResult, error) {
	var expired <-chan time.Time
	if budget > 0 {
		timer := time.NewTimer(budget)
		defer timer.Stop()
		expired = timer.C
	}
	select {
	case <-flight.done:
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-lifecycleCtx.Done():
		return nil, lifecycleCtx.Err()
	case <-expired:
		return nil, errStaleRefreshPending
	}
	if flight.err != nil {
		return nil, flight.err
	}
	if flight.committedEntry == nil {
		return nil, errors.New("cache leader completed without committed metadata")
	}
	entry := *flight.committedEntry
	unlock, lockErr := m.lockSnapshot(ctx, key)
	if lockErr != nil {
		return nil, lockErr
	}
	if !m.invalidations.readable(key) {
		unlock()
		return nil, ErrCacheMiss
	}
	reader, size, gerr := m.storage.Get(ctx, entry.StoragePath)
	unlock()
	if gerr != nil {
		return nil, fmt.Errorf("read from cache after leader commit: %w", gerr)
	}
	m.recordHit(entry.ID, time.Now())
	m.publishEvent(key, entry.AdapterType, entry.PackageName, true, 0)
	return &GetResult{
		Reader:      reader,
		ContentType: entry.ContentType,
		Size:        size,
		Hit:         true,
		Headers:     decodeStoredResponseMetadata(entry.ResponseHeaders, entry.ETag, entry.LastModified),
	}, nil
}

// pumpUpstream writes the client synchronously (preserving bounded
// backpressure for a slow End User) and hands storage-owned chunks to a small
// independent queue. A stuck cache sink is detached after the queue's bounded
// grace period, while the client continues without full-body buffering.
//
// Every chunk is hashed before it fans out. At EOF the digests are checked:
// a mismatch closes the storage input with an IntegrityError, so storage
// discards the object, while the client pipe still closes normally.
func (m *Manager) pumpUpstream(
	ctx context.Context,
	body io.ReadCloser,
	fetchCancel context.CancelFunc,
	state *missStreamState,
	storage *missStorageFanout,
	clientW *io.PipeWriter,
	check *fillCheck,
) {
	cancelDone := make(chan struct{})
	stopCancel := context.AfterFunc(ctx, func() {
		err := fetchBodyContextError(ctx, body)
		if errors.Is(err, ErrFetchIdleTimeout) {
			state.recordUpstreamTransferFailure(err)
		}
		_ = body.Close()
		storage.detach(err)
		_ = clientW.CloseWithError(err)
		close(cancelDone)
	})
	defer func() {
		storage.closeInput(nil)
		if stopCancel() {
			_ = body.Close()
			fetchCancel()
			return
		}
		fetchCancel()
		<-cancelDone
	}()

	clientActive := true
	storageActive := true
	for {
		chunk := acquireMissStreamChunk()
		n, rerr := body.Read(chunk)
		storageOwnsChunk := false
		if n > 0 {
			_, _ = check.hasher.Write(chunk[:n])
			// Downstream delivery is the primary operation. This write normally
			// has an active reader in the adapter's io.Copy and therefore gives
			// pip the first bytes before cache persistence can apply backpressure.
			if clientActive {
				if _, werr := clientW.Write(chunk[:n]); werr != nil {
					clientActive = false
					state.downstreamClosed()
				}
			}
			if storageActive {
				waitForStorage := state.storageBackpressureRequired()
				if storage.enqueue(ctx, chunk[:n], waitForStorage) {
					storageOwnsChunk = true
				} else {
					storageActive = false
				}
			}
			if !storageOwnsChunk {
				releaseMissStreamChunk(chunk)
			}
			if !clientActive && !storageActive {
				return
			}
		} else {
			releaseMissStreamChunk(chunk)
		}
		if rerr != nil {
			if rerr == io.EOF {
				var integrityErr error
				if mismatch := check.finish(); mismatch != nil {
					// Never an upstream transfer failure and never a health
					// penalty: a misread declaration must not take a member
					// out of selection.
					m.recordIntegrityMismatch(ctx, mismatch.IntegrityMismatch)
					integrityErr = mismatch
				}
				storage.closeInput(integrityErr)
				if clientActive {
					_ = clientW.Close()
				}
			} else {
				if ctxErr := ctx.Err(); ctxErr != nil {
					rerr = fetchBodyContextError(ctx, body)
				} else {
					state.recordUpstreamTransferFailure(rerr)
				}
				storage.closeInput(rerr)
				if clientActive {
					_ = clientW.CloseWithError(rerr)
				}
			}
			return
		}
	}
}

// fillTarget names the entry a fill writes and how it is kept.
type fillTarget struct {
	key      string
	identity packagekey.Identity
	class    packagekey.Class
	// ttl is the validity a revalidating entry receives.
	ttl time.Duration
	// sourceID is the source the fetched body was prepared for (WithSource).
	sourceID string
}

// fillCheck carries the source's view of the streamed bytes to the storage
// writer. The pump hashes every chunk and calls finish at EOF, before it
// closes the storage input; the writer reads sha256 only after a successful
// Put, which observes that close, so the two never race.
type fillCheck struct {
	key          string
	identity     packagekey.Identity
	upstream     string
	expectations []digest.Expectation
	hasher       *digest.MultiHasher
	sha256       string
}

// finish records the content digest and checks every declared expectation.
func (c *fillCheck) finish() *IntegrityError {
	c.sha256 = c.hasher.SHA256Hex()
	mismatch := c.hasher.Check(c.expectations)
	if mismatch == nil {
		return nil
	}
	return &IntegrityError{IntegrityMismatch{
		Key: c.key, AdapterType: c.identity.Ecosystem, Package: c.identity.Package, Version: c.identity.Version,
		Upstream: c.upstream,
		Source:   mismatch.Source, Algorithm: mismatch.Algorithm, Want: mismatch.Want, Got: mismatch.Got,
	}}
}

// storeAndCommit drains the storage pipe into storage and, on success,
// upserts the CacheEntry row and publishes the cache event. The key mutation
// gate covers only the publication of object and row, so readers of the
// previous representation are not held up while the Upstream streams.
// Releases the inflight slot when done so followers can read from cache.
func (m *Manager) storeAndCommit(ctx context.Context, state *missStreamState, target fillTarget, contentType string, declaredSize int64, validators ResponseValidators, headers http.Header, storageR *io.PipeReader, flight *inflightFetch, writeGeneration uint64, check *fillCheck) {
	key := target.key
	writeFinished := false
	defer func() {
		if !writeFinished {
			m.invalidations.abortWrite(key)
		}
	}()
	gate := m.newPublishGate(ctx, key, writeGeneration, nil)
	defer gate.release()

	cr, putSucceeded, putErr := m.putMissObject(ctx, key, contentType, declaredSize, storageR, gate.acquire)
	switch {
	case gate.lockErr != nil:
		m.failStoreLock(ctx, state, key, storageR, flight, gate.lockErr)
		return
	case gate.superseded:
		_ = storageR.CloseWithError(errCacheWriteSuperseded)
		state.storageFailed()
		m.releaseSupersededFill(ctx, key, flight)
		return
	case putErr != nil:
		m.failStorePut(ctx, state, key, storageR, flight, putErr, putSucceeded)
		return
	}
	if !m.invalidations.writeCurrent(key, writeGeneration) {
		m.releaseSupersededFill(ctx, key, flight)
		return
	}

	size := declaredSize
	if size < 0 {
		size = cr.BytesRead()
	}
	entry, persisted := m.persistMissEntry(ctx, target, contentType, size, check.sha256, validators, headers, flight)
	if !persisted {
		return
	}
	m.recordBaseline(ctx, target, check, size)
	if !m.invalidations.commitWrite(key, writeGeneration) {
		m.releaseSupersededFill(ctx, key, flight)
		return
	}
	writeFinished = true
	m.clearRevalidateParents(key)

	m.publishEvent(key, target.identity.Ecosystem, target.identity.Package, false, size)

	m.enqueueScan(target.identity.Ecosystem, target.identity.Package)

	m.releaseInflight(key, flight, nil, entry)
}

// failStoreLock detaches the storage consumer and releases flight when the
// key mutation gate could not be acquired for publication.
func (m *Manager) failStoreLock(ctx context.Context, state *missStreamState, key string, storageR *io.PipeReader, flight *inflightFetch, lockErr error) {
	ctxErr := ctx.Err()
	cancelCause := context.Cause(ctx)
	_ = storageR.CloseWithError(lockErr)
	state.storageFailed()
	if m.releaseInterruptedFill(key, flight, ctxErr, cancelCause) {
		return
	}
	m.releaseInflight(key, flight, &cachePersistenceError{cause: lockErr})
}

// putMissObject streams the storage pipe into storage, enforcing the declared
// size when one is known, and runs publish before the object becomes visible.
// It returns the counting reader for the committed size, and whether the
// storage write itself succeeded even when the size check then failed.
func (m *Manager) putMissObject(ctx context.Context, key, contentType string, declaredSize int64, storageR *io.PipeReader, publish func() error) (*countingReader, bool, error) {
	cr, storageReader, exactReader := newSizedReader(storageR, declaredSize)
	putErr := m.putPublished(ctx, key, storageReader, declaredSize, contentType, publish)
	putSucceeded := putErr == nil
	if putErr == nil && exactReader != nil {
		putErr = exactReader.validateConsumed()
	}
	return cr, putSucceeded, putErr
}

// newSizedReader wraps source in a counting reader and, when declaredSize is
// known, an exact-size check. It returns the counting reader, the reader to
// consume, and the exact-size reader (nil for an unknown size).
func newSizedReader(source io.Reader, declaredSize int64) (*countingReader, io.Reader, *exactSizeReader) {
	cr := newCountingReader(source)
	var reader io.Reader = cr
	var exactReader *exactSizeReader
	if declaredSize >= 0 {
		exactReader = newExactSizeReader(cr, declaredSize)
		reader = exactReader
	}
	return cr, reader, exactReader
}

// failStorePut detaches the storage consumer after a failed storage.Put and
// releases flight with the most specific cause.
func (m *Manager) failStorePut(ctx context.Context, state *missStreamState, key string, storageR *io.PipeReader, flight *inflightFetch, putErr error, putSucceeded bool) {
	ctxErr := ctx.Err()
	cancelCause := context.Cause(ctx)
	if putSucceeded {
		// A backend that returned success without consuming the complete
		// representation may already have published unsafe bytes. Remove
		// both halves under the mutation gate instead of leaving an older
		// metadata row pointing at the newly written object.
		putErr = m.removeUncommittedObject(ctx, key, putErr)
	}
	// Detach the failed cache consumer. Normal downloads continue through the
	// client pipe; persistence-required Prefetch/refresh operations cancel via
	// missStreamState because they have no useful result without a commit.
	_ = storageR.CloseWithError(putErr)
	state.storageFailed()
	if upstreamErr := state.upstreamFailure(); upstreamErr != nil {
		m.releaseInflight(key, flight, upstreamErr)
		return
	}
	if m.releaseInterruptedFill(key, flight, ctxErr, cancelCause) {
		return
	}
	persistenceErr := &cachePersistenceError{cause: putErr}
	zap.L().Warn("cache put failed; downstream remains in pass-through mode",
		zap.String("key", key),
		zap.Error(putErr),
	)
	m.releaseInflight(key, flight, persistenceErr)
}

// releaseInterruptedFill releases flight when the store context ended the
// fill: a custom cancel cause such as storage backpressure is a persistence
// failure, while plain cancellation or deadline expiry is reported as is. It
// reports false, releasing nothing, when the context was not interrupted.
func (m *Manager) releaseInterruptedFill(key string, flight *inflightFetch, ctxErr, cancelCause error) bool {
	if cancelCause != nil &&
		!errors.Is(cancelCause, context.Canceled) &&
		!errors.Is(cancelCause, context.DeadlineExceeded) {
		m.logCacheStorageBackpressure(key, cancelCause)
		m.releaseInflight(key, flight, &cachePersistenceError{cause: cancelCause})
		return true
	}
	if ctxErr != nil {
		m.releaseInflight(key, flight, ctxErr)
		return true
	}
	return false
}

// releaseSupersededFill runs while the caller holds the key mutation gate. It
// releases flight with the persistence failure of a fill that lost the
// write-generation race, retrying only a still-pending invalidation cleanup.
func (m *Manager) releaseSupersededFill(ctx context.Context, key string, flight *inflightFetch) {
	cleanupErr := m.discardSupersededWrite(ctx, key)
	m.releaseInflight(key, flight, &cachePersistenceError{cause: errors.Join(errCacheWriteSuperseded, cleanupErr)})
}

// persistMissEntry upserts the CacheEntry row for the stored object and
// resolves its identity. An immutable entry stores no expiry; a revalidating
// one expires target.ttl from now. On failure it logs, releases flight with a
// persistence error, and reports false.
func (m *Manager) persistMissEntry(ctx context.Context, target fillTarget, contentType string, size int64, contentSHA256 string, validators ResponseValidators, headers http.Header, flight *inflightFetch) (db.CacheEntry, bool) {
	key, adapterType := target.key, target.identity.Ecosystem
	now := time.Now()
	var expiresAt *time.Time
	if !target.class.Immutable() {
		expiresAt = new(now.Add(target.ttl))
	}
	entry := db.CacheEntry{
		Key:             key,
		AdapterType:     adapterType,
		CacheKind:       cacheKindOf(target.class),
		StoragePath:     key,
		Size:            size,
		ContentSHA256:   contentSHA256,
		HitCount:        0,
		ContentType:     contentType,
		ETag:            validators.ETag,
		LastModified:    validators.LastModified,
		SourceID:        target.sourceID,
		ResponseHeaders: encodeResponseMetadata(headers),
		PackageName:     target.identity.Package,
		ExpiresAt:       expiresAt,
		LastAccessed:    now,
	}
	persist := m.db.WithContext(ctx).
		Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "key"}},
			DoUpdates: clause.Assignments(map[string]interface{}{
				"adapter_type":     adapterType,
				"storage_path":     key,
				"size":             size,
				"content_sha256":   contentSHA256,
				"content_type":     contentType,
				"etag":             validators.ETag,
				"last_modified":    validators.LastModified,
				"source_id":        target.sourceID,
				"response_headers": encodeResponseMetadata(headers),
				"cache_kind":       cacheKindOf(target.class),
				"package_name":     target.identity.Package,
				"expires_at":       expiresAt,
				"last_accessed":    now,
				"updated_at":       now,
			}),
		}).
		Clauses(clause.Returning{Columns: []clause.Column{{Name: "id"}}}).
		Create(&entry)
	if persist.Error != nil {
		commitErr := m.removeUncommittedObject(
			ctx,
			key,
			fmt.Errorf("persist cache metadata: %w", persist.Error),
		)
		zap.L().Warn("cache DB commit failed; uncommitted object cleanup attempted",
			zap.String("key", key),
			zap.Error(commitErr),
		)
		m.releaseInflight(key, flight, &cachePersistenceError{cause: commitErr})
		return db.CacheEntry{}, false
	}
	if entry.ID == 0 {
		// RETURNING is supported by the production SQLite/PostgreSQL dialects.
		// Keep a defensive lookup for dialects or drivers that accept the clause
		// without populating the destination model.
		id, identityErr := m.lookupCacheEntryID(ctx, key)
		if identityErr != nil {
			zap.L().Warn("cache metadata identity lookup failed",
				zap.String("key", key),
				zap.Error(identityErr),
			)
			m.releaseInflight(
				key,
				flight,
				&cachePersistenceError{cause: identityErr},
			)
			return db.CacheEntry{}, false
		}
		entry.ID = id
	}
	return entry, true
}

// lookupCacheEntryID reads the identity of the persisted CacheEntry for key.
func (m *Manager) lookupCacheEntryID(ctx context.Context, key string) (uint, error) {
	var identity struct {
		ID uint
	}
	if identityErr := m.db.WithContext(ctx).
		Model(&db.CacheEntry{}).
		Select("id").
		Where("key = ?", key).
		Scan(&identity).Error; identityErr != nil || identity.ID == 0 {
		if identityErr == nil {
			identityErr = errors.New("persisted cache metadata has no identity")
		}
		return 0, identityErr
	}
	return identity.ID, nil
}

// recordBaseline hands a freshly stored artifact's hash to the tamper ledger.
// A fill is the only moment Depsilo fetches an immutable entry, so a refill
// after eviction or purge is where a changed artifact shows up. Metadata and
// relayed entries keep no baseline.
func (m *Manager) recordBaseline(ctx context.Context, target fillTarget, check *fillCheck, size int64) {
	if target.class.Baseline == packagekey.BaselineNone {
		return
	}
	tamper := m.tamperRecorder()
	if tamper == nil {
		return
	}
	tamper.Observe(ctx, Observation{
		Key:           target.key,
		Ecosystem:     target.identity.Ecosystem,
		Package:       target.identity.Package,
		Version:       ledgerVersion(target.identity, target.key),
		SHA256:        check.sha256,
		Size:          size,
		Mode:          target.class.Baseline,
		DeclaredMatch: len(check.expectations) > 0,
	})
}

// extendRevalidated records an Upstream's 304 for a revalidating entry: it
// stays as stored and answers for another metadata TTL. An immutable entry
// revalidated on a cascade child's request keeps no expiry to extend.
func (m *Manager) extendRevalidated(ctx context.Context, key string, keyClass packagekey.Class) error {
	if keyClass.Immutable() {
		return nil
	}
	unlock, err := m.lockMutation(ctx, key)
	if err != nil {
		return err
	}
	defer unlock()
	update := m.db.WithContext(ctx).Model(&db.CacheEntry{}).Where("key = ?", key).
		Update("expires_at", time.Now().Add(m.revalidationTTL(ctx)))
	return refreshMetadataUpdateError(update, "cache validator update")
}

func (m *Manager) logCacheStorageBackpressure(key string, cause error) {
	if !errors.Is(cause, errCacheStorageBackpressure) {
		return
	}
	zap.L().Warn("cache persistence detached after sustained storage backpressure",
		zap.String("key", key),
		zap.Duration("grace_period", missStorageBackpressureTTL),
		zap.Int("queue_bytes", missStorageQueueDepth*missStreamChunkSize),
		zap.Error(cause),
	)
}

// releaseInflight removes the in-flight entry and closes done so followers can
// proceed. err is recorded on the flight before done closes.
func (m *Manager) releaseInflight(key string, flight *inflightFetch, err error, committed ...db.CacheEntry) {
	m.inflightMu.Lock()
	flight.err = err
	if len(committed) > 0 {
		entry := committed[0]
		flight.committedEntry = &entry
	}
	if cur, ok := m.inflight[key]; ok && cur == flight {
		delete(m.inflight, key)
	}
	trackers := append([]*RefreshTracker(nil), flight.trackers...)
	outcome := flight.refreshOutcome
	m.inflightMu.Unlock()
	flight.transfer.Finish(err == nil && len(committed) > 0)
	for _, tracker := range trackers {
		tracker.complete(outcome, err)
	}
	close(flight.done)
}
