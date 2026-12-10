package cache

import (
	"context"

	"depsilo/internal/adapter/packagekey"
)

// Observation is the content fingerprint of an artifact the cache has just
// fetched and stored. A fill is the only moment Depsilo fetches an immutable
// entry: the first download, or a refill after eviction or a purge.
type Observation struct {
	Key       string
	Ecosystem string
	Package   string
	Version   string
	SHA256    string
	Size      int64
	// Mode says how a hash that differs from the first-seen one is treated:
	// BaselineAlert raises a tamper alert, BaselineTrack follows it silently.
	Mode packagekey.Baseline
	// DeclaredMatch reports that the bytes matched a digest the key or the
	// protocol metadata declared for them.
	DeclaredMatch bool
}

// TamperRecorder is the optional first-seen hash ledger the cache Manager
// feeds. The concrete implementation lives in internal/tamper; defining the
// interface here keeps the cache package free of any import edge to it (same
// pattern as SecurityScanner). Observe never refuses bytes: the fill has
// already been verified against every declared digest, and a changed
// artifact is cached and served while the alert names it.
type TamperRecorder interface {
	Observe(ctx context.Context, observation Observation)
}
