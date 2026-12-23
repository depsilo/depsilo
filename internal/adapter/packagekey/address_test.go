package packagekey

import "testing"

func TestHasFileType(t *testing.T) {
	for path, want := range map[string]bool{
		"a/b.jar": true, "a/b.JAR": true, "a/b.jar/": true, "a/b.jar;x=1": true, "a/b.jar. ": true, "b.jar": true,
		"a/b.jar/c": false, "a/b.jarx": false, "a/b.jar.sha1": false, "": false, "a/": false,
	} {
		if got := HasFileType(path, ".jar"); got != want {
			t.Errorf("HasFileType(%q) = %v", path, got)
		}
	}
}

func TestIsUnidentifiedCranPackage(t *testing.T) {
	for path, want := range map[string]bool{
		"src/contrib/evil.tar.gz":                     true,
		"src/contrib/r-base_4.3.1.orig.tar.gz":        true,
		"src/contrib/dplyr_1.1.4.tar.gz":              false,
		"src/contrib/PACKAGES.gz":                     false,
		"src/base/R-4/R-4.4.1.tar.gz":                 false,
		"bin/linux/ubuntu/r-base_4.3.1.orig.tar.gz":   false,
		"bin/windows/contrib/4.5/not_a_package_1.zip": true,
	} {
		if got := IsUnidentifiedCranPackage(path); got != want {
			t.Errorf("IsUnidentifiedCranPackage(%q) = %v", path, got)
		}
	}
}

func TestCutGemPath(t *testing.T) {
	for _, tc := range []struct {
		path, repository, file string
		ok                     bool
	}{
		{"gems/rails-7.0.0.gem", "", "rails-7.0.0.gem", true},
		{"private/gems/rails-7.0.0.gem", "private", "rails-7.0.0.gem", true},
		{"gems/evil-1.0.0.gem/gems/good-1.0.0.gem", "gems/evil-1.0.0.gem", "good-1.0.0.gem", true},
		{"downloads/rails-7.0.0.gem", "", "", false},
		{"mygems/rails-7.0.0.gem", "", "", false},
		{"rails-7.0.0.gem", "", "", false},
	} {
		repository, file, ok := CutGemPath(tc.path)
		if ok != tc.ok || ok && (repository != tc.repository || file != tc.file) {
			t.Errorf("CutGemPath(%q) = %q, %q, %v", tc.path, repository, file, ok)
		}
	}
}

func TestRepositoryTellsRepositoriesOfOneUpstreamApart(t *testing.T) {
	for _, tc := range []struct{ ecosystem, key, want string }{
		{"apt", "apt/debian/debian/pool/main/t/tool_1.0_amd64.deb", "debian"},
		{"go", "go/example.com/m/@v/v1.0.0.zip", ""},
		{"go", "go/repo-a/example.com/m/@v/v1.0.0.zip", "repo-a/"},
		{"rubygems", "rubygems/gems/foo-1.0.0.gem", ""},
		{"rubygems", "rubygems/private/gems/foo-1.0.0.gem", "private"},
		{"nuget", "nuget/v3-flatcontainer/foo/1.0.0/foo.1.0.0.nupkg", "v3-flatcontainer"},
		{"nuget", "nuget/feed/v3/package/foo/1.0.0/foo.1.0.0.nupkg", "feed/v3/package"},
		{"cran", "cran/src/contrib/Archive/foo/foo_1.0.tar.gz", ""},
		{"cran", "cran/bin/windows/contrib/4.5/foo_1.0.zip", ""},
		{"cran", "cran/internal/src/contrib/foo_1.0.tar.gz", "internal/"},
		{"helm", "helm/app-1.0.0.tgz", ""},
		{"helm", "helm/stable/app-1.0.0.tgz", "stable/"},
		{"maven", "maven/repo-a/org.acme/app/1.0/jars/app.jar", "repo-a/"},
		{"maven", "maven/org/acme/app/1.0/app-1.0.jar", ""},
		{"pypi", "pypi/files/packages/foo-1.0.tar.gz", ""},
	} {
		if got := Repository(tc.ecosystem, tc.key); got != tc.want {
			t.Errorf("Repository(%q, %q) = %q, want %q", tc.ecosystem, tc.key, got, tc.want)
		}
	}
}

func TestDebianPackageNamesWithHyphens(t *testing.T) {
	for file, want := range map[string][2]string{
		"tool_1.0_amd64.deb":              {"tool", "1.0"},
		"elasticsearch-8.0.0-amd64.deb":   {"elasticsearch", "8.0.0"},
		"metricbeat-oss-8.5.0-x86_64.deb": {"metricbeat-oss", "8.5.0"},
		"evil-1.0.deb":                    {"evil", "1.0"},
		"tool.deb":                        {"tool", ""},
	} {
		key := "apt/repo/pool/" + file
		if name, version := ExtractName("apt", key), ExtractVersion("apt", key); name != want[0] || version != want[1] {
			t.Errorf("%s = %q %q, want %q", file, name, version, want)
		}
	}
}

func TestDecodeGoModulePath(t *testing.T) {
	for escaped, want := range map[string]string{
		"github.com/!azure/sdk":              "github.com/Azure/sdk",
		"cached-only/example.com/evil":       "example.com/evil",
		"repository/go-group/github.com/a/b": "github.com/a/b",
		"example.com/a/example.org/b":        "example.com/a/example.org/b",
		"mycorp/tool":                        "",
		"example.com/EVIL":                   "",
		"":                                   "",
	} {
		if got, err := DecodeGoModulePath(escaped); got != want || (err == nil) != (want != "") {
			t.Errorf("DecodeGoModulePath(%q) = %q, %v", escaped, got, err)
		}
	}
}
