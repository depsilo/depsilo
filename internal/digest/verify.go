package digest

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"hash"
	"io"
	"sync"
)

// ErrChecksumMismatch reports that served bytes do not match the SHA-256
// recorded when they were stored.
var ErrChecksumMismatch = errors.New("stored object checksum mismatch")

// DefaultHoldback is the tail a VerifyingReader withholds until the digest is
// known: one copy buffer.
const DefaultHoldback = 32 << 10

// verifyingReader withholds the final holdback bytes until the complete body
// matches its expected SHA-256. A corrupt object therefore ends short of its
// Content-Length and a client cannot accept it as a complete response.
type verifyingReader struct {
	body       io.ReadCloser
	hasher     hash.Hash
	expected   string
	holdback   int
	pending    []byte
	readBuffer []byte
	reachedEOF bool
	verified   bool
	terminal   error
	onMismatch func()
	once       sync.Once
}

// NewVerifyingReader wraps body so that reads hash the content and the last
// holdback bytes are released only after EOF, once the SHA-256 equals
// wantSHA256 (lowercase hex). On a mismatch the reader returns
// ErrChecksumMismatch instead of the tail and calls onMismatch once.
func NewVerifyingReader(body io.ReadCloser, wantSHA256 string, holdback int, onMismatch func()) io.ReadCloser {
	if holdback <= 0 {
		holdback = DefaultHoldback
	}
	return &verifyingReader{
		body: body, hasher: sha256.New(), expected: wantSHA256, holdback: holdback,
		readBuffer: make([]byte, holdback), onMismatch: onMismatch,
	}
}

func (r *verifyingReader) Read(buffer []byte) (int, error) {
	if len(buffer) == 0 {
		return 0, nil
	}
	if r.terminal != nil {
		return 0, r.terminal
	}
	for {
		if r.reachedEOF {
			if !r.verified {
				r.verified = true
				if hex.EncodeToString(r.hasher.Sum(nil)) != r.expected {
					r.pending = nil
					r.terminal = ErrChecksumMismatch
					if r.onMismatch != nil {
						r.once.Do(r.onMismatch)
					}
					return 0, r.terminal
				}
			}
			if len(r.pending) == 0 {
				r.terminal = io.EOF
				return 0, io.EOF
			}
			n := copy(buffer, r.pending)
			r.pending = r.pending[n:]
			return n, nil
		}

		if len(r.pending) > r.holdback {
			available := len(r.pending) - r.holdback
			if available > len(buffer) {
				available = len(buffer)
			}
			copy(buffer, r.pending[:available])
			r.pending = r.pending[available:]
			return available, nil
		}

		n, err := r.body.Read(r.readBuffer)
		if n > 0 {
			_, _ = r.hasher.Write(r.readBuffer[:n])
			r.pending = append(r.pending, r.readBuffer[:n]...)
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				r.reachedEOF = true
				continue
			}
			r.pending = nil
			r.terminal = err
			return 0, err
		}
		if n == 0 {
			r.pending = nil
			r.terminal = io.ErrNoProgress
			return 0, r.terminal
		}
	}
}

func (r *verifyingReader) Close() error { return r.body.Close() }
