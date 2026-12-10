package blocklist

import (
	"context"

	"depsilo/internal/quarantine"
)

// QuarantineBridge adapts Store to the quarantine.Blocklist interface.
// The dependency is one-way on purpose: blocklist imports quarantine's
// interface types, quarantine never imports blocklist — mirroring how
// quarantine itself bridges into the adapter package.
type QuarantineBridge struct {
	s       *Store
	observe func(ecosystem string)
}

// QuarantineBridge returns a value usable directly as
// checker.SetBlocklist(store.QuarantineBridge(observe)). observe, when set,
// learns the canonical ecosystem of every checked artifact before the lookup
// (Syncer.NoteUse, which activates an ecosystem's dataset on first use); it
// must not block.
func (s *Store) QuarantineBridge(observe func(ecosystem string)) quarantine.Blocklist {
	return QuarantineBridge{s: s, observe: observe}
}

func (b QuarantineBridge) Check(ctx context.Context, ecosystem, pkg, version string) (*quarantine.BlocklistMatch, bool, error) {
	if b.observe != nil {
		b.observe(CanonicalEcosystem(ecosystem))
	}
	m, overridden, err := b.s.Check(ctx, ecosystem, pkg, version)
	if m == nil {
		return nil, overridden, err
	}
	return &quarantine.BlocklistMatch{SourceID: m.SourceID, Summary: m.Summary}, overridden, err
}
