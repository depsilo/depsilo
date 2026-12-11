package cache

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"depsilo/internal/db"
)

func cacheRow(t *testing.T, m *Manager, key string) db.CacheEntry {
	t.Helper()
	var entry db.CacheEntry
	if err := m.db.Where("key = ?", key).First(&entry).Error; err != nil {
		t.Fatalf("cache row %s: %v", key, err)
	}
	return entry
}

// An immutable entry is filled once and never contacts the Upstream again:
// it stores no expiry and records the SHA-256 it was written with.
func TestManagerImmutableEntryIsFetchedOnce(t *testing.T) {
	m := freshTestManager(t)
	const key = "pypi/files/demo-1.0.0-py3-none-any.whl"
	var fetches atomic.Int32
	fetch := func(context.Context) (io.ReadCloser, string, int64, string, error) {
		fetches.Add(1)
		return io.NopCloser(bytes.NewReader([]byte("wheel"))), "application/zip", 5, "mock", nil
	}
	if got := getBytes(t, m, key, fetch); string(got) != "wheel" {
		t.Fatalf("first fill = %q", got)
	}
	waitForNoInflight(t, m)
	entry := cacheRow(t, m, key)
	if entry.ExpiresAt != nil {
		t.Fatalf("immutable entry stores expiry %v, want none", entry.ExpiresAt)
	}
	if entry.ContentSHA256 != sha256Hex("wheel") || entry.CacheKind != db.CacheKindArtifact {
		t.Fatalf("immutable row = sha %q kind %q", entry.ContentSHA256, entry.CacheKind)
	}
	for range 3 {
		if got := getBytes(t, m, key, fetch); string(got) != "wheel" {
			t.Fatalf("hit = %q", got)
		}
	}
	if fetches.Load() != 1 {
		t.Fatalf("upstream fetches = %d, want 1", fetches.Load())
	}
}

// A revalidating entry expires after the metadata TTL and is refreshed with
// the validators it was stored with; a 304 keeps the bytes and extends it.
func TestManagerRevalidationSendsStoredValidatorsAndA304ExtendsTheEntry(t *testing.T) {
	m := NewManager(newMemStorage(), openStreamTestDB(t), NewEventBus(), Options{MetadataTTL: time.Hour})
	t.Cleanup(func() { closeTestManager(t, m) })
	const key = "pypi/simple/demo/index.html"
	seedStaleMetadata(t, m, key, "index-v1", `"v1"`, "Mon, 07 Dec 2026 00:00:00 GMT")

	var sent struct{ etag, lastModified string }
	result, err := m.Get(context.Background(), key, "pypi", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		etag, lastModified, ok := StoredValidators(ctx)
		if !ok {
			t.Error("revalidation carried no stored validators")
		}
		sent.etag, sent.lastModified = etag, lastModified
		return nil, "", 0, "mock", ErrNotModified
	})
	if got := readResult(t, result, err); string(got) != "index-v1" || !result.Hit {
		t.Fatalf("304 revalidation = %q hit=%v, want the cached copy", got, result.Hit)
	}
	if sent.etag != `"v1"` || sent.lastModified != "Mon, 07 Dec 2026 00:00:00 GMT" {
		t.Fatalf("validators sent = %+v", sent)
	}
	entry := cacheRow(t, m, key)
	if entry.ExpiresAt == nil || time.Until(*entry.ExpiresAt) < 50*time.Minute {
		t.Fatalf("304 did not extend the entry by the metadata TTL: expires %v", entry.ExpiresAt)
	}
	// Fresh again: the next request does not contact the Upstream.
	if got := getBytes(t, m, key, unexpectedFetch); string(got) != "index-v1" {
		t.Fatalf("fresh hit = %q", got)
	}
}

// A 304 that arrives after the requester was served the stale copy still
// extends the entry.
func TestManagerLateNotModifiedStillExtendsTheEntry(t *testing.T) {
	m := NewManager(newMemStorage(), openStreamTestDB(t), NewEventBus(), Options{MetadataTTL: time.Hour})
	m.staleRefreshBudget = 20 * time.Millisecond
	t.Cleanup(func() { closeTestManager(t, m) })
	const key = "pypi/simple/slow/index.html"
	seedStaleMetadata(t, m, key, "index-v1", `"v1"`, "")

	release := make(chan struct{})
	result, err := m.Get(context.Background(), key, "pypi", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		select {
		case <-release:
		case <-ctx.Done():
			return nil, "", 0, "", ctx.Err()
		}
		return nil, "", 0, "mock", ErrNotModified
	})
	if got := readResult(t, result, err); string(got) != "index-v1" {
		t.Fatalf("slow revalidation = %q, want the stale copy within the budget", got)
	}
	close(release)
	waitForNoInflight(t, m)
	entry := cacheRow(t, m, key)
	if entry.ExpiresAt == nil || time.Until(*entry.ExpiresAt) < 50*time.Minute {
		t.Fatalf("a late 304 did not extend the entry: expires %v", entry.ExpiresAt)
	}
}

// An operator-forced refresh skips the snapshot read but still sends the
// stored validators.
func TestManagerForcedRefreshSendsStoredValidators(t *testing.T) {
	m := freshTestManager(t)
	const key = "pypi/simple/forced/index.html"
	seedStaleMetadata(t, m, key, "index-v1", `"v1"`, "")
	ctx, tracker := WithTrackedForceRefresh(context.Background())
	var sent string
	result, err := m.Get(ctx, key, "pypi", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		sent, _, _ = StoredValidators(ctx)
		return nil, "", 0, "mock", ErrNotModified
	})
	if got := readResult(t, result, err); string(got) != "index-v1" {
		t.Fatalf("forced 304 = %q", got)
	}
	outcome, err := tracker.Outcome(context.Background())
	if err != nil || !outcome.NotModified {
		t.Fatalf("forced refresh outcome = %+v, %v", outcome, err)
	}
	if sent != `"v1"` {
		t.Fatalf("forced refresh sent If-None-Match %q", sent)
	}
	if headers := ConditionalHeaders(withStoredValidators(context.Background(), storedValidators{etag: `"v1"`})); headers["If-None-Match"] != `"v1"` || len(headers) != 1 {
		t.Fatalf("conditional headers = %v", headers)
	}
	if headers := ConditionalHeaders(context.Background()); headers != nil {
		t.Fatalf("a first fill sent conditional headers %v", headers)
	}
}

func TestManagerStaleWaitBudgetAppliesOnlyToRevalidatingKeys(t *testing.T) {
	m := freshTestManager(t)
	if budget := m.staleWaitBudget(context.Background(), "pypi", "pypi/simple/a/index.html"); budget != defaultStaleRefreshBudget {
		t.Fatalf("metadata budget = %v", budget)
	}
	if budget := m.staleWaitBudget(context.Background(), "pypi", "pypi/files/a-1.0.whl"); budget != 0 {
		t.Fatalf("immutable budget = %v, want none", budget)
	}
}

// A cascade child that purged a package asks its parent to revalidate even
// an immutable copy; the parent's refresh replaces it.
func TestManagerRevalidateHintRefreshesAnImmutableEntry(t *testing.T) {
	m := freshTestManager(t)
	const key = "relay-v1/artifact/" + "0000000000000000000000000000000000000000000000000000000000000000"
	if got := getBytes(t, m, key, constantFetch("old")); string(got) != "old" {
		t.Fatal(string(got))
	}
	waitForNoInflight(t, m)
	result, err := m.Get(WithRevalidate(context.Background()), key, "relay", constantFetch("new"))
	if got := readResult(t, result, err); string(got) != "new" {
		t.Fatalf("revalidated copy = %q, want the refetched bytes", got)
	}
}

// sourcedFetch answers with body prepared for sourceID, as an npm packument
// is prepared for the Upstream that served it.
func sourcedFetch(body, sourceID, etag string) FetchFunc {
	return func(context.Context) (io.ReadCloser, string, int64, string, error) {
		prepared := WithResponseValidators(io.NopCloser(bytes.NewReader([]byte(body))), etag, "")
		return WithSource(prepared, sourceID), "application/json", int64(len(body)), "mock", nil
	}
}

func expireEntry(t *testing.T, m *Manager, key string) {
	t.Helper()
	if err := m.db.Model(&db.CacheEntry{}).Where("key = ?", key).
		Update("expires_at", time.Now().Add(-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
}

// A copy prepared for one source keeps that source with its validators. A
// revalidation offers them to that source only: a 304 from another source,
// or from one whose identity changed, would keep a copy bound to a source
// that may no longer exist.
func TestManagerOffersStoredValidatorsOnlyToTheSourceOfTheCopy(t *testing.T) {
	m := NewManager(newMemStorage(), openStreamTestDB(t), NewEventBus(), Options{MetadataTTL: time.Hour})
	t.Cleanup(func() { closeTestManager(t, m) })
	const key = "pypi/simple/sourced/index.html"
	if got := getBytes(t, m, key, sourcedFetch("from-a", "source-a", `"a1"`)); string(got) != "from-a" {
		t.Fatalf("fill = %q", got)
	}
	waitForNoInflight(t, m)
	if entry := cacheRow(t, m, key); entry.SourceID != "source-a" || entry.ETag != `"a1"` {
		t.Fatalf("stored source = %q, etag = %q", entry.SourceID, entry.ETag)
	}

	expireEntry(t, m, key)
	var toA, toB, unbound map[string]string
	result, err := m.Get(context.Background(), key, "pypi", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		toA, toB, unbound = ConditionalHeadersFor(ctx, "source-a"), ConditionalHeadersFor(ctx, "source-b"), ConditionalHeaders(ctx)
		return nil, "", 0, "mock", ErrNotModified
	})
	if got := readResult(t, result, err); string(got) != "from-a" {
		t.Fatalf("304 revalidation = %q", got)
	}
	if toA["If-None-Match"] != `"a1"` || toB != nil || unbound != nil {
		t.Fatalf("validators offered: to its source %v, to another %v, without a source %v", toA, toB, unbound)
	}
	if entry := cacheRow(t, m, key); entry.SourceID != "source-a" {
		t.Fatalf("a 304 changed the stored source to %q", entry.SourceID)
	}

	// A refill from another source rebinds the copy; one without a source
	// leaves it unbound.
	expireEntry(t, m, key)
	if got := getBytes(t, m, key, sourcedFetch("from-b", "source-b", `"b1"`)); string(got) != "from-b" {
		t.Fatalf("refill = %q", got)
	}
	waitForNoInflight(t, m)
	if entry := cacheRow(t, m, key); entry.SourceID != "source-b" || entry.ETag != `"b1"` {
		t.Fatalf("after the refill: source = %q, etag = %q", entry.SourceID, entry.ETag)
	}
	expireEntry(t, m, key)
	if got := getBytes(t, m, key, constantFetch("unbound")); string(got) != "unbound" {
		t.Fatalf("unbound refill = %q", got)
	}
	waitForNoInflight(t, m)
	if entry := cacheRow(t, m, key); entry.SourceID != "" {
		t.Fatalf("an unbound refill kept source %q", entry.SourceID)
	}
}

// A request that names its current sources refreshes a copy prepared for a
// retired source before it expires, and serves it again only when no
// Upstream answers. An immutable copy is never refreshed for it.
func TestManagerRefreshesACopyWhoseSourceIsRetired(t *testing.T) {
	m := freshTestManager(t)
	const key = "pypi/simple/retired/index.html"
	if got := getBytes(t, m, key, sourcedFetch("from-a", "source-a", `"a1"`)); string(got) != "from-a" {
		t.Fatalf("fill = %q", got)
	}
	waitForNoInflight(t, m)

	current := map[string]bool{"source-b": true}
	checked := WithSourceCheck(context.Background(), func(sourceID string) bool { return current[sourceID] })
	var offered map[string]string
	result, err := m.Get(checked, key, "pypi", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		offered = ConditionalHeadersFor(ctx, "source-b")
		return sourcedFetch("from-b", "source-b", `"b1"`)(ctx)
	})
	if got := readResult(t, result, err); string(got) != "from-b" {
		t.Fatalf("copy of a retired source = %q, want it prepared again", got)
	}
	if offered != nil {
		t.Fatalf("validators of source-a were offered to source-b: %v", offered)
	}
	waitForNoInflight(t, m)

	var fetches atomic.Int32
	counted := func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		fetches.Add(1)
		return nil, "", 0, "", errors.New("no Upstream answers")
	}
	result, err = m.Get(checked, key, "pypi", counted)
	if got := readResult(t, result, err); string(got) != "from-b" || fetches.Load() != 0 {
		t.Fatalf("fresh copy of a current source = %q after %d fetches, want a hit", got, fetches.Load())
	}

	delete(current, "source-b")
	result, err = m.Get(checked, key, "pypi", counted)
	if got := readResult(t, result, err); string(got) != "from-b" || fetches.Load() != 1 {
		t.Fatalf("copy of a retired source with no Upstream answering = %q after %d fetches", got, fetches.Load())
	}

	const artifact = "pypi/files/demo-1.0.0-py3-none-any.whl"
	if got := getBytes(t, m, artifact, sourcedFetch("wheel", "source-a", "")); string(got) != "wheel" {
		t.Fatalf("artifact fill = %q", got)
	}
	waitForNoInflight(t, m)
	result, err = m.Get(checked, artifact, "pypi", counted)
	if got := readResult(t, result, err); string(got) != "wheel" || fetches.Load() != 1 {
		t.Fatalf("immutable copy of a retired source = %q after %d fetches, want a hit", got, fetches.Load())
	}
}

func seedStaleMetadata(t *testing.T, m *Manager, key, body, etag, lastModified string) {
	t.Helper()
	m.storage.(*memStorage).data[key] = []byte(body)
	if err := m.db.Create(&db.CacheEntry{
		Key: key, AdapterType: "pypi", CacheKind: db.CacheKindMetadata, StoragePath: key,
		Size: int64(len(body)), ContentType: "text/html", ETag: etag, LastModified: lastModified,
		ResponseHeaders: encodeResponseMetadata(http.Header{"ETag": {etag}}),
		ExpiresAt:       new(time.Now().Add(-time.Minute)),
	}).Error; err != nil {
		t.Fatal(err)
	}
}

func constantFetch(body string) FetchFunc {
	return func(context.Context) (io.ReadCloser, string, int64, string, error) {
		return io.NopCloser(bytes.NewReader([]byte(body))), "application/octet-stream", int64(len(body)), "mock", nil
	}
}
