package upstream

import (
	"slices"
	"strings"
	"time"

	"depsilo/internal/ecosystem"
)

// probeURL is the HEAD target of this Upstream's active health checks: the
// catalog's protocol path for its ecosystem, joined to the Upstream URL as a
// directory base. A repository-scoped APT member probes the dists/ tree of
// its first repository, so a scoped official source is timed on a path it
// serves. Extra indexes, which have no ecosystem, probe the base directory:
// several mirrors redirect a slashless base to legacy or internal hosts even
// though child resources under it are healthy.
func (u *Upstream) probeURL() string {
	base := u.URL
	if !strings.HasSuffix(base, "/") {
		base += "/"
	}
	definition, ok := ecosystem.Lookup(u.AdapterType)
	if !ok || definition.ProbePath == "" {
		return base
	}
	if definition.RepoScopedUpstreams && len(u.Repos) > 0 {
		return base + u.Repos[0] + "/dists/"
	}
	return base + definition.ProbePath
}

// Warm-up: a health worker takes warmupProbes samples warmupSpacing apart when
// it starts, and the median of the healthy ones replaces the persisted probe
// average, which may describe another network.
const warmupProbes = 3

// healthWorkerTiming holds a health worker's delays. Tests shorten them.
type healthWorkerTiming struct {
	// warmupSpacing separates the warm-up probes.
	warmupSpacing time.Duration
	// recheckInitial and recheckMax bound the probe backoff while live
	// traffic keeps the upstream out of selection.
	recheckInitial, recheckMax time.Duration
	// probeNowSpacing is the least time between a probe and one that a run
	// of slow successes asks for.
	probeNowSpacing time.Duration
}

var defaultHealthWorkerTiming = healthWorkerTiming{
	warmupSpacing:   2 * time.Second,
	recheckInitial:  breakerRecheckInitial,
	recheckMax:      breakerRecheckMax,
	probeNowSpacing: time.Minute,
}

func medianDuration(samples []time.Duration) time.Duration {
	if len(samples) == 0 {
		return 0
	}
	sorted := slices.Clone(samples)
	slices.Sort(sorted)
	middle := len(sorted) / 2
	if len(sorted)%2 == 1 {
		return sorted[middle]
	}
	return (sorted[middle-1] + sorted[middle]) / 2
}
