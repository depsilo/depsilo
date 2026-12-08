package security

import "strings"

// SupportsAutomaticVulnerabilityScanning reports whether an adapter-derived
// cache identity is suitable for an OSV query. APT artifact filenames carry a
// binary package name while Debian OSV records are keyed by source package.
// NuGet flat-container keys are required to be lowercase and therefore discard
// the registry's canonical ID casing. RubyGems platform artifact filenames do
// not expose a reversible name/version/platform boundary. Until registry
// metadata authenticates those identities into cache rows, recording any of
// these derived queries as clean would be a security false negative.
func SupportsAutomaticVulnerabilityScanning(ecosystem string) bool {
	normalized := strings.ToLower(strings.TrimSpace(ecosystem))
	return normalized != "apt" && normalized != "nuget" && normalized != "rubygems" &&
		OSVEcosystem(normalized) != ""
}
