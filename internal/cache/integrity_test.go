package cache

import (
	"context"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"strconv"
	"strings"
	"sync"
	"testing"

	"golang.org/x/crypto/blake2b"

	"depsilo/internal/db"
	"depsilo/internal/digest"
)

func sha256Hex(content string) string {
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])
}

type integrityEvents struct {
	mu         sync.Mutex
	mismatches []IntegrityMismatch
}

func (r *integrityEvents) RecordIntegrityMismatch(_ context.Context, mismatch IntegrityMismatch) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.mismatches = append(r.mismatches, mismatch)
}

func (r *integrityEvents) recorded() []IntegrityMismatch {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]IntegrityMismatch(nil), r.mismatches...)
}

func newIntegrityTestManager(t *testing.T) (*Manager, *integrityEvents) {
	t.Helper()
	m := freshTestManager(t)
	events := &integrityEvents{}
	m.SetIntegrityRecorder(events)
	return m, events
}

func requireNoEntry(t *testing.T, m *Manager, key string) {
	t.Helper()
	var rows int64
	if err := m.db.Model(&db.CacheEntry{}).Where("key = ?", key).Count(&rows).Error; err != nil {
		t.Fatal(err)
	}
	exists, err := m.storage.Exists(context.Background(), key)
	if err != nil {
		t.Fatal(err)
	}
	if rows != 0 || exists {
		t.Fatalf("%s was cached: rows=%d object=%v", key, rows, exists)
	}
}

const (
	goodContent = "the bytes the protocol declared"
	badContent  = "bytes a mirror served instead!!"
)

// integrityCase fills a key whose declared digest names goodContent while the
// Upstream serves badContent.
type integrityCase struct {
	name        string
	adapterType string
	key         string
	source      digest.Source
	algorithm   digest.Algorithm
	ctx         func(context.Context) context.Context
	body        func(io.ReadCloser) io.ReadCloser
}

func integrityCases() []integrityCase {
	blake := blake2b.Sum256([]byte(goodContent))
	blakeHex := hex.EncodeToString(blake[:])
	sri := sha512.Sum512([]byte(goodContent))
	blob := sha1.Sum([]byte("blob " + strconv.Itoa(len(goodContent)) + "\x00" + goodContent))
	identity := func(ctx context.Context) context.Context { return ctx }
	passBody := func(body io.ReadCloser) io.ReadCloser { return body }
	return []integrityCase{
		{
			name: "docker sha256 address", adapterType: "docker",
			key:    "docker/hub/blobs/sha256__" + sha256Hex(goodContent),
			source: digest.SourceAddress, algorithm: digest.SHA256, ctx: identity, body: passBody,
		},
		{
			name: "npm sha512 integrity", adapterType: "npm",
			key:    "npm-exact-v1/demo/-/__depsilo_tarball_v1/objects/" + sha256Hex("claims") + "/demo-1.0.0.tgz",
			source: digest.SourceMetadata, algorithm: digest.SHA512,
			ctx: func(ctx context.Context) context.Context {
				return WithExpectation(ctx, digest.ParseSRI("sha512-"+base64.StdEncoding.EncodeToString(sri[:]))...)
			},
			body: passBody,
		},
		{
			name: "pypi blake2b path", adapterType: "pypi",
			key:    "pypi/files/packages/" + blakeHex[:2] + "/" + blakeHex[2:4] + "/" + blakeHex[4:] + "/demo-1.0-py3-none-any.whl",
			source: digest.SourceAddress, algorithm: digest.BLAKE2b256, ctx: identity, body: passBody,
		},
		{
			name: "hugging face git blob", adapterType: "huggingface",
			key:    "huggingface/gpt2/resolve/" + strings.Repeat("a", 40) + "/config.json",
			source: digest.SourceResponse, algorithm: digest.GitBlobSHA1, ctx: identity,
			body: func(body io.ReadCloser) io.ReadCloser {
				return WithResponseDigests(body, digest.ParseLinkedEtag(`"`+hex.EncodeToString(blob[:])+`"`, int64(len(goodContent)))...)
			},
		},
	}
}

// A download that does not match a declared digest reaches its client
// unchanged, because the native client verifies the digest itself, but it is
// never cached.
func TestManagerFillMismatchIsDeliveredButNeverCached(t *testing.T) {
	for _, test := range integrityCases() {
		t.Run(test.name, func(t *testing.T) {
			m, events := newIntegrityTestManager(t)
			result, err := m.Get(test.ctx(context.Background()), test.key, test.adapterType,
				func(context.Context) (io.ReadCloser, string, int64, string, error) {
					return test.body(io.NopCloser(strings.NewReader(badContent))), "application/octet-stream", int64(len(badContent)), "mirror", nil
				})
			if got := readResult(t, result, err); string(got) != badContent {
				t.Fatalf("leader received %q, want the full download", got)
			}
			waitForNoInflight(t, m)
			requireNoEntry(t, m, test.key)
			recorded := events.recorded()
			if len(recorded) != 1 || recorded[0].Key != test.key || recorded[0].Upstream != "mirror" ||
				recorded[0].Source != test.source || recorded[0].Algorithm != test.algorithm {
				t.Fatalf("integrity events = %+v", recorded)
			}
		})
	}
}

func TestManagerFillMatchCommitsTheContentDigest(t *testing.T) {
	for _, test := range integrityCases() {
		t.Run(test.name, func(t *testing.T) {
			m, events := newIntegrityTestManager(t)
			result, err := m.Get(test.ctx(context.Background()), test.key, test.adapterType,
				func(context.Context) (io.ReadCloser, string, int64, string, error) {
					return test.body(io.NopCloser(strings.NewReader(goodContent))), "application/octet-stream", int64(len(goodContent)), "mirror", nil
				})
			if got := readResult(t, result, err); string(got) != goodContent {
				t.Fatalf("leader received %q", got)
			}
			waitForNoInflight(t, m)
			if entry := cacheRow(t, m, test.key); entry.ContentSHA256 != sha256Hex(goodContent) {
				t.Fatalf("content_sha256 = %q", entry.ContentSHA256)
			}
			if recorded := events.recorded(); len(recorded) != 0 {
				t.Fatalf("matching content raised %+v", recorded)
			}
		})
	}
}

// A follower of a mismatching fill passes through to the Upstream, while an
// operation that needs the entry cached, such as Prefetch, gets the error.
func TestManagerIntegrityFailureFollowersPassThroughAndPrefetchFails(t *testing.T) {
	test := integrityCases()[0]
	m, _ := newIntegrityTestManager(t)
	release := make(chan struct{})
	started := make(chan struct{})
	var once sync.Once
	fetch := func(context.Context) (io.ReadCloser, string, int64, string, error) {
		once.Do(func() { close(started) })
		return io.NopCloser(&gatedReader{release: release, content: []byte(badContent)}), "application/octet-stream", int64(len(badContent)), "mirror", nil
	}
	leader, err := m.Get(context.Background(), test.key, test.adapterType, fetch)
	if err != nil {
		t.Fatal(err)
	}
	<-started
	followerDone := make(chan []byte, 1)
	go func() {
		follower, followErr := m.Get(context.Background(), test.key, test.adapterType,
			func(context.Context) (io.ReadCloser, string, int64, string, error) {
				return io.NopCloser(strings.NewReader(badContent)), "application/octet-stream", int64(len(badContent)), "mirror", nil
			})
		followerDone <- readResult(t, follower, followErr)
	}()
	waitFor(t, func() bool {
		m.inflightMu.Lock()
		defer m.inflightMu.Unlock()
		flight := m.inflight[test.key]
		return flight != nil
	})
	close(release)
	if got := readResult(t, leader, nil); string(got) != badContent {
		t.Fatalf("leader = %q", got)
	}
	if got := <-followerDone; string(got) != badContent {
		t.Fatalf("follower = %q, want a pass-through download", got)
	}
	waitForNoInflight(t, m)
	requireNoEntry(t, m, test.key)

	err = m.Prefetch(context.Background(), test.key, test.adapterType,
		func(context.Context) (io.ReadCloser, string, int64, string, error) {
			return io.NopCloser(strings.NewReader(badContent)), "application/octet-stream", int64(len(badContent)), "mirror", nil
		})
	var integrityErr *IntegrityError
	if !errors.As(err, &integrityErr) {
		t.Fatalf("prefetch of mismatching bytes = %v, want an IntegrityError", err)
	}
	requireNoEntry(t, m, test.key)
}

type gatedReader struct {
	release <-chan struct{}
	content []byte
	read    bool
}

func (r *gatedReader) Read(p []byte) (int, error) {
	if r.read {
		return 0, io.EOF
	}
	<-r.release
	r.read = true
	return copy(p, r.content), nil
}

// A request that declares a SHA-256 the stored copy contradicts refills the
// entry instead of serving bytes its client would reject, and never falls
// back to them when the Upstream fails.
func TestManagerDeclaredDigestContradictingTheStoredCopyRefills(t *testing.T) {
	m, _ := newIntegrityTestManager(t)
	const key = "extra:demo/files/_external/sha256/" + "0000000000000000000000000000000000000000000000000000000000000000"
	if got := getBytes(t, m, key, constantFetch("old bytes")); string(got) != "old bytes" {
		t.Fatal(string(got))
	}
	waitForNoInflight(t, m)

	declared, _ := digest.ParseHex(digest.SHA256, sha256Hex("new bytes"))
	ctx := WithExpectedDigests(context.Background(), declared)
	failing := func(context.Context) (io.ReadCloser, string, int64, string, error) {
		return nil, "", 0, "mirror", errors.New("upstream unavailable")
	}
	if result, err := m.Get(ctx, key, "extra:demo", failing); err == nil || result != nil {
		t.Fatalf("contradicted copy with a failing Upstream = %+v, %v; want the error", result, err)
	}
	result, err := m.Get(ctx, key, "extra:demo", constantFetch("new bytes"))
	if got := readResult(t, result, err); string(got) != "new bytes" {
		t.Fatalf("refill = %q", got)
	}
	waitForNoInflight(t, m)
	if entry := cacheRow(t, m, key); entry.ContentSHA256 != sha256Hex("new bytes") {
		t.Fatalf("row after refill = %q", entry.ContentSHA256)
	}
}

// A stored object corrupted to different bytes of the same size ends short of
// its length; the entry is dropped and the next request refills it.
func TestManagerCorruptStoredObjectEndsShortAndIsRefilled(t *testing.T) {
	m, events := newIntegrityTestManager(t)
	const key = "pypi/files/corrupt-1.0.tar.gz"
	content := strings.Repeat("a", 3*digest.DefaultHoldback)
	if got := getBytes(t, m, key, constantFetch(content)); string(got) != content {
		t.Fatal("fill differs")
	}
	waitForNoInflight(t, m)
	storage := m.storage.(*memStorage)
	storage.mu.Lock()
	corrupt := []byte(content)
	corrupt[0] = 'b'
	storage.data[key] = corrupt
	storage.mu.Unlock()

	result, err := m.Get(context.Background(), key, "pypi", unexpectedFetch)
	if err != nil {
		t.Fatal(err)
	}
	got, readErr := io.ReadAll(result.Reader)
	_ = result.Reader.Close()
	if !errors.Is(readErr, digest.ErrChecksumMismatch) || len(got) >= len(content) {
		t.Fatalf("corrupt hit read %d bytes, err %v; want a short read", len(got), readErr)
	}
	waitFor(t, func() bool {
		var rows int64
		_ = m.db.Model(&db.CacheEntry{}).Where("key = ?", key).Count(&rows).Error
		return rows == 0
	})
	if recorded := events.recorded(); len(recorded) != 1 || recorded[0].Source != digest.SourceStored {
		t.Fatalf("integrity events = %+v", recorded)
	}
	if got := getBytes(t, m, key, constantFetch(content)); string(got) != content {
		t.Fatal("refill differs")
	}
}

// A stored object whose size differs from its row is a miss.
func TestManagerTruncatedStoredObjectIsRefilled(t *testing.T) {
	m, _ := newIntegrityTestManager(t)
	const key = "pypi/files/truncated-1.0.tar.gz"
	if got := getBytes(t, m, key, constantFetch("complete")); string(got) != "complete" {
		t.Fatal(string(got))
	}
	waitForNoInflight(t, m)
	storage := m.storage.(*memStorage)
	storage.mu.Lock()
	storage.data[key] = []byte("compl")
	storage.mu.Unlock()
	var refetched bool
	result, err := m.Get(context.Background(), key, "pypi", func(ctx context.Context) (io.ReadCloser, string, int64, string, error) {
		refetched = true
		return constantFetch("complete")(ctx)
	})
	if got := readResult(t, result, err); string(got) != "complete" || !refetched {
		t.Fatalf("truncated object served %q, refetched=%v", got, refetched)
	}
}

// Invalidating a corrupt read never removes a newer row under the same key.
func TestManagerCorruptInvalidationKeepsANewerRow(t *testing.T) {
	m, _ := newIntegrityTestManager(t)
	const key = "pypi/files/replaced-1.0.tar.gz"
	_ = getBytes(t, m, key, constantFetch("first"))
	waitForNoInflight(t, m)
	first := cacheRow(t, m, key)
	if err := m.db.Model(&db.CacheEntry{}).Where("id = ?", first.ID).
		Update("content_sha256", sha256Hex("second")).Error; err != nil {
		t.Fatal(err)
	}
	if err := m.invalidateCorrupt(context.Background(), key, first.ID, first.ContentSHA256); err != nil {
		t.Fatal(err)
	}
	if entry := cacheRow(t, m, key); entry.ID != first.ID {
		t.Fatalf("row replaced unexpectedly: %+v", entry)
	}
	exists, err := m.storage.Exists(context.Background(), key)
	if err != nil || !exists {
		t.Fatalf("object of the newer row removed: exists=%v err=%v", exists, err)
	}
}
