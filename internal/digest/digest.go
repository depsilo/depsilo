// Package digest parses the content digests package protocols already
// declare and checks downloaded bytes against them. It is a leaf package: the
// cache, the adapters and the cascade relay share one vocabulary for digests
// without importing each other. MD5 and SHA-1 appear only because protocols
// declare them (Debian by-hash, npm shasum, Git blob names); they compare
// content, they do not authenticate it.
package digest

import (
	"crypto/md5"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"hash"
	"strconv"
	"strings"

	"golang.org/x/crypto/blake2b"
)

// Algorithm names a digest algorithm in the spelling the cascade relay header
// uses.
type Algorithm string

const (
	MD5        Algorithm = "md5"
	SHA1       Algorithm = "sha1"
	SHA256     Algorithm = "sha256"
	SHA384     Algorithm = "sha384"
	SHA512     Algorithm = "sha512"
	BLAKE2b256 Algorithm = "blake2b-256"
	// GitBlobSHA1 is SHA-1 over "blob <size>\x00" followed by the content,
	// the object name Git and the Hugging Face Hub give a non-LFS file.
	GitBlobSHA1 Algorithm = "git-blob-sha1"
)

// hexLength is the lowercase-hex length of a digest, or 0 for an unknown
// algorithm.
func (a Algorithm) hexLength() int {
	switch a {
	case MD5:
		return md5.Size * 2
	case SHA1, GitBlobSHA1:
		return sha1.Size * 2
	case SHA256, BLAKE2b256:
		return sha256.Size * 2
	case SHA384:
		return sha512.Size384 * 2
	case SHA512:
		return sha512.Size * 2
	}
	return 0
}

// newHash returns a fresh hash for the algorithm. size is the declared content
// size, used only by GitBlobSHA1.
func (a Algorithm) newHash(size int64) hash.Hash {
	switch a {
	case MD5:
		return md5.New()
	case SHA1:
		return sha1.New()
	case SHA256:
		return sha256.New()
	case SHA384:
		return sha512.New384()
	case SHA512:
		return sha512.New()
	case BLAKE2b256:
		h, _ := blake2b.New256(nil) // a nil key never fails
		return h
	case GitBlobSHA1:
		h := sha1.New()
		_, _ = h.Write([]byte("blob " + strconv.FormatInt(size, 10) + "\x00"))
		return h
	}
	return nil
}

// Digest is one declared content digest. Size is the content size a
// GitBlobSHA1 digest commits to; other algorithms ignore it.
type Digest struct {
	Algorithm Algorithm
	Hex       string
	Size      int64
}

// Valid reports whether the digest names a known algorithm with lowercase hex
// of the right length, and, for GitBlobSHA1, a non-negative size.
func (d Digest) Valid() bool {
	length := d.Algorithm.hexLength()
	if length == 0 || len(d.Hex) != length || !lowerHex(d.Hex) {
		return false
	}
	return d.Algorithm != GitBlobSHA1 || d.Size >= 0
}

// String renders the digest as "<algorithm>:<hex>" for logs and events.
func (d Digest) String() string {
	return string(d.Algorithm) + ":" + d.Hex
}

func lowerHex(value string) bool {
	for i := 0; i < len(value); i++ {
		c := value[i]
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return value != ""
}

// ParseHex returns the digest of algorithm alg spelled by s in hex of either
// case. Malformed input returns ok=false.
func ParseHex(alg Algorithm, s string) (Digest, bool) {
	if alg == GitBlobSHA1 {
		return Digest{}, false
	}
	d := Digest{Algorithm: alg, Hex: strings.ToLower(strings.TrimSpace(s))}
	if !d.Valid() {
		return Digest{}, false
	}
	return d, true
}

// ParseSHA1Hex parses an npm-style hex SHA-1 shasum.
func ParseSHA1Hex(shasum string) []Digest {
	if d, ok := ParseHex(SHA1, shasum); ok {
		return []Digest{d}
	}
	return nil
}

// sriStrength orders the Subresource Integrity algorithms by strength.
var sriStrength = map[string]Algorithm{
	"sha256": SHA256,
	"sha384": SHA384,
	"sha512": SHA512,
}

func sriRank(alg Algorithm) int {
	switch alg {
	case SHA512:
		return 3
	case SHA384:
		return 2
	case SHA256:
		return 1
	}
	return 0
}

// ParseSRI parses a Subresource Integrity value such as npm's "integrity"
// field. As the SRI specification requires, only the strongest algorithm
// present counts, and any one of its values may match. Values that are not
// valid base64 of the algorithm's length are ignored; options after '?' are
// discarded.
func ParseSRI(integrity string) []Digest {
	best := 0
	var digests []Digest
	for _, token := range strings.Fields(integrity) {
		name, value, ok := strings.Cut(token, "-")
		if !ok {
			continue
		}
		alg, known := sriStrength[strings.ToLower(name)]
		if !known {
			continue
		}
		value, _, _ = strings.Cut(value, "?")
		raw, err := base64.StdEncoding.DecodeString(value)
		if err != nil {
			continue
		}
		d := Digest{Algorithm: alg, Hex: hex.EncodeToString(raw)}
		if !d.Valid() {
			continue
		}
		rank := sriRank(alg)
		switch {
		case rank > best:
			best = rank
			digests = []Digest{d}
		case rank == best:
			digests = append(digests, d)
		}
	}
	return digests
}

// ParseLinkedEtag interprets the Hugging Face X-Linked-Etag header. A quoted
// 64-hex value is the SHA-256 of an LFS or Xet file; a quoted 40-hex value is
// the Git blob SHA-1 of a regular file and needs its size (X-Linked-Size), so
// it is returned only when size is known. Weak or malformed values return
// nothing.
func ParseLinkedEtag(value string, size int64) []Digest {
	value = strings.TrimSpace(value)
	if strings.HasPrefix(value, "W/") {
		return nil
	}
	value = strings.Trim(value, `"`)
	switch len(value) {
	case 64:
		if d, ok := ParseHex(SHA256, value); ok {
			return []Digest{d}
		}
	case 40:
		if size < 0 {
			return nil
		}
		d := Digest{Algorithm: GitBlobSHA1, Hex: strings.ToLower(value), Size: size}
		if d.Valid() {
			return []Digest{d}
		}
	}
	return nil
}

// MaxRelayDigests bounds the digests a cascade child sends and a parent reads.
const MaxRelayDigests = 4

// relayAlgorithms lists the algorithms the relay header may carry. A Git blob
// digest needs a size the header does not carry, so it never crosses.
var relayAlgorithms = map[Algorithm]bool{
	MD5: true, SHA1: true, SHA256: true, SHA384: true, SHA512: true, BLAKE2b256: true,
}

// FormatRelayHeader renders digests for the X-Depsilo-Relay-Digest header as
// "sha256=<hex>, blake2b-256=<hex>". Invalid digests and Git blob digests are
// skipped, duplicates are sent once, and at most MaxRelayDigests values are
// written.
func FormatRelayHeader(digests []Digest) string {
	seen := make(map[Digest]bool, len(digests))
	values := make([]string, 0, MaxRelayDigests)
	for _, d := range digests {
		d.Size = 0
		if !relayAlgorithms[d.Algorithm] || !d.Valid() || seen[d] {
			continue
		}
		seen[d] = true
		values = append(values, string(d.Algorithm)+"="+d.Hex)
		if len(values) == MaxRelayDigests {
			break
		}
	}
	return strings.Join(values, ", ")
}

// ParseRelayHeader reads an X-Depsilo-Relay-Digest header. It returns ok=false,
// and no digests, when any value is malformed or more than MaxRelayDigests
// values are present, so a parent never enforces a partial reading.
func ParseRelayHeader(value string) ([]Digest, bool) {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil, true
	}
	parts := strings.Split(value, ",")
	if len(parts) > MaxRelayDigests {
		return nil, false
	}
	digests := make([]Digest, 0, len(parts))
	for _, part := range parts {
		name, hexValue, ok := strings.Cut(strings.TrimSpace(part), "=")
		alg := Algorithm(strings.ToLower(strings.TrimSpace(name)))
		if !ok || !relayAlgorithms[alg] {
			return nil, false
		}
		d, valid := ParseHex(alg, hexValue)
		if !valid {
			return nil, false
		}
		digests = append(digests, d)
	}
	return digests, true
}
