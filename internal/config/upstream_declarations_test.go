package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"depsilo/internal/ecosystem"
)

func TestStandardAdapterConfigsCoverTheCatalogInOrder(t *testing.T) {
	definitions := ecosystem.StandardUpstreamDefinitions()
	owners := standardAdapterConfigs(&Config{})
	if len(owners) != len(definitions) {
		t.Fatalf("standardAdapterConfigs lists %d ecosystems, the catalog %d", len(owners), len(definitions))
	}
	for index, definition := range definitions {
		if owners[index].ecosystem != definition.Name {
			t.Fatalf("standardAdapterConfigs[%d] = %s, want %s", index, owners[index].ecosystem, definition.Name)
		}
	}
}

func TestLoadRecordsBuiltinUpstreamsOnlyFromTheFile(t *testing.T) {
	setTestJWTSecret(t)
	path := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(path, []byte("[pypi]\nbuiltin_upstreams = true\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DEPSILO_CONFIG", path)
	t.Setenv("DEPSILO_NPM_BUILTIN_UPSTREAMS", "true")

	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.ExplicitUpstreamEcosystems["pypi"] || !cfg.PyPI.BuiltinUpstreams {
		t.Fatalf("pypi builtin_upstreams from the file was not recorded: %v", cfg.ExplicitUpstreamEcosystems)
	}
	if cfg.ExplicitUpstreamEcosystems["npm"] {
		t.Fatal("an environment-only builtin_upstreams turned npm on")
	}
}

func TestUpstreamDeclarationsAreValidatedAgainstTheCatalog(t *testing.T) {
	for _, test := range []struct {
		name     string
		document string
		want     string
	}{
		{
			name:     "repos outside APT",
			document: "[[pypi.upstreams]]\nname = \"m\"\nurl = \"https://pypi.example\"\npriority = 1\nrepos = [\"debian\"]\n",
			want:     "repos is accepted only on APT Upstreams",
		},
		{
			name:     "invalid repository name",
			document: "[[apt.upstreams]]\nname = \"m\"\nurl = \"https://apt.example\"\npriority = 1\nrepos = [\"Debian/\"]\n",
			want:     `repos entry "Debian/"`,
		},
		{
			name:     "duplicate repository",
			document: "[[apt.upstreams]]\nname = \"m\"\nurl = \"https://apt.example\"\npriority = 1\nrepos = [\"debian\", \"debian\"]\n",
			want:     `repos lists "debian" twice`,
		},
		{
			name:     "forward_credentials outside Hugging Face",
			document: "[[npm.upstreams]]\nname = \"m\"\nurl = \"https://npm.example\"\npriority = 1\nforward_credentials = true\n",
			want:     "forward_credentials is accepted only on Hugging Face Upstreams",
		},
		{
			name:     "credentials over plain http",
			document: "[[huggingface.upstreams]]\nname = \"m\"\nurl = \"http://hf.example\"\npriority = 1\nforward_credentials = true\n",
			want:     "needs an https URL",
		},
		{
			name:     "a row named like a built-in",
			document: "[pypi]\nbuiltin_upstreams = true\n\n[[pypi.upstreams]]\nname = \"tuna\"\nurl = \"https://pypi.example\"\npriority = 1\n",
			want:     `pypi upstream "tuna" has the name of a built-in Upstream`,
		},
		{
			name:     "builtin_upstreams without built-ins or rows",
			document: "[helm]\nbuiltin_upstreams = true\n",
			want:     "helm has no built-in Upstreams; list the repository to serve under [[helm.upstreams]]",
		},
		{
			name:     "unknown share",
			document: "[cache.ecosystem_share_percent]\nleftpad = 10\n",
			want:     `unknown ecosystem "leftpad"`,
		},
		{
			name:     "share out of range",
			document: "[cache.ecosystem_share_percent]\nhuggingface = 0\n",
			want:     "cache.ecosystem_share_percent.huggingface must be between 1 and 100",
		},
		{
			name:     "repos on an extra index",
			document: "[[extra_indexes]]\nname = \"internal\"\npath = \"internal\"\n\n[[extra_indexes.upstreams]]\nname = \"m\"\nurl = \"https://pypi.example\"\npriority = 1\nrepos = [\"debian\"]\n",
			want:     "repos and forward_credentials are not accepted on extra indexes",
		},
		{
			name:     "negative cache size",
			document: "[cache]\nmax_size_gb = -1\n",
			want:     "cache.max_size_gb must not be negative",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, err := decodeConfigDocument([]byte(test.document))
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("decode error = %v, want it to contain %q", err, test.want)
			}
		})
	}
}

func TestUpstreamDeclarationsAcceptScopesTrustAndLoopbackHTTP(t *testing.T) {
	cfg, err := decodeConfigDocument([]byte(`
[apt]
builtin_upstreams = true

[[apt.upstreams]]
name = "campus"
url = "https://apt.example"
priority = 10
repos = [" debian ", "debian-security"]

[[huggingface.upstreams]]
name = "local"
url = "http://127.0.0.1:8080"
priority = 10
forward_credentials = true

[[helm.upstreams]]
name = "charts"
url = "https://charts.example"
priority = 1
`))
	if err != nil {
		t.Fatal(err)
	}
	if got := cfg.APT.Upstreams[0].Repos; len(got) != 2 || got[0] != "debian" {
		t.Fatalf("repos were not normalized: %q", got)
	}
	if cfg.Cache.MaxSizeGB != 0 || cfg.Cache.EcosystemSharePercent["huggingface"] != 60 {
		t.Fatalf("cache defaults = %+v, want automatic size and a 60%% Hugging Face share", cfg.Cache)
	}
	if len(cfg.Alpine.Upstreams) != 0 {
		t.Fatalf("an Alpine default survived: %+v", cfg.Alpine.Upstreams)
	}
}

func TestResolveForwardCredentialsDerivesTheOfficialHubOnly(t *testing.T) {
	yes, no := true, false
	for _, test := range []struct {
		ecosystem, url string
		value          *bool
		want           bool
	}{
		{"huggingface", "https://huggingface.co", nil, true},
		{"huggingface", "https://huggingface.co/", nil, true},
		{"huggingface", "https://hf-mirror.com", nil, false},
		{"huggingface", "https://huggingface.co", &no, false},
		{"huggingface", "https://hf.internal.example", &yes, true},
		{"huggingface", "http://localhost:8080", &yes, true},
		{"pypi", "https://huggingface.co", nil, false},
	} {
		got, err := ResolveForwardCredentials(test.ecosystem, test.url, test.value)
		if err != nil || got != test.want {
			t.Fatalf("ResolveForwardCredentials(%s, %s, %v) = %v, %v; want %v", test.ecosystem, test.url, test.value, got, err, test.want)
		}
	}
	if !ForwardsCredentialsToThirdParty("huggingface", "https://hf.internal.example", true) ||
		ForwardsCredentialsToThirdParty("huggingface", "https://huggingface.co", true) ||
		ForwardsCredentialsToThirdParty("huggingface", "https://hf.internal.example", false) {
		t.Fatal("ForwardsCredentialsToThirdParty misjudged a host")
	}
}
