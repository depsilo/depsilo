package ecosystem

import (
	"net/url"
	"strings"
)

// BuiltinPriority is the priority of every built-in Upstream. Upstreams of
// equal priority form one group in which Depsilo keeps the first-listed
// member unless another answers at least twice as fast, so a row an operator
// adds at a lower number is tried strictly first and one at a higher number
// is a strict fallback.
const BuiltinPriority = 10

// DefaultUpstream is a built-in Upstream. An instance without a config file
// serves from these, and an ecosystem whose config sets builtin_upstreams
// keeps them current across releases.
type DefaultUpstream struct {
	Name     string `json:"name"`
	URL      string `json:"url"`
	Priority int    `json:"priority"`
	// Repos lists the repositories (first path segments) the Upstream serves;
	// empty serves every repository. Only APT uses it.
	Repos []string `json:"repos,omitempty"`
	// ForwardCredentials trusts the Upstream with the credentials clients
	// send. Only the official Hugging Face Hub has it.
	ForwardCredentials bool `json:"forward_credentials,omitempty"`
	// Official marks the project's own source, as opposed to a mirror.
	Official bool `json:"official,omitempty"`
}

// Every ecosystem with a mainland-China mirror lists it first and the official
// source beside it at the same priority; NuGet has only the official source. Depsilo measures both from where it
// runs: the mirror keeps the lead unless the official source answers at least
// twice as fast, so the same list serves mainland China and everywhere else.
// Members of one group must serve one repository. Helm has no built-in: no
// public chart repository is both current and a single catalog.
var defaultUpstreams = map[string][]DefaultUpstream{
	"pypi": {
		{Name: "tuna", URL: "https://pypi.tuna.tsinghua.edu.cn", Priority: BuiltinPriority},
		{Name: "official", URL: "https://pypi.org", Priority: BuiltinPriority, Official: true},
	},
	"apt": {
		{Name: "tuna", URL: "https://mirrors.tuna.tsinghua.edu.cn", Priority: BuiltinPriority},
		{Name: "aliyun", URL: "https://mirrors.aliyun.com", Priority: BuiltinPriority},
		{Name: "debian", URL: "https://deb.debian.org", Priority: BuiltinPriority, Repos: []string{"debian", "debian-security"}, Official: true},
		// archive.ubuntu.com also carries the -security pockets.
		{Name: "ubuntu", URL: "https://archive.ubuntu.com", Priority: BuiltinPriority, Repos: []string{"ubuntu"}, Official: true},
		{Name: "ubuntu-ports", URL: "https://ports.ubuntu.com", Priority: BuiltinPriority, Repos: []string{"ubuntu-ports"}, Official: true},
	},
	"npm": {
		{Name: "npmmirror", URL: "https://registry.npmmirror.com", Priority: BuiltinPriority},
		{Name: "official", URL: "https://registry.npmjs.org", Priority: BuiltinPriority, Official: true},
	},
	"go": {
		{Name: "goproxy-cn", URL: "https://goproxy.cn", Priority: BuiltinPriority},
		{Name: "official", URL: "https://proxy.golang.org", Priority: BuiltinPriority, Official: true},
	},
	"cargo": {
		{Name: "rsproxy", URL: "https://rsproxy.cn/index/", Priority: BuiltinPriority},
		{Name: "crates-io", URL: "https://index.crates.io", Priority: BuiltinPriority, Official: true},
	},
	"maven": {
		{Name: "aliyun", URL: "https://maven.aliyun.com/repository/public", Priority: BuiltinPriority},
		{Name: "central", URL: "https://repo.maven.apache.org/maven2/", Priority: BuiltinPriority, Official: true},
	},
	"rubygems": {
		{Name: "tuna", URL: "https://mirrors.tuna.tsinghua.edu.cn/rubygems/", Priority: BuiltinPriority},
		{Name: "rubygems", URL: "https://rubygems.org", Priority: BuiltinPriority, Official: true},
	},
	"composer": {
		{Name: "aliyun", URL: "https://mirrors.aliyun.com/composer/", Priority: BuiltinPriority},
		{Name: "packagist", URL: "https://repo.packagist.org", Priority: BuiltinPriority, Official: true},
	},
	"nuget": {
		{Name: "nuget", URL: "https://api.nuget.org", Priority: BuiltinPriority, Official: true},
	},
	"conda": {
		{Name: "tuna", URL: "https://mirrors.tuna.tsinghua.edu.cn/anaconda", Priority: BuiltinPriority},
		{Name: "official", URL: "https://repo.anaconda.com", Priority: BuiltinPriority, Official: true},
	},
	"cran": {
		{Name: "tuna", URL: "https://mirrors.tuna.tsinghua.edu.cn/CRAN", Priority: BuiltinPriority},
		{Name: "cloud-r", URL: "https://cloud.r-project.org", Priority: BuiltinPriority, Official: true},
	},
	"alpine": {
		{Name: "tuna", URL: "https://mirrors.tuna.tsinghua.edu.cn/alpine", Priority: BuiltinPriority},
		{Name: "official", URL: "https://dl-cdn.alpinelinux.org/alpine", Priority: BuiltinPriority, Official: true},
	},
	"huggingface": {
		// hf-mirror.com is a community mirror: it serves public files and
		// never receives the tokens clients send.
		{Name: "hf-mirror", URL: "https://hf-mirror.com", Priority: BuiltinPriority},
		{Name: "official", URL: "https://huggingface.co", Priority: BuiltinPriority, ForwardCredentials: true, Official: true},
	},
}

// DefaultUpstreams returns a copy of the built-in Upstreams for name in
// declared order, or nil when the ecosystem has none.
func DefaultUpstreams(name string) []DefaultUpstream {
	upstreams := defaultUpstreams[name]
	if len(upstreams) == 0 {
		return nil
	}
	out := make([]DefaultUpstream, len(upstreams))
	for index, upstream := range upstreams {
		upstream.Repos = append([]string(nil), upstream.Repos...)
		out[index] = upstream
	}
	return out
}

// BuiltinPosition returns the declared position of a built-in Upstream within
// its ecosystem. Selection uses it as the order of equal-priority members.
func BuiltinPosition(ecosystem, name string) (int, bool) {
	for index, upstream := range defaultUpstreams[ecosystem] {
		if upstream.Name == name {
			return index, true
		}
	}
	return 0, false
}

// IsOfficialURL reports whether rawURL names the official source of a
// built-in for the ecosystem, comparing scheme, host and path without a
// trailing slash.
func IsOfficialURL(ecosystem, rawURL string) bool {
	want := normalizedOrigin(rawURL)
	if want == "" {
		return false
	}
	for _, upstream := range defaultUpstreams[ecosystem] {
		if upstream.Official && normalizedOrigin(upstream.URL) == want {
			return true
		}
	}
	return false
}

// OfficialCredentialURL is the only Upstream URL that is trusted with client
// credentials unless an operator says otherwise: the official Hugging Face
// Hub.
const OfficialCredentialURL = "https://huggingface.co"

// DefaultForwardCredentials reports whether an Upstream at rawURL receives
// client credentials when its configuration does not say: true only for the
// official Hugging Face Hub.
func DefaultForwardCredentials(ecosystem, rawURL string) bool {
	definition, ok := Lookup(ecosystem)
	return ok && definition.CredentialForwarding && normalizedOrigin(rawURL) == normalizedOrigin(OfficialCredentialURL)
}

func normalizedOrigin(rawURL string) string {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed.Host == "" {
		return ""
	}
	return strings.ToLower(parsed.Scheme) + "://" + strings.ToLower(parsed.Host) + strings.TrimRight(parsed.Path, "/")
}
