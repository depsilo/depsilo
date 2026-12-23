package config

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strings"

	"depsilo/internal/ecosystem"
)

// MaxUpstreamRepos bounds the repositories one APT Upstream may list.
const MaxUpstreamRepos = 32

var upstreamRepoName = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)

// ValidateUpstreamURL checks the URL of an ordinary Upstream: an absolute
// http or https URL with a host. Depsilo appends each request path to it as
// text, so it has no query and no fragment, not even a bare "?" or "#".
// Setup, the import of config.toml's Upstreams at every start and Admin
// edits all apply this rule, so none of them accepts a URL that the next
// start refuses. The error never repeats the URL, which may hold
// credentials.
func ValidateUpstreamURL(rawURL string) error {
	parsed, err := url.Parse(rawURL)
	if err != nil || !parsed.IsAbs() || parsed.Opaque != "" || parsed.Hostname() == "" ||
		(parsed.Scheme != "http" && parsed.Scheme != "https") || strings.ContainsAny(rawURL, "?#") {
		return errors.New("url must be an http or https URL with a host and no query (?) or fragment (#)")
	}
	return nil
}

// NormalizeUpstreamRepos validates the repositories an Upstream of
// ecosystemName serves and returns them trimmed. Only ecosystems whose
// catalog entry has RepoScopedUpstreams (APT) accept any; an empty list
// serves every repository.
func NormalizeUpstreamRepos(ecosystemName string, repos []string) ([]string, error) {
	if len(repos) == 0 {
		return nil, nil
	}
	definition, ok := ecosystem.Lookup(ecosystemName)
	if !ok || !definition.RepoScopedUpstreams {
		return nil, fmt.Errorf("repos is accepted only on APT Upstreams")
	}
	if len(repos) > MaxUpstreamRepos {
		return nil, fmt.Errorf("repos lists at most %d repositories", MaxUpstreamRepos)
	}
	out := make([]string, 0, len(repos))
	seen := make(map[string]bool, len(repos))
	for _, repo := range repos {
		repo = strings.TrimSpace(repo)
		if !upstreamRepoName.MatchString(repo) {
			return nil, fmt.Errorf("repos entry %q must be a repository name such as \"debian\" or \"ubuntu-ports\" (lowercase letters, digits, '.', '_' and '-')", repo)
		}
		if seen[repo] {
			return nil, fmt.Errorf("repos lists %q twice", repo)
		}
		seen[repo] = true
		out = append(out, repo)
	}
	return out, nil
}

// ResolveForwardCredentials validates forward_credentials for an Upstream of
// ecosystemName at rawURL and returns the effective value. Only ecosystems
// whose catalog entry has CredentialForwarding (Hugging Face) accept it.
// Unset means true exactly for https://huggingface.co. An explicit true
// needs https, or plain http to a loopback host, so a client's token never
// crosses a network in the clear.
func ResolveForwardCredentials(ecosystemName, rawURL string, value *bool) (bool, error) {
	definition, ok := ecosystem.Lookup(ecosystemName)
	if value == nil {
		return ok && ecosystem.DefaultForwardCredentials(ecosystemName, rawURL), nil
	}
	if !ok || !definition.CredentialForwarding {
		return false, errors.New("forward_credentials is accepted only on Hugging Face Upstreams")
	}
	if !*value {
		return false, nil
	}
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed.Host == "" {
		return false, errors.New("forward_credentials needs a valid Upstream URL")
	}
	switch strings.ToLower(parsed.Scheme) {
	case "https":
		return true, nil
	case "http":
		if isLoopbackUpstreamHost(parsed.Hostname()) {
			return true, nil
		}
	}
	return false, errors.New("forward_credentials = true needs an https URL (plain http only to a loopback host), or client tokens would cross the network unencrypted")
}

// ForwardsCredentialsToThirdParty reports whether an Upstream that receives
// client credentials is a host other than the official Hugging Face Hub.
// Depsilo warns about it at every start and in Admin.
func ForwardsCredentialsToThirdParty(ecosystemName, rawURL string, forward bool) bool {
	return forward && !ecosystem.DefaultForwardCredentials(ecosystemName, rawURL)
}

func isLoopbackUpstreamHost(host string) bool {
	host = strings.Trim(host, "[]")
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// validateUpstreamDeclarations checks the per-ecosystem Upstream keys whose
// meaning depends on the catalog: repository scopes, credential trust, the
// built-in names that builtin_upstreams reserves, and the cache shares.
func validateUpstreamDeclarations(cfg *Config) error {
	for _, owner := range standardAdapterConfigs(cfg) {
		reserved := make(map[string]bool)
		if owner.adapter.BuiltinUpstreams {
			defaults := ecosystem.DefaultUpstreams(owner.ecosystem)
			if len(defaults) == 0 && len(owner.adapter.Upstreams) == 0 {
				return fmt.Errorf("%s.builtin_upstreams: %s has no built-in Upstreams; list the repository to serve under [[%s.upstreams]]", owner.ecosystem, owner.ecosystem, owner.ecosystem)
			}
			for _, builtIn := range defaults {
				reserved[builtIn.Name] = true
			}
		}
		for index := range owner.adapter.Upstreams {
			upstream := &owner.adapter.Upstreams[index]
			name := strings.TrimSpace(upstream.Name)
			if reserved[name] {
				return fmt.Errorf("%s upstream %q has the name of a built-in Upstream, which builtin_upstreams = true already provides; rename it or set builtin_upstreams = false", owner.ecosystem, name)
			}
			repos, err := NormalizeUpstreamRepos(owner.ecosystem, upstream.Repos)
			if err != nil {
				return fmt.Errorf("%s upstream %q: %w", owner.ecosystem, name, err)
			}
			upstream.Repos = repos
			if _, err := ResolveForwardCredentials(owner.ecosystem, upstream.URL, upstream.ForwardCredentials); err != nil {
				return fmt.Errorf("%s upstream %q: %w", owner.ecosystem, name, err)
			}
		}
	}
	for name, percent := range cfg.Cache.EcosystemSharePercent {
		if _, ok := ecosystem.Lookup(name); !ok {
			return fmt.Errorf("cache.ecosystem_share_percent: unknown ecosystem %q", name)
		}
		if percent < 1 || percent > 100 {
			return fmt.Errorf("cache.ecosystem_share_percent.%s must be between 1 and 100 (100 means no share limit)", name)
		}
	}
	return nil
}

// StandardAdapter returns the [<ecosystem>] section of a standard ecosystem,
// and false for any other name.
func (cfg *Config) StandardAdapter(ecosystemName string) (AdapterConfig, bool) {
	for _, owner := range standardAdapterConfigs(cfg) {
		if owner.ecosystem == ecosystemName {
			return *owner.adapter, true
		}
	}
	return AdapterConfig{}, false
}

type standardAdapterConfig struct {
	ecosystem string
	adapter   *AdapterConfig
}

// standardAdapterConfigs returns each standard ecosystem's section in
// catalog order.
func standardAdapterConfigs(cfg *Config) []standardAdapterConfig {
	return []standardAdapterConfig{
		{"pypi", &cfg.PyPI},
		{"apt", &cfg.APT},
		{"npm", &cfg.NPM},
		{"go", &cfg.Go},
		{"cargo", &cfg.Cargo},
		{"maven", &cfg.Maven},
		{"rubygems", &cfg.RubyGems},
		{"composer", &cfg.Composer},
		{"nuget", &cfg.NuGet},
		{"conda", &cfg.Conda},
		{"cran", &cfg.CRAN},
		{"alpine", &cfg.Alpine},
		{"helm", &cfg.Helm},
		{"huggingface", &cfg.HuggingFace},
	}
}
