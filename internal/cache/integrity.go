package cache

import (
	"context"
	"errors"
	"fmt"
	"io"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/db"
	"depsilo/internal/digest"
)

// IntegrityMismatch describes bytes that did not match a digest declared for
// them. Upstream is empty for a stored object.
type IntegrityMismatch struct {
	Key         string
	AdapterType string
	// Package and Version name the artifact; either is empty when unknown.
	Package   string
	Version   string
	Upstream  string
	Source    digest.Source
	Algorithm digest.Algorithm
	Want      string
	Got       string
}

// IntegrityRecorder receives integrity mismatches for events, webhooks and
// metrics. Implementations deduplicate and must not block.
type IntegrityRecorder interface {
	RecordIntegrityMismatch(ctx context.Context, mismatch IntegrityMismatch)
}

// IntegrityError is the cause a fill gives its storage writer when the
// streamed bytes failed a declared digest. Storage discards the staged object,
// no row is written, and ordinary followers pass through to the Upstream; the
// leader's own stream is delivered unchanged.
type IntegrityError struct {
	IntegrityMismatch
}

func (e *IntegrityError) Error() string {
	return fmt.Sprintf("cache entry %s does not match its %s %s digest: want %s, got %s",
		e.Key, e.Source, e.Algorithm, e.Want, e.Got)
}

func (m *Manager) recordIntegrityMismatch(ctx context.Context, mismatch IntegrityMismatch) {
	zap.L().Warn("cache integrity mismatch",
		zap.String("key", mismatch.Key),
		zap.String("adapter_type", mismatch.AdapterType),
		zap.String("upstream", mismatch.Upstream),
		zap.String("source", string(mismatch.Source)),
		zap.String("algorithm", string(mismatch.Algorithm)),
		zap.String("want", mismatch.Want),
		zap.String("got", mismatch.Got),
	)
	if recorder := m.integrityRecorder(); recorder != nil {
		recorder.RecordIntegrityMismatch(ctx, mismatch)
	}
}

// verifiedHitReader serves a stored object through a SHA-256 check against
// the hash recorded when it was written. The last 32 KiB are released only
// once the digest matches, so a corrupt object ends short of its
// Content-Length; the entry is then invalidated, if it is still the one that
// was read, and the next request refills it.
func (m *Manager) verifiedHitReader(entry db.CacheEntry, reader io.ReadCloser) io.ReadCloser {
	if entry.ContentSHA256 == "" {
		return reader
	}
	return digest.NewVerifyingReader(reader, entry.ContentSHA256, digest.DefaultHoldback, func() {
		mismatch := IntegrityMismatch{
			Key: entry.Key, AdapterType: entry.AdapterType,
			Package: entry.PackageName, Version: packagekey.ExtractVersion(entry.AdapterType, entry.Key),
			Source:    digest.SourceStored,
			Algorithm: digest.SHA256, Want: entry.ContentSHA256, Got: "different content",
		}
		m.goOwned(func(ctx context.Context) {
			m.recordIntegrityMismatch(ctx, mismatch)
			if err := m.invalidateCorrupt(ctx, entry.Key, entry.ID, entry.ContentSHA256); err != nil {
				zap.L().Warn("failed to invalidate a corrupt cache object", zap.String("key", entry.Key), zap.Error(err))
			}
		})
	})
}

// invalidateCorrupt deletes a stored object and its row after a read found
// them corrupt, but only while the row is still the one that was read: a
// newer fill under the same key is left alone. It follows the same
// invalidation generation protocol as an authoritative invalidation, so no
// concurrent reader is handed the corrupt object meanwhile.
func (m *Manager) invalidateCorrupt(ctx context.Context, key string, id uint, contentSHA256 string) error {
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), m.invalidationTimeout)
	defer cancel()
	unlock, err := m.lockMutation(cleanupCtx, key)
	if err != nil {
		return err
	}
	defer unlock()
	var current db.CacheEntry
	if err := m.db.WithContext(cleanupCtx).Select("id", "content_sha256", "storage_path").
		Where("key = ?", key).First(&current).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		return fmt.Errorf("re-read corrupt cache entry: %w", err)
	}
	if current.ID != id || current.ContentSHA256 != contentSHA256 {
		return nil
	}
	generation := m.invalidations.beginInvalidation(key)
	cleanupSafe := false
	defer func() { m.invalidations.finishInvalidation(key, generation, cleanupSafe) }()
	deleteResult := m.db.WithContext(cleanupCtx).Where("id = ? AND key = ?", id, key).Delete(&db.CacheEntry{})
	storagePath := current.StoragePath
	if storagePath == "" {
		storagePath = key
	}
	storageErr := m.storage.Delete(cleanupCtx, storagePath)
	cleanupSafe = deleteResult.Error == nil || storageErr == nil
	return errors.Join(deleteResult.Error, storageErr)
}

// storageSizeMatches reports whether a stored object has the size its row
// records. Only a row that recorded its content digest was written by a
// verified fill; any other row, and an unknown size, is taken as it is.
func storageSizeMatches(entry db.CacheEntry, size int64) bool {
	return entry.ContentSHA256 == "" || entry.Size < 0 || size < 0 || entry.Size == size
}

// invalidateSizeMismatch removes an object whose stored size disagrees with
// its row before the read that found it refills the key.
func (m *Manager) invalidateSizeMismatch(entry db.CacheEntry, size int64) {
	zap.L().Warn("cache object size differs from its metadata; refilling",
		zap.String("key", entry.Key),
		zap.Int64("recorded_size", entry.Size),
		zap.Int64("stored_size", size),
	)
	ctx, cancel := context.WithTimeout(m.lifecycleCtx, m.invalidationTimeout)
	defer cancel()
	if err := m.invalidateCorrupt(ctx, entry.Key, entry.ID, entry.ContentSHA256); err != nil {
		zap.L().Warn("failed to invalidate a truncated cache object", zap.String("key", entry.Key), zap.Error(err))
	}
}
