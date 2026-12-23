package packagekey

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestIdentityOfPrefersTheEstablishedIdentityOfTheArtifact(t *testing.T) {
	ctx := WithIdentity(context.Background(), Identity{Ecosystem: "composer", Package: "acme/tool", Version: "v1.2.0"})

	for _, test := range []struct {
		name, adapter, key string
		want               Identity
	}{
		{"the artifact", "composer", "composer/dist/acme/tool/v1.2.0/0a1b2c.zip", Identity{"composer", "acme/tool", "v1.2.0"}},
		{"metadata read on the way", "composer", "composer/p2/acme/other.json", Identity{"composer", "acme/other", ""}},
		{"another ecosystem", "cargo", "cargo/crates/serde/1.0.0.crate", Identity{"cargo", "serde", "1.0.0"}},
	} {
		if got := IdentityOf(ctx, test.adapter, test.key); got != test.want {
			t.Errorf("%s: IdentityOf = %+v, want %+v", test.name, got, test.want)
		}
	}
}

func TestWithIdentityIgnoresAnIncompleteIdentity(t *testing.T) {
	for _, identity := range []Identity{
		{Package: "fixture", Version: "1.0.0"},
		{Ecosystem: "npm", Version: "1.0.0"},
		{Ecosystem: "npm", Package: "fixture"},
	} {
		if got, ok := IdentityFrom(WithIdentity(context.Background(), identity)); ok {
			t.Errorf("incomplete identity was carried: %+v", got)
		}
	}
}

// Name and version come from one reading of the key: a file name whose
// separator also occurs inside the name or the version is split where the
// ecosystem's format says, and a document that names no version has none.
func TestIdentityReadFromTheKey(t *testing.T) {
	for _, test := range []struct{ adapter, key, name, version string }{
		{"conda", "conda/conda-forge/linux-64/scikit-learn-1.3.0-py311hc009520_1.conda", "scikit-learn", "1.3.0"},
		{"conda", "conda/pkgs/main/noarch/at-spi-devel-cos7-ppc64le-1.32.0-hdf0574f_102.tar.bz2", "at-spi-devel-cos7-ppc64le", "1.32.0"},
		{"conda", "conda/conda-forge/linux-64/repodata.json", "", ""},
		{"rubygems", "rubygems/gems/nokogiri-1.16.5-x86_64-linux.gem", "nokogiri", "1.16.5"},
		{"rubygems", "rubygems/gems/RedCloth-4.1.1-x86-mswin32-60.gem", "RedCloth", "4.1.1"},
		{"rubygems", "rubygems/gems/pico_phone-0.9.0-85156004.gem", "pico_phone", "0.9.0"},
		{"rubygems", "rubygems/quick/Marshal.4.8/rake-13.1.0.gemspec.rz", "rake", "13.1.0"},
		{"rubygems", "rubygems/info/nokogiri", "nokogiri", ""},
		{"helm", "helm/cert-manager-v1.18.1.tgz", "cert-manager", "v1.18.1"},
		{"helm", "helm/cert-manager-v0.15-alpha.3.tgz", "cert-manager", "v0.15-alpha.3"},
		{"helm", "helm/app-2048-0.1.tgz", "app-2048", "0.1"},
		{"helm", "helm/app-2048-1.2.3.4.tgz", "app-2048", "1.2.3.4"},
		{"helm", "helm/legacy-chart-5.tgz", "legacy-chart", "5"},
		{"rubygems", "rubygems/gems/foo-1.0-wasm32-wasi.gem", "foo", "1.0"},
		{"rubygems", "rubygems/gems/foo-1.0-hpux-11.gem", "foo", "1.0"},
		{"alpine", "alpine/v3.23/main/x86_64/foo-1.2.3.apk", "foo", "1.2.3"},
		{"nuget", "nuget/v3/package/serilog/index.json", "serilog", ""},
		{"nuget", "nuget/v3/package/serilog/3.1.1/serilog.nuspec", "serilog", "3.1.1"},
		{"nuget", "nuget/v3-flatcontainer/serilog/index.json", "serilog", ""},
		{"nuget", "nuget/v3/index.json", "", ""},
		{"alpine", "alpine/v3.23/community/x86_64/kicad-library-3d-10.0.8-r0.apk", "kicad-library-3d", "10.0.8-r0"},
		{"npm", "npm-exact-v1/a-b/-/a-b-1.0.0-rc.1.tgz", "a-b", "1.0.0-rc.1"},
		{"go", "go/github.com/gin-gonic/gin/@v/list", "github.com/gin-gonic/gin", ""},
		{"maven", "maven/org/slf4j/slf4j-api/maven-metadata.xml", "", ""},
		{"nuget", "nuget/v3-flatcontainer/serilog/3.1.1/serilog.3.1.1.nupkg", "serilog", "3.1.1"},
		{"nuget", "nuget/v3/package/newtonsoft.json/13.0.3/newtonsoft.json.13.0.3.nupkg", "newtonsoft.json", "13.0.3"},
		{"apt", "apt/debian/pool/main/g/gcc-12/libstdc++6_12.2.0-14_amd64.deb", "libstdc++6", "12.2.0-14"},
		{"docker", "docker/hub/manifests/library/nginx/latest", "library/nginx", "latest"},
		{"docker", "docker/hub/manifests/library/nginx/sha256__0a1b", "library/nginx", "sha256:0a1b"},
		{"docker", "docker/hub/blobs/sha256__0a1b", "", ""},
		{"composer", "composer/dist/monolog/monolog/3.8.1/0a1b2c.zip", "monolog/monolog", ""},
		// One project has one name, however its files spell it.
		{"pypi", "pypi/files/packages/ab/cd/Typing_Extensions-4.12.2-py3-none-any.whl", "typing-extensions", "4.12.2"},
		{"pypi", "pypi/files/packages/ab/cd/scikit-learn-1.3.0.tar.gz", "", ""},
		{"extra:mock", "extra:mock/files/torch-2.1.0+cu121-py3-none-any.whl", "torch", "2.1.0+cu121"},
		{"extra:mock", "extra:mock/simple/torch/_signed/v3/0a1b/index.html", "torch", ""},
		{"extra:pytorch", "extra:pytorch/channels/cu121/simple/torch/index.html", "torch", ""},
	} {
		if name, version := ExtractName(test.adapter, test.key), ExtractVersion(test.adapter, test.key); name != test.name || version != test.version {
			t.Errorf("%s = (%q, %q), want (%q, %q)", test.key, name, version, test.name, test.version)
		}
	}
}

// A client chooses the file name, so reading it must stay cheap whatever its
// length: a search over every hyphen once took seconds for 64 KB.
func TestIdentityOfAHugeFileNameIsNotSearched(t *testing.T) {
	for adapter, key := range map[string]string{
		"helm":     "helm/a" + strings.Repeat("-1", 500_000) + "!.tgz",
		"rubygems": "rubygems/gems/a" + strings.Repeat("-1-x86", 200_000) + "\n.gem",
		"npm":      "npm-exact-v1/pkg/-/a" + strings.Repeat("-1.1.1", 200_000) + "!.tgz",
		"alpine":   "alpine/v3.23/main/x86_64/a" + strings.Repeat("-1-r1", 200_000) + "!.apk",
		"conda":    "conda/main/noarch/a" + strings.Repeat("-1", 500_000) + "!.conda",
		"pypi":     "pypi/files/a" + strings.Repeat("-1", 500_000) + ".whl",
	} {
		started := time.Now()
		ExtractName(adapter, key)
		ExtractVersion(adapter, key)
		if elapsed := time.Since(started); elapsed > 2*time.Second {
			t.Errorf("%s: a 1 MB file name took %s", adapter, elapsed)
		}
	}
}
