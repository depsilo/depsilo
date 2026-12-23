package cache

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/db"
)

// defaultStaleRefreshBudget keeps a stale metadata refresh inside common
// package-manager timeouts (pip waits 15s by default) when an Upstream stops
// answering, for example on a link that drops packets.
const defaultStaleRefreshBudget = 10 * time.Second

// errStaleRefreshPending reports that a metadata refresh outlasted the
// request's wait budget. The refresh continues; it never leaves Get.
var errStaleRefreshPending = errors.New("metadata refresh outlasted the stale-serving budget")

// staleWaitBudget bounds how long an ordinary request waits for the refresh of
// stale metadata before it is served the stale copy. Prefetch, tracked and
// forced refreshes exist to obtain the refresh itself, so they wait for it,
// and an immutable entry is refreshed only when it must be replaced.
func (m *Manager) staleWaitBudget(ctx context.Context, adapterType, key string) time.Duration {
	request := refreshRequestFrom(ctx)
	if request.contextBound || request.forced || request.tracker != nil || !m.isMutableMetadata(adapterType, key) {
		return 0
	}
	return m.staleRefreshBudget
}

// refreshWithin refreshes stale metadata while this request waits at most
// budget. A slower refresh keeps running on the manager lifecycle, and its
// response is released unread once it arrives; like a client disconnect, that
// lets a healthy fill complete. Without a servable stale copy, the request
// waits for the refresh after all.
func (m *Manager) refreshWithin(ctx context.Context, budget time.Duration, key, adapterType string, fetchFn FetchFunc) (*GetResult, error) {
	type outcome struct {
		result *GetResult
		err    error
	}
	done := make(chan outcome, 1)
	refreshCtx := context.WithoutCancel(ctx)
	if !m.goOwned(func(context.Context) {
		result, err := m.fetchAndStore(refreshCtx, key, adapterType, fetchFn)
		done <- outcome{result, err}
	}) {
		return nil, ErrManagerClosed
	}
	release := func() {
		go func() {
			if late := <-done; late.result != nil && late.result.Reader != nil {
				_ = late.result.Reader.Close()
			}
		}()
	}

	timer := time.NewTimer(budget)
	defer timer.Stop()
	select {
	case refreshed := <-done:
		return refreshed.result, refreshed.err
	case <-ctx.Done():
		release()
		return nil, ctx.Err()
	case <-timer.C:
	}
	if stale, err := m.serveStale(ctx, key, adapterType); err == nil {
		release()
		logSlowRefresh(key)
		return stale, nil
	}
	select {
	case refreshed := <-done:
		return refreshed.result, refreshed.err
	case <-ctx.Done():
		release()
		return nil, ctx.Err()
	}
}

func logSlowRefresh(key string) {
	zap.L().Warn("metadata refresh is slow; serving stale cache while it continues", zap.String("key", key))
}

// discardSupersededWrite runs while the caller holds the key mutation gate,
// for a write that lost the generation race. If the publish hook refused it,
// it made nothing visible and the row and object under key belong to someone
// else; if it was superseded after its own publish, the gate it has held
// since then means they are its own. Either way they are deleted only to
// retry an invalidation that has not yet removed what it revoked (for a write
// published under the gate, that is the write itself); once a newer write
// has committed, or either half of the invalidation's delete succeeded, they
// are left alone. That matches how invalidation defines cleanupSafe: after a
// successful row delete, an object whose delete failed stays in storage until
// a newer fill replaces it, but reads go through the row, so it is leaked
// space, never served.
func (m *Manager) discardSupersededWrite(ctx context.Context, key string) error {
	if !m.invalidations.cleanupPending(key) {
		return nil
	}
	deleteResult := m.db.WithContext(ctx).Where("key = ?", key).Delete(&db.CacheEntry{})
	var dbErr error
	if deleteResult.Error != nil {
		dbErr = fmt.Errorf("delete superseded cache metadata: %w", deleteResult.Error)
	}
	var storageErr error
	if err := m.storage.Delete(ctx, key); err != nil {
		storageErr = fmt.Errorf("delete superseded cache object: %w", err)
	}
	if dbErr == nil || storageErr == nil {
		m.invalidations.markCleanupSafe(key)
	}
	return errors.Join(dbErr, storageErr)
}

func refreshMetadataUpdateError(update *gorm.DB, operation string) error {
	if update.Error != nil {
		return fmt.Errorf("%s: %w", operation, update.Error)
	}
	if update.RowsAffected == 0 {
		return fmt.Errorf("%s: %w", operation, errCacheEntryRemovedDuringRefresh)
	}
	return nil
}

// serveStale returns a stale cached version when upstream is unavailable.
func (m *Manager) serveStale(ctx context.Context, key string, adapterType string) (*GetResult, error) {
	unlock, lockErr := m.lockSnapshot(ctx, key)
	if lockErr != nil {
		return nil, lockErr
	}
	defer unlock()

	if !m.invalidations.readable(key) {
		return nil, fmt.Errorf("stale cache for %s was authoritatively invalidated", key)
	}
	var entry db.CacheEntry
	if err := m.db.WithContext(ctx).Where("key = ?", key).First(&entry).Error; err != nil {
		return nil, fmt.Errorf("no stale cache for %s", key)
	}

	if !m.invalidations.readable(key) {
		return nil, fmt.Errorf("stale cache for %s was authoritatively invalidated", key)
	}
	reader, size, err := m.storage.Get(ctx, entry.StoragePath)
	if err != nil {
		return nil, fmt.Errorf("stale cache read failed: %w", err)
	}

	m.recordHit(entry.ID, time.Now())

	m.publishEvent(key, adapterType, entry.PackageName, true, 0)

	return &GetResult{
		Reader:      m.verifiedHitReader(entry, reader),
		ContentType: entry.ContentType,
		Size:        size,
		Hit:         true,
		Headers:     decodeStoredResponseMetadata(entry.ResponseHeaders, entry.ETag, entry.LastModified),
	}, nil
}
