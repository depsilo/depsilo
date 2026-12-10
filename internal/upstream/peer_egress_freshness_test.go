package upstream

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"depsilo/internal/cascade"
	"depsilo/internal/digest"
)

// An artifact travels without a TTL, because the parent keeps it without
// expiry; its digests and a purge's revalidation request travel along.
func TestPeerTransportSendsArtifactsWithoutTTLAndWithDigests(t *testing.T) {
	requests := make(chan http.Header, 1)
	peerServer := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		requests <- request.Header.Clone()
		writer.WriteHeader(http.StatusOK)
	}))
	defer peerServer.Close()

	client, _ := newPeerForServer(t, peerServer, nil)
	sha, _ := digest.ParseHex(digest.SHA256, strings.Repeat("a", 64))
	blob := digest.Digest{Algorithm: digest.GitBlobSHA1, Hex: strings.Repeat("b", 40), Size: 3}
	ctx := cascade.WithFetchTTL(context.Background(), time.Hour)
	ctx = cascade.WithFetchKind(ctx, cascade.KindArtifact)
	ctx = cascade.WithFetchDigests(ctx, []digest.Digest{sha, blob})
	ctx = cascade.WithRevalidate(ctx)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz", nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	response.Body.Close()

	headers := <-requests
	if headers.Get(cascade.HeaderKind) != cascade.KindArtifact || headers.Get(cascade.HeaderTTL) != "" {
		t.Fatalf("kind/ttl = %q/%q, want artifact without a TTL", headers.Get(cascade.HeaderKind), headers.Get(cascade.HeaderTTL))
	}
	if headers.Get(cascade.HeaderDigest) != "sha256="+sha.Hex {
		t.Fatalf("digest header = %q, want the SHA-256 only", headers.Get(cascade.HeaderDigest))
	}
	if headers.Get("Cache-Control") != "no-cache" {
		t.Fatalf("Cache-Control = %q, want no-cache after a purge", headers.Get("Cache-Control"))
	}
}
