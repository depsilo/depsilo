// Package cache owns the shared package cache: Manager answers a request
// from storage or from one streamed fetch that concurrent requests share,
// and verifies declared digests before it commits; Retention owns every
// deletion; Storage hides the local directory or S3 bucket behind them. It
// knows cache keys, not package protocols.
package cache

import (
	"context"
	"errors"
	"io"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"

	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/cascade"
	"depsilo/internal/db"
	"depsilo/internal/traffic"
)

// countingReader counts the bytes read through it. Storage uses it to size a
// body whose Upstream omitted Content-Length; the content digest is computed
// once at the source, before the stream fans out.
type countingReader struct {
	r io.Reader
	n int64
}

func newCountingReader(r io.Reader) *countingReader {
	return &countingReader{r: r}
}

func (cr *countingReader) Read(p []byte) (int, error) {
	n, err := cr.r.Read(p)
	if n > 0 {
		cr.n += int64(n)
	}
	return n, err
}

func (cr *countingReader) BytesRead() int64 {
	return cr.n
}

// Manager handles cache lookup, singleflight dedup, and storage writes.
// packagekey.Classify decides each key's freshness whenever its row is read:
//   - Immutable entries (version-pinned, content-addressed or commit-pinned)
//     never expire and never contact an Upstream while cached. Only LRU
//     eviction, a flush, a package purge or an Admin delete removes them.
//   - Revalidate entries (mutable metadata) answer until metadataTTL after
//     their last validation. The next request then refreshes synchronously
//     with the stored validators, and a 304 only extends the entry. A request
//     waits at most staleRefreshBudget before it receives the stale copy,
//     and a transient Upstream failure serves the stale copy too.
//   - A miss opens the Upstream and streams bytes to the client AND to
//     storage in parallel. The source hashes every byte against the digests
//     the key, the adapter and the response declare. A mismatch is still
//     delivered, because the native client verifies those digests itself,
//     but it is never committed. If the client disconnects mid-stream the
//     upstream→storage pump keeps running so the cache still fills. The DB
//     entry is committed only after the storage write succeeds.
//   - A hit is read through a SHA-256 check against the hash recorded when
//     the object was written; a corrupt object ends short and is refilled.
type Manager struct {
	transfers       *traffic.Transfers
	storage         Storage
	db              *gorm.DB
	eventBus        *EventBus
	securityScanner SecurityScanner
	metadataTTL     time.Duration

	tamper     TamperRecorder
	integrity  IntegrityRecorder
	background func(BackgroundTraffic)

	inflightMu          sync.Mutex
	inflight            map[string]*inflightFetch
	mutations           *keyMutationGate
	invalidations       *cacheInvalidationRegistry
	invalidationTimeout time.Duration
	// staleRefreshBudget bounds how long an ordinary request waits for a stale
	// metadata entry's refresh before it receives the stale copy.
	staleRefreshBudget time.Duration

	lifecycleCtx    context.Context
	lifecycleCancel context.CancelFunc
	lifecycleMu     sync.Mutex
	lifecycleClosed bool
	lifecycleWG     sync.WaitGroup
	lifecycleDone   chan struct{}

	componentMu sync.RWMutex
	hitUpdates  chan hitCountUpdate
	scanQueue   chan packageScan
	scanMu      sync.Mutex
	scanPending map[string]struct{}

	revalidateMu      sync.Mutex
	revalidateParents map[string]time.Time
}

const (
	hitUpdateQueueSize         = 4096
	hitUpdatePendingLimit      = 1024
	hitUpdateFlushBatchSize    = 256
	hitUpdateFlushInterval     = 50 * time.Millisecond
	hitUpdateRetryInitial      = 100 * time.Millisecond
	hitUpdateRetryMax          = 5 * time.Second
	hitUpdateCloseFlushTimeout = 5 * time.Second
	scanQueueSize              = 256
	scanWorkerCount            = 2
	// defaultMetadataTTL matches the cache.metadata_ttl default.
	defaultMetadataTTL = 5 * time.Minute
)

// Options configures a Manager.
type Options struct {
	// MetadataTTL is how long a revalidated entry answers after its last
	// validation. Zero or less selects the five-minute default.
	MetadataTTL time.Duration
}

// NewManager creates a new cache manager.
func NewManager(storage Storage, database *gorm.DB, eventBus *EventBus, options Options) *Manager {
	if options.MetadataTTL <= 0 {
		options.MetadataTTL = defaultMetadataTTL
	}
	lifecycleCtx, lifecycleCancel := context.WithCancel(context.Background())
	m := &Manager{
		transfers:           traffic.NewTransfers(),
		storage:             storage,
		db:                  database,
		eventBus:            eventBus,
		metadataTTL:         options.MetadataTTL,
		inflight:            make(map[string]*inflightFetch),
		mutations:           newKeyMutationGate(lifecycleCtx),
		invalidations:       newCacheInvalidationRegistry(),
		invalidationTimeout: 10 * time.Second,
		staleRefreshBudget:  defaultStaleRefreshBudget,
		lifecycleCtx:        lifecycleCtx,
		lifecycleCancel:     lifecycleCancel,
		lifecycleDone:       make(chan struct{}),
		hitUpdates:          make(chan hitCountUpdate, hitUpdateQueueSize),
		scanQueue:           make(chan packageScan, scanQueueSize),
		scanPending:         make(map[string]struct{}),
		revalidateParents:   make(map[string]time.Time),
	}
	m.goOwned(m.runHitCountWorker)
	for range scanWorkerCount {
		m.goOwned(m.runScanWorker)
	}
	return m
}

// ErrManagerClosed is returned when an operation would have to start new
// manager-owned work after shutdown has begun.
var ErrManagerClosed = errors.New("cache manager is closed")

// beginOwned reserves manager-owned work without starting a goroutine. It is
// used while a miss opens its upstream synchronously, so Close waits until the
// caller either hands the work off to the pump/store goroutines or releases the
// inflight reservation. Add and the closed check share lifecycleMu, preventing
// an Add/Wait race with Close.
func (m *Manager) beginOwned() (context.Context, func(), bool) {
	m.lifecycleMu.Lock()
	defer m.lifecycleMu.Unlock()
	if m.lifecycleClosed {
		return m.lifecycleCtx, func() {}, false
	}
	m.lifecycleWG.Add(1)
	return m.lifecycleCtx, m.lifecycleWG.Done, true
}

// goOwned starts one or more related manager-owned goroutines atomically. A
// related set (notably the upstream pump and storage writer) is either started
// in full or not started at all, so shutdown cannot strand one end of a pipe.
func (m *Manager) goOwned(tasks ...func(context.Context)) bool {
	if len(tasks) == 0 {
		return true
	}
	m.lifecycleMu.Lock()
	defer m.lifecycleMu.Unlock()
	if m.lifecycleClosed {
		return false
	}
	m.lifecycleWG.Add(len(tasks))
	for _, task := range tasks {
		task := task
		go func() {
			defer m.lifecycleWG.Done()
			task(m.lifecycleCtx)
		}()
	}
	return true
}

// Close rejects new manager-owned work, cancels active work, and waits for all
// work that was admitted before the close boundary. It is safe to call Close
// concurrently or repeatedly. The caller's context bounds only the wait; a
// later Close can continue waiting for the same shutdown.
func (m *Manager) Close(ctx context.Context) error {
	m.lifecycleMu.Lock()
	firstClose := !m.lifecycleClosed
	if firstClose {
		m.lifecycleClosed = true
		// No future Add can pass the closed check after this point, so Wait is
		// safe to begin once lifecycleMu is released.
		go func() {
			m.lifecycleWG.Wait()
			close(m.lifecycleDone)
		}()
	}
	m.lifecycleMu.Unlock()

	// Cancel outside lifecycleMu: cancellation callbacks may promptly finish
	// tasks which in turn attempt a nested goOwned (for example a security
	// scan after a commit).
	m.lifecycleCancel()

	select {
	case <-m.lifecycleDone:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// bindLifecycle creates a context cancelled by either the caller or Manager
// shutdown. It is used by Prefetch, whose fill is explicitly operation-bound.
// The bound context carries no request values: carryRequestValues restores
// the ones a fill needs.
func (m *Manager) bindLifecycle(ctx context.Context) (context.Context, context.CancelFunc) {
	bound, cancel := context.WithCancel(m.lifecycleCtx)
	stopCaller := context.AfterFunc(ctx, cancel)
	return bound, func() {
		stopCaller()
		cancel()
	}
}

// carryRequestValues copies the request values a fill relies on from the
// caller's context onto a context derived from the manager lifecycle: the
// transfer-timeout hints, the cascade chain, the caller's traffic
// attribution and the integrity and freshness hints the adapter attached.
func carryRequestValues(target, source context.Context) context.Context {
	target = WithFetchTimeout(target, fetchTimeoutFrom(source))
	target = WithFetchIdleTimeout(target, fetchIdleTimeoutFrom(source))
	target = cascade.WithChain(target, cascade.ChainFrom(source))
	target = traffic.WithAttribution(target, traffic.AttributionFromContext(source))
	target = withExpectations(target, expectedDigestsFrom(source)...)
	if ttl, ok := metadataTTLFrom(source); ok {
		target = WithMetadataTTL(target, ttl)
	}
	if revalidateRequested(source) {
		target = WithRevalidate(target)
	}
	target = WithSourceCheck(target, sourceCheckFrom(source))
	if name := traffic.TransferName(source); name != "" {
		target = traffic.WithTransferName(target, name)
	}
	return target
}

// MetadataTTL reports how long a revalidated entry answers after its last
// validation. Adapters that lease mutable state of their own, such as a
// Hugging Face ref pin, use the same interval.
func (m *Manager) MetadataTTL() time.Duration { return m.metadataTTL }

// SetTamperRecorder attaches the optional first-seen hash ledger. Pass nil to
// disable baselines and tamper alerts; integrity verification against
// declared digests runs regardless.
func (m *Manager) SetTamperRecorder(r TamperRecorder) {
	m.componentMu.Lock()
	defer m.componentMu.Unlock()
	m.tamper = r
}

func (m *Manager) tamperRecorder() TamperRecorder {
	m.componentMu.RLock()
	defer m.componentMu.RUnlock()
	return m.tamper
}

// SetIntegrityRecorder attaches the sink for integrity mismatches.
func (m *Manager) SetIntegrityRecorder(r IntegrityRecorder) {
	m.componentMu.Lock()
	defer m.componentMu.Unlock()
	m.integrity = r
}

func (m *Manager) integrityRecorder() IntegrityRecorder {
	m.componentMu.RLock()
	defer m.componentMu.RUnlock()
	return m.integrity
}

// class returns the key's freshness class. Classification is evaluated on
// every read and fill and never stored, so a reclassification needs no
// migration.
func class(adapterType, key string) packagekey.Class {
	return packagekey.Classify(adapterType, key)
}

// isMutableMetadata reports whether the key revalidates.
func (m *Manager) isMutableMetadata(adapterType, key string) bool {
	return class(adapterType, key).Freshness == packagekey.Revalidate
}

// relayFetchKind maps the key's class onto the cascade wire kind, so a parent
// cache node keeps an artifact without expiry and revalidates an index.
func relayFetchKind(keyClass packagekey.Class) string {
	if keyClass.Immutable() {
		return cascade.KindArtifact
	}
	return cascade.KindIndex
}

func cacheKindOf(keyClass packagekey.Class) string {
	if keyClass.Metadata {
		return db.CacheKindMetadata
	}
	return db.CacheKindArtifact
}

// revalidationTTL is the validity a refreshed revalidating entry receives:
// a relay index entry carries its child's clamped TTL, everything else the
// configured metadata TTL.
func (m *Manager) revalidationTTL(ctx context.Context) time.Duration {
	if ttl, ok := metadataTTLFrom(ctx); ok {
		return ttl
	}
	return m.metadataTTL
}

// FetchFunc is called on cache miss to fetch data from upstream.
// Implementations should return the chosen upstream's display name as
// `upstreamName` so the access log records which upstream served the miss
// (used by the Admin Access Logs page UPSTREAM column).
type FetchFunc func(ctx context.Context) (body io.ReadCloser, contentType string, size int64, upstreamName string, err error)

var errCacheEntryRemovedDuringRefresh = errors.New("cache entry removed during refresh")
var errCacheWriteSuperseded = errors.New("cache write superseded by authoritative invalidation")

// publishEvent sends a cache event to the SSE bus.
func (m *Manager) publishEvent(key, adapterType string, hit bool, size int64) {
	if m.eventBus == nil {
		return
	}
	parts := strings.Split(key, "/")
	m.eventBus.Publish(CacheEvent{
		Time:        time.Now(),
		PackageName: packagekey.ExtractName(adapterType, key),
		FileName:    parts[len(parts)-1],
		AdapterType: adapterType,
		Hit:         hit,
		Size:        size,
	})
}

// versionFromKey is a best-effort version string for tamper event
// readability. The cache key already encodes the artifact; we only need
// something human-facing, so an empty result is acceptable.
func versionFromKey(adapterType, key string) string {
	if version := packagekey.ExtractVersion(adapterType, key); version != "" {
		return version
	}
	// Not every ecosystem parser can recover a version. Keep the historical
	// filename fallback for those adapters; the cache key remains authoritative.
	if i := strings.LastIndex(key, "/"); i >= 0 {
		return key[i+1:]
	}
	return ""
}

// TransferSnapshots reports bounded, process-local cache-fill activity.
func (m *Manager) TransferSnapshots() []traffic.Transfer { return m.transfers.Snapshot() }
