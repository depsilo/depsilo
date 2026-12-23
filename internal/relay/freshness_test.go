package relay

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"depsilo/internal/cascade"
	"depsilo/internal/db"
)

func serveRelay(t *testing.T, fixture *relayFixture, mutate func(*http.Request)) *httptest.ResponseRecorder {
	t.Helper()
	recorder := httptest.NewRecorder()
	fixture.handler.ServeHTTP(recorder, relayRequest(t, fixture.origin, mutate))
	return recorder
}

func relayRow(t *testing.T, fixture *relayFixture, kind string) db.CacheEntry {
	t.Helper()
	var entry db.CacheEntry
	if err := fixture.handler.DB.Where("key LIKE ?", cacheKeyPrefix+kind+"/%").First(&entry).Error; err != nil {
		t.Fatalf("relay %s row: %v", kind, err)
	}
	return entry
}

// An artifact is immutable for its exact target: the parent keeps it without
// expiry and answers it without the origin, whatever TTL a child sends.
func TestRelayKeepsArtifactsWithoutExpiry(t *testing.T) {
	fixture := newRelayFixture(t, func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(writer, "artifact")
	})
	artifact := func(request *http.Request) {
		request.Header.Del(cascade.HeaderTTL)
	}
	if response := serveRelay(t, fixture, artifact); response.Code != http.StatusOK || response.Body.String() != "artifact" {
		t.Fatalf("fill = %d %q", response.Code, response.Body.String())
	}
	waitForRelayRow(t, fixture, cascade.KindArtifact)
	if entry := relayRow(t, fixture, cascade.KindArtifact); entry.ExpiresAt != nil {
		t.Fatalf("relayed artifact expires at %v, want never", entry.ExpiresAt)
	}
	// A stored expiry from an older build does not make it stale either.
	if err := fixture.handler.DB.Model(&db.CacheEntry{}).Where("key LIKE ?", cacheKeyPrefix+"artifact/%").
		Update("expires_at", time.Now().Add(-time.Hour)).Error; err != nil {
		t.Fatal(err)
	}
	if response := serveRelay(t, fixture, artifact); response.Header().Get(cascade.HeaderCache) != cascade.CacheHit {
		t.Fatalf("second request cache = %q, want HIT", response.Header().Get(cascade.HeaderCache))
	}
	if fixture.hits.Load() != 1 {
		t.Fatalf("origin hits = %d, want 1", fixture.hits.Load())
	}
}

// An index TTL is clamped to the parent's bounds.
func TestRelayClampsIndexTTL(t *testing.T) {
	fixture := newRelayFixture(t, func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(writer, "index")
	})
	response := serveRelay(t, fixture, func(request *http.Request) {
		request.Header.Set(cascade.HeaderKind, cascade.KindIndex)
		request.Header.Set(cascade.HeaderTTL, "1")
	})
	if response.Code != http.StatusOK {
		t.Fatalf("index fill = %d", response.Code)
	}
	waitForRelayRow(t, fixture, cascade.KindIndex)
	entry := relayRow(t, fixture, cascade.KindIndex)
	if entry.ExpiresAt == nil || time.Until(*entry.ExpiresAt) < minRelayTTL-5*time.Second {
		t.Fatalf("index expires at %v, want at least the %v floor", entry.ExpiresAt, minRelayTTL)
	}
}

// The parent verifies its fill against the child's digests, ignores a
// malformed declaration, and refills a stored copy a declared SHA-256
// contradicts.
func TestRelayVerifiesTheChildsDigests(t *testing.T) {
	body := "artifact bytes"
	fixture := newRelayFixture(t, func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(writer, body)
	})
	good := sha256.Sum256([]byte("artifact bytes"))
	other := sha256.Sum256([]byte("republished bytes"))
	declare := func(value string) func(*http.Request) {
		return func(request *http.Request) {
			request.Header.Del(cascade.HeaderTTL)
			request.Header.Set(cascade.HeaderDigest, value)
		}
	}

	// A mismatching declaration: the child still gets the bytes, the parent
	// does not keep them.
	if response := serveRelay(t, fixture, declare("sha256="+hex.EncodeToString(other[:]))); response.Body.String() != body {
		t.Fatalf("mismatching fill delivered %q", response.Body.String())
	}
	time.Sleep(50 * time.Millisecond)
	var rows int64
	if err := fixture.handler.DB.Model(&db.CacheEntry{}).Count(&rows).Error; err != nil || rows != 0 {
		t.Fatalf("mismatching bytes cached: rows=%d err=%v", rows, err)
	}

	// A malformed declaration is ignored; a matching one commits.
	if response := serveRelay(t, fixture, declare("sha256=nonsense")); response.Code != http.StatusOK {
		t.Fatalf("malformed declaration = %d", response.Code)
	}
	waitForRelayRow(t, fixture, cascade.KindArtifact)
	if entry := relayRow(t, fixture, cascade.KindArtifact); entry.ContentSHA256 != hex.EncodeToString(good[:]) {
		t.Fatalf("relayed copy sha = %q", entry.ContentSHA256)
	}
	hitsBefore := fixture.hits.Load()
	if response := serveRelay(t, fixture, declare("sha256="+hex.EncodeToString(good[:]))); response.Header().Get(cascade.HeaderCache) != cascade.CacheHit {
		t.Fatalf("matching declaration on a hit = %q", response.Header().Get(cascade.HeaderCache))
	}
	// A declaration the stored copy contradicts refills it.
	body = "republished bytes"
	if response := serveRelay(t, fixture, declare("sha256="+hex.EncodeToString(other[:]))); response.Body.String() != body || response.Header().Get(cascade.HeaderCache) != cascade.CacheMiss {
		t.Fatalf("contradicted copy = %q (%s)", response.Body.String(), response.Header().Get(cascade.HeaderCache))
	}
	if fixture.hits.Load() != hitsBefore+1 {
		t.Fatalf("origin hits = %d, want one refill", fixture.hits.Load()-hitsBefore)
	}
}

// After a child purge, Cache-Control: no-cache makes the parent revalidate
// even an artifact copy.
func TestRelayRevalidatesOnNoCache(t *testing.T) {
	body := "first"
	fixture := newRelayFixture(t, func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(writer, body)
	})
	artifact := func(request *http.Request) { request.Header.Del(cascade.HeaderTTL) }
	_ = serveRelay(t, fixture, artifact)
	waitForRelayRow(t, fixture, cascade.KindArtifact)
	body = "second"
	response := serveRelay(t, fixture, func(request *http.Request) {
		artifact(request)
		request.Header.Set("Cache-Control", "no-cache")
	})
	if response.Body.String() != "second" || fixture.hits.Load() != 2 {
		t.Fatalf("no-cache response = %q after %d origin hits", response.Body.String(), fixture.hits.Load())
	}
}

// A child whose copy matches what the parent would serve gets a 304.
func TestRelayAnswersAMatchingIfNoneMatchWith304(t *testing.T) {
	fixture := newRelayFixture(t, func(writer http.ResponseWriter, _ *http.Request) {
		writer.Header().Set("ETag", `"v1"`)
		_, _ = io.WriteString(writer, "payload")
	})
	_ = serveRelay(t, fixture, nil)
	waitForRelayRow(t, fixture, cascade.KindArtifact)
	matching := serveRelay(t, fixture, func(request *http.Request) { request.Header.Set("If-None-Match", `"v1"`) })
	if matching.Code != http.StatusNotModified || matching.Body.Len() != 0 {
		t.Fatalf("matching If-None-Match = %d %q", matching.Code, matching.Body.String())
	}
	other := serveRelay(t, fixture, func(request *http.Request) { request.Header.Set("If-None-Match", `"v0", W/"v1"`) })
	if other.Code != http.StatusOK || other.Body.String() != "payload" {
		t.Fatalf("non-matching If-None-Match = %d %q", other.Code, other.Body.String())
	}
	if !strings.Contains(matching.Header().Get("ETag"), "v1") {
		t.Fatalf("304 without the ETag: %v", matching.Header())
	}
}

func waitForRelayRow(t *testing.T, fixture *relayFixture, kind string) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		var count int64
		if err := fixture.handler.DB.Model(&db.CacheEntry{}).Where("key LIKE ?", cacheKeyPrefix+kind+"/%").Count(&count).Error; err != nil {
			t.Fatal(err)
		}
		if count > 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("relay %s entry was not committed", kind)
		}
		time.Sleep(2 * time.Millisecond)
	}
}
