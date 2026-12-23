// Package ecosystem owns the canonical metadata for package ecosystems that
// Depsilo understands. Protocol implementations still live in their adapter
// packages; this catalog keeps capability checks and stable iteration order in
// one dependency-free place.
package ecosystem

// ReleaseAgeEvidence says what an ecosystem's adapter can prove about when an
// artifact was published, and so whether a minimum release age may govern it.
// Record evidence here only with the adapter code and its wiring in
// internal/server that supplies it: the startup check accepts a positive
// threshold on the strength of this value.
type ReleaseAgeEvidence int

const (
	// ReleaseAgeNone means no publish time is bound to the artifact, so a
	// positive threshold is refused at startup.
	ReleaseAgeNone ReleaseAgeEvidence = iota
	// ReleaseAgeSourceBound means the serving Upstream's own metadata states
	// the publish time of the exact artifact.
	ReleaseAgeSourceBound
	// ReleaseAgeApproximate means the serving Upstream's Last-Modified stands
	// in for the publish time. The operator acknowledges the weaker timestamp
	// in supply_chain.approximate_sources.
	ReleaseAgeApproximate
	// ReleaseAgeFirstObserved means the age starts when this instance first
	// saw the artifact's digest. The operator acknowledges it in
	// supply_chain.observation_sources.
	ReleaseAgeFirstObserved
)

// Definition describes one ecosystem and the features that apply to it.
//
// StandardUpstreams means the ecosystem uses config.AdapterConfig and the
// upstream control-plane bootstrap. Docker deliberately does not: registries
// have a different configuration model.
//
// AvailableInSetup describes the ecosystems that the first-run wizard can
// persist. Docker uses a separate registries model that the setup payload
// cannot express; Admin enables it instead.
// RuleEnforcement means request paths can be mapped to an unambiguous package
// identity by the package-policy middleware.
//
// ProbePath is the HEAD target, relative to an Upstream URL, that active
// health checks time. It is a real protocol path, so a mirror that redirects
// or answers slowly for real requests is measured the way clients see it.
// RepoScopedUpstreams means an Upstream may list the repositories (the first
// path segment) it serves, as APT's Debian and Ubuntu sources do.
// CredentialForwarding means an Upstream may be trusted with the credentials
// that clients send (forward_credentials).
type Definition struct {
	Name                 string
	Route                string
	StandardUpstreams    bool
	AvailableInSetup     bool
	RuleEnforcement      bool
	OSVName              string
	MaliciousDataset     bool
	ProbePath            string
	RepoScopedUpstreams  bool
	CredentialForwarding bool
	ReleaseAge           ReleaseAgeEvidence
}

var definitions = [...]Definition{
	{Name: "pypi", Route: "/pypi", StandardUpstreams: true, AvailableInSetup: true, RuleEnforcement: true, OSVName: "PyPI", MaliciousDataset: true, ProbePath: "simple/pip/", ReleaseAge: ReleaseAgeSourceBound},
	{Name: "apt", Route: "/apt", StandardUpstreams: true, AvailableInSetup: true, RuleEnforcement: true, OSVName: "Debian", ProbePath: "debian/dists/", RepoScopedUpstreams: true},
	{Name: "npm", Route: "/npm", StandardUpstreams: true, AvailableInSetup: true, RuleEnforcement: true, OSVName: "npm", MaliciousDataset: true, ProbePath: "npm", ReleaseAge: ReleaseAgeSourceBound},
	{Name: "go", Route: "/go", StandardUpstreams: true, AvailableInSetup: true, RuleEnforcement: true, OSVName: "Go", MaliciousDataset: true, ProbePath: "golang.org/x/mod/@v/list"},
	{Name: "cargo", Route: "/crates", StandardUpstreams: true, AvailableInSetup: true, RuleEnforcement: true, OSVName: "crates.io", MaliciousDataset: true, ProbePath: "config.json", ReleaseAge: ReleaseAgeSourceBound},
	{Name: "maven", Route: "/maven", StandardUpstreams: true, AvailableInSetup: true, RuleEnforcement: true, OSVName: "Maven", MaliciousDataset: true, ProbePath: "org/apache/maven/maven-core/maven-metadata.xml", ReleaseAge: ReleaseAgeApproximate},
	{Name: "rubygems", Route: "/rubygems", StandardUpstreams: true, AvailableInSetup: true, OSVName: "RubyGems", MaliciousDataset: true, ProbePath: "info/rake", ReleaseAge: ReleaseAgeSourceBound},
	{Name: "composer", Route: "/composer", StandardUpstreams: true, AvailableInSetup: true, RuleEnforcement: true, OSVName: "Packagist", MaliciousDataset: true, ProbePath: "packages.json", ReleaseAge: ReleaseAgeSourceBound},
	{Name: "nuget", Route: "/nuget", StandardUpstreams: true, AvailableInSetup: true, RuleEnforcement: true, OSVName: "NuGet", MaliciousDataset: true, ProbePath: "v3/index.json", ReleaseAge: ReleaseAgeSourceBound},
	{Name: "conda", Route: "/conda", StandardUpstreams: true, AvailableInSetup: true, RuleEnforcement: true, ProbePath: "pkgs/main/noarch/repodata.json", ReleaseAge: ReleaseAgeApproximate},
	{Name: "cran", Route: "/cran", StandardUpstreams: true, AvailableInSetup: true, RuleEnforcement: true, OSVName: "CRAN", ProbePath: "src/contrib/PACKAGES", ReleaseAge: ReleaseAgeApproximate},
	{Name: "alpine", Route: "/alpine", StandardUpstreams: true, AvailableInSetup: true, RuleEnforcement: true, ProbePath: "latest-stable/main/x86_64/APKINDEX.tar.gz", ReleaseAge: ReleaseAgeApproximate},
	{Name: "helm", Route: "/helm", StandardUpstreams: true, AvailableInSetup: true, ProbePath: "index.yaml", ReleaseAge: ReleaseAgeApproximate},
	{Name: "huggingface", Route: "/huggingface", StandardUpstreams: true, AvailableInSetup: true, ProbePath: "api/models/google-bert/bert-base-uncased", CredentialForwarding: true},
	{Name: "docker", Route: "/v2", ReleaseAge: ReleaseAgeFirstObserved},
}

// The malicious-package status API has historically exposed this order. Keep
// it stable independently of the proxy registration order above.
var maliciousDatasetOrder = [...]string{
	"npm", "pypi", "cargo", "rubygems", "composer", "nuget", "go", "maven",
}

// All returns every known ecosystem in stable proxy registration order.
func All() []Definition {
	out := make([]Definition, len(definitions))
	copy(out, definitions[:])
	return out
}

// Lookup returns the canonical definition for name.
func Lookup(name string) (Definition, bool) {
	for _, definition := range definitions {
		if definition.Name == name {
			return definition, true
		}
	}
	return Definition{}, false
}

// StandardUpstreamDefinitions returns ecosystems that participate in the
// shared upstream bootstrap, in stable order.
func StandardUpstreamDefinitions() []Definition {
	return matching(func(definition Definition) bool { return definition.StandardUpstreams })
}

// SetupDefinitions returns ecosystems that the first-run wizard can persist,
// in stable order.
func SetupDefinitions() []Definition {
	return matching(func(definition Definition) bool { return definition.AvailableInSetup })
}

// RuleDefinitions returns ecosystems whose request paths expose a package and
// version identity precise enough for package policy enforcement.
func RuleDefinitions() []Definition {
	return matching(func(definition Definition) bool { return definition.RuleEnforcement })
}

// MaliciousDatasetDefinitions returns ecosystems covered by OSV's malicious
// package archives, preserving the status API's historical order.
func MaliciousDatasetDefinitions() []Definition {
	out := make([]Definition, 0, len(maliciousDatasetOrder))
	for _, name := range maliciousDatasetOrder {
		definition, ok := Lookup(name)
		if ok && definition.MaliciousDataset {
			out = append(out, definition)
		}
	}
	return out
}

// OSVNameFor returns the OSV ecosystem name for a Depsilo adapter name. An
// empty result means OSV queries are not supported for that ecosystem.
func OSVNameFor(name string) string {
	definition, ok := Lookup(name)
	if !ok {
		return ""
	}
	return definition.OSVName
}

// NameForOSV returns the Depsilo adapter name for an OSV ecosystem name.
func NameForOSV(osvName string) string {
	for _, definition := range definitions {
		if definition.OSVName == osvName && osvName != "" {
			return definition.Name
		}
	}
	return ""
}

func matching(include func(Definition) bool) []Definition {
	out := make([]Definition, 0, len(definitions))
	for _, definition := range definitions {
		if include(definition) {
			out = append(out, definition)
		}
	}
	return out
}
