package cache

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"depsilo/internal/adapter/packagekey"
)

// fakeRecorder captures the observations the manager hands the tamper
// ledger. Observe runs on the manager's storage goroutine while tests poll
// from the test goroutine, so access is guarded by mu.
type fakeRecorder struct {
	mu           sync.Mutex
	observations []Observation
}

func (f *fakeRecorder) Observe(_ context.Context, observation Observation) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.observations = append(f.observations, observation)
}

func (f *fakeRecorder) observed() []Observation {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]Observation(nil), f.observations...)
}

func newTamperTestManager(t *testing.T) (*Manager, *fakeRecorder) {
	t.Helper()
	m := NewManager(newMemStorage(), openStreamTestDB(t), NewEventBus(), Options{})
	t.Cleanup(func() { closeTestManager(t, m) })
	rec := &fakeRecorder{}
	m.SetTamperRecorder(rec)
	return m, rec
}

// Every committed fill of an alerting artifact reaches the ledger with its
// hash: the first download, and a refill after eviction or purge.
func TestManagerImmutableFillObservesTheBaseline(t *testing.T) {
	m, rec := newTamperTestManager(t)
	const key = "pypi/files/x-1.0.0.tar.gz"
	if got := getBytes(t, m, key, constantFetch("payload-A")); string(got) != "payload-A" {
		t.Fatal(string(got))
	}
	waitFor(t, func() bool { return len(rec.observed()) == 1 })
	got := rec.observed()[0]
	if got.Key != key || got.SHA256 != sha256Hex("payload-A") || got.Mode != packagekey.BaselineAlert || got.Size != 9 || got.DeclaredMatch {
		t.Fatalf("observation = %+v", got)
	}
}

// Metadata, digest-addressed metadata and relayed entries keep no baseline;
// rebuildable artifacts are tracked.
func TestManagerObservesOnlyKeysWithABaseline(t *testing.T) {
	m, rec := newTamperTestManager(t)
	for _, entry := range []struct{ adapterType, key string }{
		{"pypi", "pypi/simple/x/index.html"},
		{"go", "go/sumdb/sum.golang.org/tile/8/0/000"},
		{"relay", "relay-v1/artifact/" + strings.Repeat("0", 64)},
	} {
		result, err := m.Get(context.Background(), entry.key, entry.adapterType, constantFetch("content"))
		_ = readResult(t, result, err)
		waitForNoInflight(t, m)
	}
	if got := rec.observed(); len(got) != 0 {
		t.Fatalf("keys without a baseline were observed: %+v", got)
	}
	result, err := m.Get(context.Background(), "composer/dist/acme/lib/1.0.0/0123.zip", "composer", constantFetch("zip"))
	_ = readResult(t, result, err)
	waitFor(t, func() bool { return len(rec.observed()) == 1 })
	if got := rec.observed()[0]; got.Mode != packagekey.BaselineTrack {
		t.Fatalf("composer dist observation = %+v, want tracked", got)
	}
}

// memStorage is a minimal in-memory Storage double for cache manager tests.
type memStorage struct {
	mu   sync.Mutex
	data map[string][]byte
}

func newMemStorage() *memStorage { return &memStorage{data: map[string][]byte{}} }
func (s *memStorage) Put(_ context.Context, key string, r io.Reader, _ int64, _ string) error {
	b, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.data[key] = b
	s.mu.Unlock()
	return nil
}
func (s *memStorage) Get(_ context.Context, key string) (io.ReadCloser, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.data[key]
	if !ok {
		return nil, 0, fmt.Errorf("not found")
	}
	return io.NopCloser(bytes.NewReader(b)), int64(len(b)), nil
}
func (s *memStorage) Exists(_ context.Context, key string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.data[key]
	return ok, nil
}
func (s *memStorage) Delete(_ context.Context, key string) error {
	s.mu.Lock()
	delete(s.data, key)
	s.mu.Unlock()
	return nil
}
func (s *memStorage) Stat(_ context.Context, key string) (*ObjectMeta, error) {
	return nil, fmt.Errorf("not implemented")
}
func (s *memStorage) List(_ context.Context, prefix string) ([]ObjectMeta, error) { return nil, nil }
func (s *memStorage) TotalSize(_ context.Context) (int64, error)                  { return 0, nil }

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("condition not met within 2s")
}
