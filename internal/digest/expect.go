package digest

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"hash"
	"strconv"
)

// Source says where an expected digest came from.
type Source string

const (
	// SourceAddress is a digest the cache key itself carries, as in a Docker
	// blob key, a PyPI content-addressed path or an APT by-hash file.
	SourceAddress Source = "address"
	// SourceMetadata is a digest the adapter read from protocol metadata for
	// this request: npm integrity, a PyPI index hash, a resolved Cargo or
	// RubyGems checksum, or a cascade child's declaration.
	SourceMetadata Source = "metadata"
	// SourceResponse is a digest the serving response declared, such as the
	// Hugging Face X-Linked-Etag.
	SourceResponse Source = "response"
	// SourceStored is the SHA-256 recorded when a cached object was written,
	// checked again each time it is served.
	SourceStored Source = "stored"
)

// Expectation is one declared fact about the content. It passes when any
// digest in AnyOf matches: an SRI value may list several, and a PyPI path hash
// may be BLAKE2b-256 or SHA-256 of the same hex.
type Expectation struct {
	Source Source
	AnyOf  []Digest
}

// Mismatch reports the first expectation the content failed.
type Mismatch struct {
	Source    Source
	Algorithm Algorithm
	Want      string
	Got       string
}

func (m *Mismatch) Error() string {
	return fmt.Sprintf("content does not match the %s %s digest: want %s, got %s",
		m.Source, m.Algorithm, m.Want, m.Got)
}

// hasherKey identifies one running hash. Git blob digests commit to a size,
// so each declared size needs its own hasher.
type hasherKey struct {
	algorithm Algorithm
	size      int64
}

func keyFor(d Digest) hasherKey {
	if d.Algorithm == GitBlobSHA1 {
		return hasherKey{algorithm: d.Algorithm, size: d.Size}
	}
	return hasherKey{algorithm: d.Algorithm}
}

// MultiHasher computes SHA-256, the byte count, and every further digest the
// given expectations name, in one pass over the content.
type MultiHasher struct {
	sha256 hash.Hash
	others map[hasherKey]hash.Hash
	size   int64
}

// NewMultiHasher prepares hashers for the expectations. Invalid digests are
// ignored.
func NewMultiHasher(expectations []Expectation) *MultiHasher {
	h := &MultiHasher{sha256: sha256.New(), others: make(map[hasherKey]hash.Hash)}
	for _, expectation := range expectations {
		for _, d := range expectation.AnyOf {
			if !d.Valid() || d.Algorithm == SHA256 {
				continue
			}
			key := keyFor(d)
			if _, ok := h.others[key]; !ok {
				h.others[key] = d.Algorithm.newHash(d.Size)
			}
		}
	}
	return h
}

// Write hashes p. It never fails.
func (h *MultiHasher) Write(p []byte) (int, error) {
	_, _ = h.sha256.Write(p)
	for _, other := range h.others {
		_, _ = other.Write(p)
	}
	h.size += int64(len(p))
	return len(p), nil
}

// SHA256Hex returns the lowercase-hex SHA-256 of everything written so far.
func (h *MultiHasher) SHA256Hex() string {
	return hex.EncodeToString(h.sha256.Sum(nil))
}

// Size returns the number of bytes written so far.
func (h *MultiHasher) Size() int64 { return h.size }

func (h *MultiHasher) sum(d Digest) (string, bool) {
	if d.Algorithm == SHA256 {
		return h.SHA256Hex(), true
	}
	other, ok := h.others[keyFor(d)]
	if !ok {
		return "", false
	}
	return hex.EncodeToString(other.Sum(nil)), true
}

// Check compares the content written so far against every expectation and
// returns the first one it fails, or nil. An expectation passes when any of
// its digests matches. Digests the hasher cannot compute (invalid ones, or a
// Git blob digest whose declared size the content does not have) are skipped,
// and an expectation left with none is skipped too.
func (h *MultiHasher) Check(expectations []Expectation) *Mismatch {
	for _, expectation := range expectations {
		var first *Mismatch
		matched := false
		for _, d := range expectation.AnyOf {
			if !d.Valid() {
				continue
			}
			if d.Algorithm == GitBlobSHA1 && d.Size != h.size {
				// The declared size disagrees with the content, so the blob
				// name can only differ; report it as a mismatch of its own.
				if first == nil {
					first = &Mismatch{Source: expectation.Source, Algorithm: d.Algorithm, Want: d.Hex,
						Got: "size " + strconv.FormatInt(h.size, 10)}
				}
				continue
			}
			got, ok := h.sum(d)
			if !ok {
				continue
			}
			if got == d.Hex {
				matched = true
				break
			}
			if first == nil {
				first = &Mismatch{Source: expectation.Source, Algorithm: d.Algorithm, Want: d.Hex, Got: got}
			}
		}
		if !matched && first != nil {
			return first
		}
	}
	return nil
}

// StoredContradicts reports whether an object whose SHA-256 is storedSHA256
// fails one of the expectations, decided without reading the object. Only an
// expectation whose every valid digest is SHA-256 can be decided this way; any
// other expectation, and an unknown stored digest, never contradicts.
func StoredContradicts(expectations []Expectation, storedSHA256 string) bool {
	if storedSHA256 == "" {
		return false
	}
	for _, expectation := range expectations {
		decidable, matched := false, false
		for _, d := range expectation.AnyOf {
			if !d.Valid() {
				continue
			}
			if d.Algorithm != SHA256 {
				decidable = false
				break
			}
			decidable = true
			if d.Hex == storedSHA256 {
				matched = true
			}
		}
		if decidable && !matched {
			return true
		}
	}
	return false
}

// Flatten returns every valid digest of the expectations, in order.
func Flatten(expectations []Expectation) []Digest {
	var digests []Digest
	for _, expectation := range expectations {
		for _, d := range expectation.AnyOf {
			if d.Valid() {
				digests = append(digests, d)
			}
		}
	}
	return digests
}
