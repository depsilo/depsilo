package quarantine

import (
	"context"

	"depsilo/internal/adapter"
)

// AdapterChecker is the bridge between *Checker and the
// adapter.QuarantineChecker interface. It lets server.go bind the checker to
// an adapter.RequestScope without making the adapter package
// import internal/quarantine (which would create a cycle:
// adapter → quarantine → db ← adapter via models).
//
// Wrap returns a value usable directly with adapter.NewRequestScope.
type AdapterChecker struct {
	inner *Checker
}

func Wrap(c *Checker) adapter.QuarantineChecker {
	return AdapterChecker{inner: c}
}

func (a AdapterChecker) Check(ctx context.Context, ecosystem, pkg, version, clientIP string) adapter.QuarantineDecision {
	if a.inner == nil {
		return adapter.QuarantineDecision{Allowed: true}
	}
	return adapterDecision(a.inner.Check(ctx, ecosystem, pkg, version, clientIP))
}

// CheckWithProvenance forwards source-bound release evidence from an adapter
// that has already authenticated the package coordinate and its serving
// upstream.
func (a AdapterChecker) CheckWithProvenance(
	ctx context.Context,
	ecosystem, pkg, version, clientIP string,
	provenance adapter.QuarantineProvenance,
) adapter.QuarantineDecision {
	if a.inner == nil {
		return adapter.QuarantineDecision{Allowed: true}
	}
	d := a.inner.CheckWithProvenance(ctx, ecosystem, pkg, version, clientIP, Provenance{
		SourceID:  provenance.SourceID,
		PublishAt: provenance.PublishAt,
		Kind:      provenance.Kind,
	})
	return adapterDecision(d)
}

// CheckUnprovable forwards an artifact whose identity could not be proven,
// with every reading of its filename.
func (a AdapterChecker) CheckUnprovable(ctx context.Context, ecosystem string, candidates []adapter.PackageIdentity, clientIP string) adapter.QuarantineDecision {
	if a.inner == nil {
		return adapter.QuarantineDecision{Allowed: true}
	}
	identities := make([]Identity, 0, len(candidates))
	for _, candidate := range candidates {
		identities = append(identities, Identity{Package: candidate.Package, Version: candidate.Version})
	}
	return adapterDecision(a.inner.CheckUnprovable(ctx, ecosystem, identities, clientIP))
}

func adapterDecision(d Decision) adapter.QuarantineDecision {
	return adapter.QuarantineDecision{
		Allowed: d.Allowed,
		Code:    d.Code,
		Reason:  d.Reason,
		Warned:  d.Warned,
		Package: d.Package,
		Version: d.Version,
	}
}
