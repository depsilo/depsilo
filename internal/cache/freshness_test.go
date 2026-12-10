package cache

import (
	"bytes"
	"context"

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
	if headers := ConditionalHeaders(withStoredValidators(context.Background(), `"v1"`, "")); headers["If-None-Match"] != `"v1"` || len(headers) != 1 {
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
