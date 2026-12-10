package npm

import (
	"context"
	"crypto/sha1"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"strings"
	"testing"

	"depsilo/internal/adapter/adaptertest"
	"depsilo/internal/cache"
)

// A tarball is cached only when its bytes match the integrity, or failing
// that the shasum, that the packument published for it.
func TestTarballExpectationComesFromThePackumentClaims(t *testing.T) {
	const content = "tarball bytes"
	sri := sha512.Sum512([]byte(content))
	sum := sha1.Sum([]byte(content))
	for _, test := range []struct {
		name   string
		claims tarballClaims
		served string
		cached bool
	}{
		{name: "integrity matches", claims: tarballClaims{Integrity: "sha512-" + base64.StdEncoding.EncodeToString(sri[:])}, served: content, cached: true},
		{name: "integrity differs", claims: tarballClaims{Integrity: "sha512-" + base64.StdEncoding.EncodeToString(sri[:])}, served: "other bytes", cached: false},
		{name: "shasum without usable integrity", claims: tarballClaims{Integrity: "sha512-test", Shasum: hex.EncodeToString(sum[:])}, served: "other bytes", cached: false},
		{name: "no declaration", claims: tarballClaims{}, served: "other bytes", cached: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			manager, _, _ := adaptertest.NewManager(t)
			key := "npm-exact-v1/demo/-/__depsilo_tarball_v1/objects/" + strings.Repeat("a", 64) + "/demo-1.0.0.tgz"
			// Prefetch waits for the commit, so its result says whether the
			// download was cached.
			err := manager.Prefetch(tarballExpectation(context.Background(), test.claims), key, "npm",
				func(context.Context) (io.ReadCloser, string, int64, string, error) {
					return io.NopCloser(strings.NewReader(test.served)), "application/octet-stream", int64(len(test.served)), "mock", nil
				})
			var integrityErr *cache.IntegrityError
			if cached := err == nil; cached != test.cached || (!test.cached && !errors.As(err, &integrityErr)) {
				t.Fatalf("prefetch = %v, want cached=%v", err, test.cached)
			}
		})
	}
}
