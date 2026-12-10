package digest

import (
	"bytes"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"strings"
	"testing"

	"golang.org/x/crypto/blake2b"
)

func hexOf(sum []byte) string { return hex.EncodeToString(sum) }

func TestParseSRIUsesOnlyTheStrongestAlgorithm(t *testing.T) {
	content := []byte("tarball")
	s256 := sha256.Sum256(content)
	s512 := sha512.Sum512(content)
	other512 := sha512.Sum512([]byte("other"))
	integrity := "sha256-" + base64.StdEncoding.EncodeToString(s256[:]) +
		" sha512-" + base64.StdEncoding.EncodeToString(s512[:]) +
		" sha512-" + base64.StdEncoding.EncodeToString(other512[:]) + "?opt"
	got := ParseSRI(integrity)
	if len(got) != 2 || got[0].Algorithm != SHA512 || got[0].Hex != hexOf(s512[:]) || got[1].Hex != hexOf(other512[:]) {
		t.Fatalf("ParseSRI = %+v, want both sha512 values only", got)
	}
	for _, malformed := range []string{"", "sha512-test", "sha512-x", "md5-AAAA", "sha256", "sha256-" + base64.StdEncoding.EncodeToString([]byte("short"))} {
		if got := ParseSRI(malformed); len(got) != 0 {
			t.Fatalf("ParseSRI(%q) = %+v, want nothing", malformed, got)
		}
	}
}

func TestParseHexAndSHA1(t *testing.T) {
	sum := sha1.Sum([]byte("x"))
	if got := ParseSHA1Hex(strings.ToUpper(hexOf(sum[:]))); len(got) != 1 || got[0].Hex != hexOf(sum[:]) {
		t.Fatalf("ParseSHA1Hex = %+v", got)
	}
	for _, malformed := range []string{"", "zz", hexOf(sum[:])[:39]} {
		if got := ParseSHA1Hex(malformed); got != nil {
			t.Fatalf("ParseSHA1Hex(%q) = %+v, want nothing", malformed, got)
		}
	}
	if _, ok := ParseHex(GitBlobSHA1, hexOf(sum[:])); ok {
		t.Fatal("a Git blob digest needs a size and cannot be parsed from hex alone")
	}
	if _, ok := ParseHex("crc32", "00000000"); ok {
		t.Fatal("an unknown algorithm parsed")
	}
}

func TestParseLinkedEtag(t *testing.T) {
	sha := strings.Repeat("ab", 32)
	if got := ParseLinkedEtag(`"`+sha+`"`, -1); len(got) != 1 || got[0].Algorithm != SHA256 || got[0].Hex != sha {
		t.Fatalf("64-hex linked etag = %+v", got)
	}
	blob := strings.Repeat("cd", 20)
	if got := ParseLinkedEtag(`"`+blob+`"`, -1); got != nil {
		t.Fatalf("40-hex linked etag without a size = %+v, want nothing", got)
	}
	if got := ParseLinkedEtag(`"`+blob+`"`, 665); len(got) != 1 || got[0].Algorithm != GitBlobSHA1 || got[0].Size != 665 {
		t.Fatalf("40-hex linked etag with a size = %+v", got)
	}
	for _, malformed := range []string{"", `W/"` + sha + `"`, `"xyz"`, `"` + sha[:63] + `"`} {
		if got := ParseLinkedEtag(malformed, 10); got != nil {
			t.Fatalf("ParseLinkedEtag(%q) = %+v, want nothing", malformed, got)
		}
	}
}

// Git names a file by SHA-1 over "blob <size>\0" and the content; the Hub
// reports that name as X-Linked-Etag for a regular (non-LFS) file. "hello\n"
// is the example Git's own documentation hashes with git hash-object.
func TestGitBlobDigestMatchesGitObjectNames(t *testing.T) {
	content := []byte("hello\n")
	exps := []Expectation{{Source: SourceResponse, AnyOf: ParseLinkedEtag(`"ce013625030ba8dba906f756967f9e9ca394464a"`, int64(len(content)))}}
	h := NewMultiHasher(exps)
	_, _ = h.Write(content)
	if mismatch := h.Check(exps); mismatch != nil {
		t.Fatalf("Git blob digest mismatch: %v", mismatch)
	}

	short := NewMultiHasher(exps)
	_, _ = short.Write(content[:3])
	if mismatch := short.Check(exps); mismatch == nil || mismatch.Algorithm != GitBlobSHA1 {
		t.Fatalf("content of another size passed a Git blob digest: %v", mismatch)
	}
}

func TestRelayHeaderRoundTripAndLimits(t *testing.T) {
	a, _ := ParseHex(SHA256, strings.Repeat("1", 64))
	b, _ := ParseHex(BLAKE2b256, strings.Repeat("2", 64))
	blob := Digest{Algorithm: GitBlobSHA1, Hex: strings.Repeat("3", 40), Size: 1}
	header := FormatRelayHeader([]Digest{a, b, a, blob})
	if header != "sha256="+a.Hex+", blake2b-256="+b.Hex {
		t.Fatalf("FormatRelayHeader = %q", header)
	}
	parsed, ok := ParseRelayHeader(header)
	if !ok || len(parsed) != 2 || parsed[0] != a || parsed[1] != b {
		t.Fatalf("ParseRelayHeader(%q) = %+v, %v", header, parsed, ok)
	}

	many := []Digest{}
	for _, c := range "abcdef" {
		d, _ := ParseHex(SHA256, strings.Repeat(string(c), 64))
		many = append(many, d)
	}
	if got := strings.Count(FormatRelayHeader(many), "="); got != MaxRelayDigests {
		t.Fatalf("FormatRelayHeader wrote %d values, want %d", got, MaxRelayDigests)
	}
	for _, malformed := range []string{
		"sha256=zz",
		"git-blob-sha1=" + strings.Repeat("3", 40),
		"sha256",
		strings.TrimSuffix(strings.Repeat("sha256="+a.Hex+",", MaxRelayDigests+1), ","),
	} {
		if got, ok := ParseRelayHeader(malformed); ok || got != nil {
			t.Fatalf("ParseRelayHeader(%q) = %+v, %v; want a refusal", malformed, got, ok)
		}
	}
	if got, ok := ParseRelayHeader(""); !ok || got != nil {
		t.Fatalf("an empty header = %+v, %v", got, ok)
	}
}

func TestMultiHasherCheckAndsExpectationsAndOrsInsideOne(t *testing.T) {
	content := []byte("artifact bytes")
	s256 := sha256.Sum256(content)
	b2 := blake2b.Sum256(content)
	s512 := sha512.Sum512(content)
	wrong := strings.Repeat("0", 64)

	pathHash := Expectation{Source: SourceAddress, AnyOf: []Digest{
		{Algorithm: BLAKE2b256, Hex: hexOf(b2[:])},
		{Algorithm: SHA256, Hex: hexOf(b2[:])},
	}}
	metadata := Expectation{Source: SourceMetadata, AnyOf: []Digest{{Algorithm: SHA512, Hex: hexOf(s512[:])}}}
	exps := []Expectation{pathHash, metadata}
	h := NewMultiHasher(exps)
	_, _ = h.Write(content[:5])
	_, _ = h.Write(content[5:])
	if mismatch := h.Check(exps); mismatch != nil {
		t.Fatalf("matching content failed: %v", mismatch)
	}
	if h.SHA256Hex() != hexOf(s256[:]) || h.Size() != int64(len(content)) {
		t.Fatalf("SHA256Hex/Size = %s/%d", h.SHA256Hex(), h.Size())
	}

	failing := []Expectation{pathHash, {Source: SourceMetadata, AnyOf: []Digest{{Algorithm: SHA256, Hex: wrong}}}}
	mismatch := hashed(t, failing, content).Check(failing)
	if mismatch == nil || mismatch.Source != SourceMetadata || mismatch.Algorithm != SHA256 || mismatch.Want != wrong || mismatch.Got != hexOf(s256[:]) {
		t.Fatalf("mismatch = %+v", mismatch)
	}
	if !strings.Contains(mismatch.Error(), "metadata sha256") {
		t.Fatalf("mismatch error = %q", mismatch.Error())
	}

	// An invalid declaration is ignored rather than failing the content.
	ignored := []Expectation{{Source: SourceMetadata, AnyOf: []Digest{{Algorithm: SHA512, Hex: "test"}}}}
	if mismatch := hashed(t, ignored, content).Check(ignored); mismatch != nil {
		t.Fatalf("an invalid declaration failed the content: %v", mismatch)
	}
}

func hashed(t *testing.T, exps []Expectation, content []byte) *MultiHasher {
	t.Helper()
	h := NewMultiHasher(exps)
	_, _ = h.Write(content)
	return h
}

func TestStoredContradictsOnlyDecidesSHA256Expectations(t *testing.T) {
	stored := strings.Repeat("a", 64)
	other := strings.Repeat("b", 64)
	sha := func(v string) Digest { return Digest{Algorithm: SHA256, Hex: v} }
	if !StoredContradicts([]Expectation{{AnyOf: []Digest{sha(other)}}}, stored) {
		t.Fatal("a differing declared SHA-256 did not contradict the stored object")
	}
	if StoredContradicts([]Expectation{{AnyOf: []Digest{sha(other), sha(stored)}}}, stored) {
		t.Fatal("a matching alternative contradicted the stored object")
	}
	if StoredContradicts([]Expectation{{AnyOf: []Digest{sha(other), {Algorithm: BLAKE2b256, Hex: other}}}}, stored) {
		t.Fatal("an expectation with another algorithm cannot be decided from the stored SHA-256")
	}
	if StoredContradicts([]Expectation{{AnyOf: []Digest{sha(other)}}}, "") {
		t.Fatal("an unknown stored digest contradicted a declaration")
	}
}

func TestVerifyingReaderWithholdsTheTailUntilTheDigestMatches(t *testing.T) {
	content := bytes.Repeat([]byte("0123456789abcdef"), 8192) // 128 KiB
	sum := sha256.Sum256(content)
	reader := NewVerifyingReader(io.NopCloser(bytes.NewReader(content)), hexOf(sum[:]), DefaultHoldback, func() {
		t.Fatal("onMismatch called for matching content")
	})
	got, err := io.ReadAll(reader)
	if err != nil || !bytes.Equal(got, content) {
		t.Fatalf("verified read = %d bytes, %v", len(got), err)
	}

	corrupt := append([]byte(nil), content...)
	corrupt[len(corrupt)-1] ^= 0xff
	calls := 0
	reader = NewVerifyingReader(io.NopCloser(bytes.NewReader(corrupt)), hexOf(sum[:]), DefaultHoldback, func() { calls++ })
	got, err = io.ReadAll(reader)
	if !errors.Is(err, ErrChecksumMismatch) {
		t.Fatalf("corrupt read error = %v, want ErrChecksumMismatch", err)
	}
	if len(got) != len(content)-DefaultHoldback {
		t.Fatalf("corrupt read released %d bytes, want all but the %d-byte holdback", len(got), DefaultHoldback)
	}
	if _, again := reader.Read(make([]byte, 1)); !errors.Is(again, ErrChecksumMismatch) || calls != 1 {
		t.Fatalf("repeated read = %v, onMismatch calls = %d", again, calls)
	}
}
