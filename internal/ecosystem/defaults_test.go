package ecosystem

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// setupDefaultsTS is the wizard's copy of DefaultUpstreams. This test writes
// it when DEPSILO_UPDATE_GENERATED=1 (make generate) and fails when it is stale.
var setupDefaultsTS = filepath.Join("..", "..", "web", "src", "lib", "generated", "setupUpstreamDefaults.ts")

// withoutBuiltins lists the setup ecosystems that ship no built-in Upstream:
// an operator who enables Helm adds the chart repository to serve.
var withoutBuiltins = map[string]bool{"helm": true}

func TestEverySetupEcosystemHasBuiltInDefaultsAndNoOtherDoes(t *testing.T) {
	for _, definition := range All() {
		upstreams := DefaultUpstreams(definition.Name)
		wantDefaults := definition.AvailableInSetup && !withoutBuiltins[definition.Name]
		if wantDefaults != (len(upstreams) > 0) {
			t.Fatalf("%s: AvailableInSetup=%v but %d default Upstreams", definition.Name, definition.AvailableInSetup, len(upstreams))
		}
		names := make(map[string]bool, len(upstreams))
		official := false
		for index, upstream := range upstreams {
			if upstream.Priority != BuiltinPriority {
				t.Fatalf("%s/%s: priority %d, want BuiltinPriority %d (one measured group)", definition.Name, upstream.Name, upstream.Priority, BuiltinPriority)
			}
			if !strings.HasPrefix(upstream.URL, "https://") {
				t.Fatalf("%s/%s: URL %q is not https", definition.Name, upstream.Name, upstream.URL)
			}
			if names[upstream.Name] {
				t.Fatalf("%s: duplicate built-in name %q", definition.Name, upstream.Name)
			}
			names[upstream.Name] = true
			official = official || upstream.Official
			if position, ok := BuiltinPosition(definition.Name, upstream.Name); !ok || position != index {
				t.Fatalf("%s/%s: BuiltinPosition = %d, %v; want %d, true", definition.Name, upstream.Name, position, ok, index)
			}
			if upstream.Official != IsOfficialURL(definition.Name, upstream.URL+"/") {
				t.Fatalf("%s/%s: IsOfficialURL disagrees with Official=%v", definition.Name, upstream.Name, upstream.Official)
			}
		}
		if len(upstreams) > 0 && !official {
			t.Fatalf("%s: no built-in is marked as the official source", definition.Name)
		}
	}
	if len(defaultUpstreams)+len(withoutBuiltins) != len(SetupDefinitions()) {
		t.Fatalf("defaults name %d ecosystems, setup offers %d", len(defaultUpstreams), len(SetupDefinitions()))
	}
}

func TestOnlyTheOfficialHubReceivesClientCredentialsByDefault(t *testing.T) {
	for _, definition := range All() {
		for _, upstream := range DefaultUpstreams(definition.Name) {
			want := definition.Name == "huggingface" && upstream.URL == "https://huggingface.co"
			if upstream.ForwardCredentials != want {
				t.Fatalf("%s/%s: ForwardCredentials = %v, want %v", definition.Name, upstream.Name, upstream.ForwardCredentials, want)
			}
			if got := DefaultForwardCredentials(definition.Name, upstream.URL); got != want {
				t.Fatalf("DefaultForwardCredentials(%s, %s) = %v, want %v", definition.Name, upstream.URL, got, want)
			}
		}
	}
	for _, rawURL := range []string{"https://huggingface.co/", "HTTPS://HuggingFace.co"} {
		if !DefaultForwardCredentials("huggingface", rawURL) {
			t.Fatalf("DefaultForwardCredentials(huggingface, %q) = false", rawURL)
		}
	}
	for _, rawURL := range []string{"http://huggingface.co", "https://huggingface.co.evil.example", "https://hf-mirror.com", "https://huggingface.co/mirror"} {
		if DefaultForwardCredentials("huggingface", rawURL) {
			t.Fatalf("DefaultForwardCredentials(huggingface, %q) = true", rawURL)
		}
	}
	if DefaultForwardCredentials("pypi", "https://huggingface.co") {
		t.Fatal("an ecosystem without credential forwarding derived it from the URL")
	}
}

func TestOnlyAPTBuiltinsAreScopedAndTheOfficialsSplitTheRepositories(t *testing.T) {
	covered := map[string]string{}
	for _, definition := range All() {
		for _, upstream := range DefaultUpstreams(definition.Name) {
			if len(upstream.Repos) == 0 {
				continue
			}
			if definition.Name != "apt" || !definition.RepoScopedUpstreams {
				t.Fatalf("%s/%s: repos outside APT", definition.Name, upstream.Name)
			}
			if !upstream.Official {
				t.Fatalf("apt/%s: a scoped built-in that is not an official source", upstream.Name)
			}
			for _, repo := range upstream.Repos {
				if owner, taken := covered[repo]; taken {
					t.Fatalf("apt repository %q is served by both %s and %s", repo, owner, upstream.Name)
				}
				covered[repo] = upstream.Name
			}
		}
	}
	for _, repo := range []string{"debian", "debian-security", "ubuntu", "ubuntu-ports"} {
		if covered[repo] == "" {
			t.Fatalf("no official APT built-in serves %q", repo)
		}
	}
}

func TestHelmShipsNoBuiltInRepository(t *testing.T) {
	if upstreams := DefaultUpstreams("helm"); len(upstreams) != 0 {
		t.Fatalf("helm built-ins = %+v, want none", upstreams)
	}
	definition, ok := Lookup("helm")
	if !ok || !definition.AvailableInSetup {
		t.Fatalf("setup must still offer helm: %+v", definition)
	}
}

func TestDefaultUpstreamsReturnsACopy(t *testing.T) {
	DefaultUpstreams("pypi")[0].URL = "https://changed.example"
	if got := DefaultUpstreams("pypi")[0].URL; got == "https://changed.example" {
		t.Fatal("DefaultUpstreams exposed the shared slice")
	}
	DefaultUpstreams("apt")[2].Repos[0] = "changed"
	if got := DefaultUpstreams("apt")[2].Repos; slices.Contains(got, "changed") {
		t.Fatal("DefaultUpstreams exposed the shared repos slice")
	}
}

func TestSetupWizardDefaultsAreGeneratedFromTheCatalog(t *testing.T) {
	want := renderSetupDefaultsTS(t)
	if os.Getenv("DEPSILO_UPDATE_GENERATED") == "1" {
		if err := os.WriteFile(setupDefaultsTS, []byte(want), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(setupDefaultsTS)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != want {
		t.Fatalf("%s is stale; run make generate", setupDefaultsTS)
	}
}

func renderSetupDefaultsTS(t *testing.T) string {
	t.Helper()
	type entry struct {
		Key       string            `json:"key"`
		Upstreams []DefaultUpstream `json:"upstreams"`
	}
	entries := make([]entry, 0, len(SetupDefinitions()))
	for _, definition := range SetupDefinitions() {
		upstreams := DefaultUpstreams(definition.Name)
		if upstreams == nil {
			upstreams = []DefaultUpstream{}
		}
		entries = append(entries, entry{Key: definition.Name, Upstreams: upstreams})
	}
	encoded, err := json.MarshalIndent(entries, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	return "// Code generated from internal/ecosystem/defaults.go by make generate. DO NOT EDIT.\n\n" +
		"export const setupUpstreamDefaults = " + string(encoded) + " as const\n"
}
