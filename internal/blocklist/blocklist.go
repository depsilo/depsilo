// Package blocklist implements the known-malicious package blocklist
// (DIRECTION Task 2): a locally-synced copy of the OSV
// malicious-packages dataset (MAL-* advisories) that the quarantine
// checker consults as its very first step. Matching a row is refused
// with 451 MALICIOUS_BLOCKED in block mode; warn mode serves the
// request and records malware_warned instead. The only exemption from
// block mode is an explicit, audited, 24h-expiring operator override.
//
// Deliberately separate from internal/security (CVE scanning): a CVE
// means "vulnerable, warn and serve"; a MAL advisory means "this
// version was published to attack you." The two must never share a
// code path that could blur that line.
package blocklist

import (
	"strings"
	"time"

	ecosystemcatalog "depsilo/internal/ecosystem"
	"depsilo/internal/packagepolicy"
)

// OverrideTTL is how long an operator override stays valid. Locked-in
// design: overrides are emergency valves for false positives, not
// standing configuration — they expire and must be consciously
// re-created.
const OverrideTTL = 24 * time.Hour

// QuarantineEvent actions written by this package. The request-time
// actions (malware_blocked / malware_bypassed) live in the quarantine
// package next to its other decision actions — each package owns the
// actions it records.
const (
	ActionOverrideCreated = "override_created"
	ActionOverrideRevoked = "override_revoked"
)

// Config is the operator-facing shape under [supply_chain.blocklist].
type Config struct {
	// Enabled defaults to true. This harder known-malware gate is independent
	// of the default-off minimum-release-age policy. Sync failures degrade
	// (serve on last good data; no data at all means no blocking) rather than
	// break the proxy.
	Enabled *bool `mapstructure:"enabled"`

	// SyncInterval is how often each activated ecosystem checks its change
	// feed. Default 1h, at least MinSyncInterval.
	SyncInterval string `mapstructure:"sync_interval"`

	// MirrorURL is the OSV data base. Default is the official bucket;
	// operators behind restricted egress point this at an internal mirror,
	// which serves OSV's per-ecosystem layout: {Ecosystem}/modified_id.csv
	// (the change feed), {Ecosystem}/{ID}.json (one record) and
	// {Ecosystem}/all.zip (every record). Without the feed an ecosystem is
	// checked through its archive and never deletes; without the archive
	// its first import fetches every record.
	MirrorURL string `mapstructure:"mirror_url"`

	// Proxy is the sync's own HTTP(S) proxy. Without it, [egress]
	// upstream_proxy carries the sync when it is set (its no_proxy answers
	// are final), then HTTPS_PROXY/HTTP_PROXY/NO_PROXY; otherwise the sync
	// connects directly. storage.googleapis.com is unreachable from
	// mainland China without a proxy or a mirror.
	Proxy string `mapstructure:"proxy"`

	// Mode controls whether a known-malicious match blocks (default)
	// or merely records a warning and serves the request.
	Mode string `mapstructure:"mode"`
}

// IsEnabled applies the default-true semantics.
func (c Config) IsEnabled() bool { return c.Enabled == nil || *c.Enabled }

// DefaultMirrorURL is the official OSV bulk-data bucket.
const DefaultMirrorURL = "https://osv-vulnerabilities.storage.googleapis.com"

// DefaultSyncInterval is how often an activated ecosystem checks its change
// feed: an unchanged feed costs one conditional request of about 0.3 KB.
const DefaultSyncInterval = time.Hour

// MinSyncInterval is the shortest sync_interval. The source's edge cache
// keeps an object for up to an hour, so checking more often gains little.
const MinSyncInterval = 15 * time.Minute

const (
	// fullCheckEvery is how often the whole change feed is read, which
	// finds advisories that left the dataset.
	fullCheckEvery = 7 * 24 * time.Hour
	// feedOverlap is how far before the cursor a head check keeps reading,
	// for changes that reached the feed late.
	feedOverlap = 24 * time.Hour
	// parserVersion changes when parsing an advisory changes; every
	// activated ecosystem then streams its archive's block again.
	parserVersion = 1
	// recordWorkers fetch records concurrently, each request bounded by
	// recordTimeout.
	recordWorkers = 8
	recordTimeout = 60 * time.Second
	// idleTimeout ends a body that delivers no byte for this long.
	idleTimeout = 2 * time.Minute
	// bulkChunkMin and bulkChunkMax bound one Range request of the
	// archive, and feedChunkMin and feedChunkMax one of the change feed.
	bulkChunkMin = 256 << 10
	bulkChunkMax = 8 << 20
	feedChunkMin = 4 << 10
	feedChunkMax = 1 << 20
	// memberMaxBytes bounds one decompressed advisory.
	memberMaxBytes = 8 << 20
	// A full check deletes at most max(deletionCapMin, deletionCapFraction
	// of the advisories with rows) unless an operator asked for it.
	deletionCapMin      = 100
	deletionCapFraction = 0.01
	// archiveCostFactor: when the pending records would cost more than this
	// share of the archive's block, the block is streamed instead.
	archiveCostFactor = 0.7
	// importSlice bounds one stretch of import work, so the checks of other
	// ecosystems are never starved.
	importSlice = 10 * time.Minute
	// importRetry is how long an import that moved nothing forward waits
	// before it runs again; one that did continues at once.
	importRetry = time.Minute
	// archiveOnlyCheckEvery is how often a source without a change feed is
	// checked.
	archiveOnlyCheckEvery = 24 * time.Hour
	// A source publishes no change feed once its feed answered 404 at the
	// last two checks, at least feedMissingChecks checks in a row failed,
	// and none read the feed for feedMissingFor. A shorter outage, as from a
	// mirror being updated or a CDN or proxy answering 404 for a while, only
	// fails its checks.
	feedMissingChecks = 3
	feedMissingFor    = 24 * time.Hour
	// unresolvedRuns is how many runs an unresolved record holds the
	// cursor.
	unresolvedRuns = 3
)

// osvName is the dataset's directory for an ecosystem.
func osvName(ecosystem string) string { return ecosystemcatalog.OSVNameFor(ecosystem) }

// SyncedEcosystems returns the depsilo ecosystem names the dataset
// covers, in stable order (for status displays and tests).
func SyncedEcosystems() []string {
	definitions := ecosystemcatalog.MaliciousDatasetDefinitions()
	names := make([]string, 0, len(definitions))
	for _, definition := range definitions {
		names = append(names, definition.Name)
	}
	return names
}

// ServedEcosystems returns the dataset ecosystems this instance serves, in
// SyncedEcosystems order: the active adapters that have a dataset, plus pypi
// when extra indexes exist, because every extra:* index canonicalizes to
// pypi. The active set is fixed until restart.
func ServedEcosystems(active []string, extraIndexes bool) []string {
	activeSet := make(map[string]bool, len(active))
	for _, ecosystem := range active {
		activeSet[CanonicalEcosystem(ecosystem)] = true
	}
	if extraIndexes {
		activeSet["pypi"] = true
	}
	served := make([]string, 0, len(activeSet))
	for _, ecosystem := range SyncedEcosystems() {
		if activeSet[ecosystem] {
			served = append(served, ecosystem)
		}
	}
	return served
}

// NormalizeName maps a valid package name through the same ecosystem dialect
// used by Package Rules. Invalid names return ""; production paths call the
// strict helper below so malformed advisory/request identities are observable.
func NormalizeName(ecosystem, name string) string {
	normalized, _ := normalizeNameStrict(ecosystem, name)
	return normalized
}

func normalizeNameStrict(ecosystem, name string) (string, error) {
	dialect, err := packagepolicy.DialectFor(CanonicalEcosystem(ecosystem))
	if err != nil {
		return "", err
	}
	return dialect.NormalizePackageName(name)
}

// normalizeVersionStrict maps a request-side version to the dataset's dialect
// spelling, rejecting invalid versions instead of guessing. Go advisories omit
// the GOPROXY "v" prefix, so it is removed before validation.
func normalizeVersionStrict(ecosystem, version string) (string, error) {
	if version == "" {
		return "", nil
	}
	ecosystem = CanonicalEcosystem(ecosystem)
	if ecosystem == "go" {
		version = strings.TrimPrefix(version, "v")
	}
	return packagepolicy.NormalizeVersion(ecosystem, version)
}

// CanonicalEcosystem maps adapter-reported ecosystem names onto the
// blocklist's canonical set. Extra PyPI-compatible indexes report
// "extra:<name>" (their own quarantine identity) but speak the PyPI
// protocol — malware in the dataset's PyPI section applies to them
// too (v0.8.0 review finding: extra indexes bypassed the gate).
func CanonicalEcosystem(ecosystem string) string {
	canonical := strings.ToLower(ecosystem)
	if strings.HasPrefix(canonical, "extra:") {
		return "pypi"
	}
	return canonical
}

// IsSyncedEcosystem reports whether the dataset covers the ecosystem —
// used by the admin API to reject overrides that could never match.
func IsSyncedEcosystem(ecosystem string) bool {
	definition, ok := ecosystemcatalog.Lookup(CanonicalEcosystem(ecosystem))
	return ok && definition.MaliciousDataset
}
