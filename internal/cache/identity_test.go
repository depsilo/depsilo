package cache

import (
	"context"
	"io"
	"strings"
	"testing"

	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/digest"
)

// A fill runs after its request may have ended. The row, the ledger and an
// integrity event still name the artifact as the adapter established it.
func TestManagerFillKeepsTheIdentityTheAdapterEstablished(t *testing.T) {
	m, rec := newTamperTestManager(t)
	events := &integrityEvents{}
	m.SetIntegrityRecorder(events)
	const key = "pypi/files/packages/legacy/scikit-learn-1.3.0.tar.gz"
	ctx := packagekey.WithIdentity(context.Background(), packagekey.Identity{
		Ecosystem: "pypi", Package: "scikit-learn", Version: "1.3.0",
	})

	declared, _ := digest.ParseHex(digest.SHA256, sha256Hex("declared bytes"))
	result, err := m.Get(WithExpectedDigests(ctx, declared), key, "pypi", constantFetch("other bytes"))
	_ = readResult(t, result, err)
	waitFor(t, func() bool { return len(events.recorded()) == 1 })
	if got := events.recorded()[0]; got.Package != "scikit-learn" || got.Version != "1.3.0" {
		t.Errorf("integrity mismatch names (%q, %q)", got.Package, got.Version)
	}
	waitForNoInflight(t, m)

	result, err = m.Get(ctx, key, "pypi", constantFetch("sdist"))
	_ = readResult(t, result, err)
	waitFor(t, func() bool { return len(rec.observed()) == 1 })
	if got := rec.observed()[0]; got.Package != "scikit-learn" || got.Version != "1.3.0" {
		t.Errorf("ledger names (%q, %q)", got.Package, got.Version)
	}
	waitForNoInflight(t, m)
	if entry := cacheRow(t, m, key); entry.PackageName != "scikit-learn" {
		t.Errorf("row names %q", entry.PackageName)
	}
}

// A purge covers a file whose name only the adapter knew, stored or still
// streaming, and an extra index's packages under any PyPI spelling.
func TestInvalidatePackageCoversEstablishedIdentities(t *testing.T) {
	m := freshTestManager(t)
	const stored = "extra:Mock/files/_external/sha256/0a1b"
	const streaming = "extra:Mock/files/_external/sha256/2c3d"
	ctx := packagekey.WithIdentity(context.Background(), packagekey.Identity{
		Ecosystem: "extra:Mock", Package: "typing-extensions", Version: "4.12.2",
	})
	result, err := m.Get(ctx, stored, "extra:Mock", constantFetch("wheel"))
	_ = readResult(t, result, err)
	waitForNoInflight(t, m)

	release := make(chan struct{})
	inflight, err := m.Get(ctx, streaming, "extra:Mock", func(context.Context) (io.ReadCloser, string, int64, string, error) {
		return io.NopCloser(&gatedReader{release: release, content: []byte("wheel")}), "", -1, "mirror", nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// The purge revokes the stream, then waits for the download to finish if
	// the fill already holds the file. Let the download go on after either.
	var purged PackageInvalidationResult
	done := make(chan struct{})
	go func() {
		defer close(done)
		purged, err = m.InvalidatePackage(context.Background(), "extra:Mock", "Typing_Extensions")
	}()
	waitFor(t, func() bool {
		select {
		case <-done:
			return true
		default:
			return !m.invalidations.readable(streaming)
		}
	})
	close(release)
	_, _ = io.Copy(io.Discard, inflight.Reader)
	_ = inflight.Reader.Close()
	<-done
	waitForNoInflight(t, m)
	if err != nil || purged.Entries != 2 {
		t.Fatalf("purge = %+v, %v; want both files (%s)", purged, err, strings.Join(purged.Keys, ", "))
	}
	requireNoEntry(t, m, stored)
	requireNoEntry(t, m, streaming)
}

// A purge takes the names that the cache lists. Conda and Alpine list a
// package without the channel or repository that Package Rules put before it.
func TestInvalidatePackageTakesTheListedName(t *testing.T) {
	m := freshTestManager(t)
	for _, test := range []struct{ adapter, key, name string }{
		{"conda", "conda/conda-forge/linux-64/scikit-learn-1.3.0-py311_0.conda", "scikit-learn"},
		{"alpine", "alpine/v3.23/main/x86_64/curl-8.5.0-r0.apk", "curl"},
	} {
		result, err := m.Get(context.Background(), test.key, test.adapter, constantFetch("bytes"))
		_ = readResult(t, result, err)
		waitForNoInflight(t, m)
		purged, err := m.InvalidatePackage(context.Background(), test.adapter, test.name)
		if err != nil || purged.Entries != 1 {
			t.Errorf("purge %s %s = %+v, %v", test.adapter, test.name, purged, err)
		}
	}
}
