package pypi

import (
	"strings"
	"testing"

	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/digest"
)

// The distribution file's key ends in the SHA-256 its index declared, so the
// cache verifies the download against its own key. The PEP 658 core-metadata
// twin reuses the file's token and never inherits that digest.
func TestExternalFileCarriesItsDeclaredDigestButNotItsMetadataTwin(t *testing.T) {
	sha := strings.Repeat("ef", 32)
	handler := &Handler{adapterID: "extra:demo", artifactSigningKey: testArtifactSigningKey}
	token, err := encodeExternalArtifactToken(testArtifactSigningKey, "extra:demo", externalArtifactClaims{
		Target: "https://files.example/demo-1.0-py3-none-any.whl", SHA256: sha,
	})
	if err != nil {
		t.Fatal(err)
	}

	file, external, err := handler.resolveExternalArtifact("/_external/" + token + "/demo-1.0-py3-none-any.whl")
	if err != nil || !external || file.sha256 != sha {
		t.Fatalf("distribution file = %+v, external %v, err %v", file, external, err)
	}
	key := ExternalFileCacheKey("extra:demo", file.url, file.sha256)
	if !strings.HasSuffix(key, "/"+sha) {
		t.Fatalf("file key = %q, want the declared digest as its last segment", key)
	}
	class := packagekey.Classify("extra:demo", key)
	if len(class.Address) != 1 || class.Address[0] != (digest.Digest{Algorithm: digest.SHA256, Hex: sha}) {
		t.Fatalf("file key class = %+v, want the declared digest as its address", class)
	}

	twin, _, err := handler.resolveExternalArtifact("/_external/" + token + "/demo-1.0-py3-none-any.whl.metadata")
	if err != nil || twin.sha256 != "" {
		t.Fatalf("metadata twin = %+v, err %v; want no digest", twin, err)
	}
	if twinKey := ExternalFileCacheKey("extra:demo", twin.url, twin.sha256); strings.Contains(twinKey, sha) || twinKey == key {
		t.Fatalf("metadata twin key = %q", twinKey)
	}
	if key := ExternalFileCacheKey("extra:demo", file.url, "not-a-digest"); strings.Count(key, "/") != 4 {
		t.Fatalf("a malformed digest reached the key: %q", key)
	}
}
