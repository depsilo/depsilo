// Package tamper keeps the first-seen SHA-256 of each immutable artifact
// (DIRECTION T1) and records integrity mismatches. Depsilo fetches an
// immutable artifact only when it is not cached, so a refill after eviction
// or a purge is where a changed artifact shows up: an alerting key raises one
// tamper alert per new hash, while a rebuildable one (a Composer archive, a
// CRAN binary, a Maven checksum file) follows its bytes silently. Alerts never
// refuse bytes; an operator blocks a version with a package rule. The cache
// Manager calls Observe after every committed fill and RecordIntegrityMismatch
// when bytes fail a declared digest; this package owns the rows, the
// quarantine events and the alert hooks.
package tamper

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"go.uber.org/zap"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/cache"
	"depsilo/internal/db"
	"depsilo/internal/quarantine"
)

// OnTamperFn is the optional alert hook, fired once per new differing hash.
// Wired to the webhook notifier in server.go. Must not block (fire-and-forget);
// a panic is recovered so a misbehaving channel can't break a cache fill.
type OnTamperFn func(ev db.QuarantineEvent)

// OnIntegrityFn is the optional hook fired for an integrity mismatch that was
// not already reported within the deduplication window.
type OnIntegrityFn func(ev db.QuarantineEvent, mismatch cache.IntegrityMismatch)

// Options configures a Recorder.
type Options struct {
	// Baselines enables the first-seen hash ledger and tamper alerts
	// (supply_chain.tamper_detection.enabled). Integrity mismatches are
	// recorded either way.
	Baselines bool
}

const (
	integrityDedupWindow   = time.Hour
	integrityDedupCapacity = 4096
)

type integrityKey struct {
	key      string
	upstream string
	source   string
}

type Recorder struct {
	db          *gorm.DB
	now         func() time.Time
	baselines   bool
	onTamper    OnTamperFn
	onIntegrity OnIntegrityFn

	integrityMu   sync.Mutex
	integritySeen map[integrityKey]time.Time
}

func NewRecorder(database *gorm.DB, options Options) *Recorder {
	return &Recorder{
		db:            database,
		now:           func() time.Time { return time.Now().UTC() },
		baselines:     options.Baselines,
		integritySeen: make(map[integrityKey]time.Time),
	}
}

func (r *Recorder) SetOnTamper(fn OnTamperFn) { r.onTamper = fn }

func (r *Recorder) SetOnIntegrity(fn OnIntegrityFn) { r.onIntegrity = fn }

// Observe compares a freshly stored artifact with its baseline. Each write is
// one short statement, so the ledger never holds a long write transaction.
//   - No record: the hash becomes the first-seen baseline.
//   - Same hash: the record is confirmed (verify_count, last_verified_at).
//   - Different hash, BaselineTrack: the record follows the new bytes.
//   - Different hash, BaselineAlert: the first-seen hash stays the baseline;
//     a hash not already reported raises one tamper_detected event.
//
// A record takes the package and version known now, which the SBOM matches it
// by; a fetch that knows neither leaves them as they were.
func (r *Recorder) Observe(ctx context.Context, observation cache.Observation) {
	if !r.baselines || observation.Mode == packagekey.BaselineNone || observation.SHA256 == "" {
		return
	}
	var rec db.TamperRecord
	err := r.db.WithContext(ctx).First(&rec, "key = ?", observation.Key).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		r.createBaseline(ctx, observation)
		return
	}
	if err != nil {
		// A DB hiccup must not turn a clean fetch into a false alarm.
		zap.L().Warn("tamper: baseline lookup", zap.String("key", observation.Key), zap.Error(err))
		return
	}
	now := r.now()
	if observation.Package != "" && (observation.Package != rec.Package || observation.Version != rec.Version) {
		r.update(ctx, rec.Key, map[string]interface{}{"package": observation.Package, "version": observation.Version})
	}
	switch {
	case rec.SHA256 == observation.SHA256:
		r.update(ctx, rec.Key, map[string]interface{}{
			"last_verified_at": now,
			"verify_count":     gorm.Expr("verify_count + 1"),
		})
	case observation.Mode == packagekey.BaselineTrack:
		r.update(ctx, rec.Key, map[string]interface{}{
			"sha256":           observation.SHA256,
			"size":             observation.Size,
			"last_verified_at": now,
		})
	case rec.DivergedSHA256 == observation.SHA256:
		// Already reported: a refill after a deliberate purge fetches the
		// same changed bytes again.
	default:
		r.update(ctx, rec.Key, map[string]interface{}{
			"diverged_sha256": observation.SHA256,
			"diverged_at":     now,
		})
		r.alert(ctx, rec, observation, now)
	}
}

func (r *Recorder) createBaseline(ctx context.Context, observation cache.Observation) {
	now := r.now()
	rec := db.TamperRecord{
		Key: observation.Key, Ecosystem: observation.Ecosystem, Package: observation.Package,
		Version: observation.Version, SHA256: observation.SHA256, Size: observation.Size,
		FirstSeenAt: now, LastVerifiedAt: now,
	}
	if err := r.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(&rec).Error; err != nil {
		zap.L().Warn("tamper: baseline create", zap.String("key", observation.Key), zap.Error(err))
	}
}

func (r *Recorder) update(ctx context.Context, key string, values map[string]interface{}) {
	if err := r.db.WithContext(ctx).Model(&db.TamperRecord{}).Where("key = ?", key).Updates(values).Error; err != nil {
		zap.L().Warn("tamper: record update", zap.String("key", key), zap.Error(err))
	}
}

func (r *Recorder) alert(ctx context.Context, rec db.TamperRecord, observation cache.Observation, now time.Time) {
	declared := "have no declared digest"
	if observation.DeclaredMatch {
		declared = "match the digest current metadata declares"
	}
	reason := fmt.Sprintf(
		"%s@%s (%s) refetched after eviction or purge: first-seen sha256 %s, now %s; the new bytes are served and cached; they %s; block the version with a package rule to refuse it",
		observation.Package, observation.Version, observation.Ecosystem, short(rec.SHA256), short(observation.SHA256), declared,
	)
	ev := db.QuarantineEvent{
		Ecosystem: observation.Ecosystem, Package: observation.Package, Version: observation.Version,
		Action: quarantine.ActionTamperDetected, Reason: reason, CreatedAt: now,
	}
	if err := r.db.WithContext(ctx).Create(&ev).Error; err != nil {
		zap.L().Warn("tamper: event create", zap.Error(err))
	}
	if r.onTamper != nil {
		func() {
			defer func() {
				if p := recover(); p != nil {
					zap.L().Error("tamper: OnTamper hook panicked", zap.Any("recover", p))
				}
			}()
			r.onTamper(ev)
		}()
	}
}

// RecordIntegrityMismatch writes an integrity_mismatch event and fires the
// integrity hook, at most once per key, Upstream and source within an hour:
// a mirror serving bad bytes for a popular file would otherwise report every
// request.
func (r *Recorder) RecordIntegrityMismatch(ctx context.Context, mismatch cache.IntegrityMismatch) {
	if !r.firstIntegrityReport(mismatch) {
		return
	}
	upstream := mismatch.Upstream
	if upstream == "" {
		upstream = "storage"
	}
	reason := fmt.Sprintf(
		"%s from %s did not match its %s %s digest: want %s, got %s; the bytes were not cached",
		mismatch.Key, upstream, mismatch.Source, mismatch.Algorithm, short(mismatch.Want), short(mismatch.Got),
	)
	ev := db.QuarantineEvent{
		Ecosystem: mismatch.AdapterType, Package: mismatch.Package, Version: mismatch.Version,
		Action: quarantine.ActionIntegrityMismatch, Reason: reason, CreatedAt: r.now(),
	}
	if err := r.db.WithContext(ctx).Create(&ev).Error; err != nil {
		zap.L().Warn("integrity: event create", zap.Error(err))
	}
	if r.onIntegrity != nil {
		func() {
			defer func() {
				if p := recover(); p != nil {
					zap.L().Error("integrity: OnIntegrity hook panicked", zap.Any("recover", p))
				}
			}()
			r.onIntegrity(ev, mismatch)
		}()
	}
}

// firstIntegrityReport reports whether a mismatch was not already reported
// within the deduplication window, and remembers it. The memory is bounded:
// expired reports are dropped first, then the whole table if it is still full.
func (r *Recorder) firstIntegrityReport(mismatch cache.IntegrityMismatch) bool {
	key := integrityKey{key: mismatch.Key, upstream: mismatch.Upstream, source: string(mismatch.Source)}
	now := r.now()
	r.integrityMu.Lock()
	defer r.integrityMu.Unlock()
	if seen, ok := r.integritySeen[key]; ok && now.Sub(seen) < integrityDedupWindow {
		return false
	}
	if len(r.integritySeen) >= integrityDedupCapacity {
		for candidate, seen := range r.integritySeen {
			if now.Sub(seen) >= integrityDedupWindow {
				delete(r.integritySeen, candidate)
			}
		}
		if len(r.integritySeen) >= integrityDedupCapacity {
			r.integritySeen = make(map[integrityKey]time.Time)
		}
	}
	r.integritySeen[key] = now
	return true
}

func short(h string) string {
	if len(h) > 12 {
		return h[:12]
	}
	return h
}
