package packagekey

import (
	"strings"
	"testing"

	"depsilo/internal/digest"
)

func TestClassifyAssignsEveryKeyShapeItsFreshnessClass(t *testing.T) {
	const (
		R = Revalidate
		I = Immutable
	)
	blakeHex := "ab" + "cd" + strings.Repeat("e", 60)
	sha := strings.Repeat("1", 64)
	commit := strings.Repeat("a", 40)
	queryHash := strings.Repeat("f", 64)
	pathAddress := []digest.Digest{{Algorithm: digest.BLAKE2b256, Hex: blakeHex}, {Algorithm: digest.SHA256, Hex: blakeHex}}

	for _, test := range []struct {
		adapter  string
		key      string
		want     Freshness
		metadata bool
		baseline Baseline
		address  []digest.Digest
	}{
		// PyPI and extra indexes, including a channel namespace.
		{adapter: "pypi", key: "pypi/simple/six/index.html", want: R, metadata: true},
		{adapter: "pypi", key: "pypi/files/packages/ab/cd/" + strings.Repeat("e", 60) + "/six-1.16.0-py2.py3-none-any.whl", want: I, baseline: BaselineAlert, address: pathAddress},
		{adapter: "pypi", key: "pypi/files/packages/ab/cd/" + strings.Repeat("e", 60) + "/six-1.16.0-py2.py3-none-any.whl.metadata", want: I, baseline: BaselineAlert},
		{adapter: "pypi", key: "pypi/files/packages/source/s/six/six-1.0.tar.gz", want: I, baseline: BaselineAlert},
		{adapter: "pypi", key: "pypi/files/packages/AB/CD/" + strings.Repeat("E", 60) + "/x.whl", want: I, baseline: BaselineAlert},
		{adapter: "extra:torch", key: "extra:torch/simple/torch/_signed/v3/" + sha + "/index.html", want: R, metadata: true},
		{adapter: "extra:torch", key: "extra:torch/files/_external/sha256/" + queryHash + "/" + sha, want: I, baseline: BaselineAlert, address: []digest.Digest{{Algorithm: digest.SHA256, Hex: sha}}},
		{adapter: "extra:torch", key: "extra:torch/files/_external/sha256/" + queryHash, want: I, baseline: BaselineAlert},
		{adapter: "extra:torch", key: "extra:torch/channels/cpu/simple/torch/index.html", want: R, metadata: true},
		{adapter: "extra:torch", key: "extra:torch/channels/files/files/_external/sha256/" + queryHash, want: I, baseline: BaselineAlert},
		{adapter: "extra:torch", key: "extra:torch/channels/simple/simple/torch/index.html", want: R, metadata: true},
		{adapter: "extra:a/b", key: "extra:a/b/files/packages/ab/cd/" + strings.Repeat("e", 60) + "/x.whl", want: I, baseline: BaselineAlert, address: pathAddress},
		{adapter: "pypi", key: "pypi/unknown", want: R, metadata: true},

		// npm.
		{adapter: "npm", key: "npm-exact-v1/left-pad/metadata.json", want: R, metadata: true},
		{adapter: "npm", key: "npm-exact-v1/@scope/pkg/__accept__/" + sha + "/metadata.json", want: R, metadata: true},
		{adapter: "npm", key: "npm-exact-v1/@scope/pkg/-/__depsilo_tarball_v1/objects/" + sha + "/pkg-1.0.0.tgz", want: I, baseline: BaselineAlert},

		// Go.
		{adapter: "go", key: "go/example.com/mod/@v/v1.2.3.info", want: I, metadata: true},
		{adapter: "go", key: "go/example.com/mod/@v/v0.0.0-20191109021931-daa7c04131f5.zip", want: I, baseline: BaselineAlert},
		{adapter: "go", key: "go/example.com/mod/@v/v2.0.0+incompatible.mod", want: I, baseline: BaselineAlert},
		{adapter: "go", key: "go/github.com/!burnt!sushi/toml/@v/v1.0.0-!r!c1.info", want: I, metadata: true},
		{adapter: "go", key: "go/example.com/mod/@v/master.info", want: R, metadata: true},
		{adapter: "go", key: "go/example.com/mod/@v/v1.2.info", want: R, metadata: true},
		{adapter: "go", key: "go/example.com/mod/@v/v1.2.zip", want: R, metadata: true},
		{adapter: "go", key: "go/example.com/mod/@v/list", want: R, metadata: true},
		{adapter: "go", key: "go/example.com/mod/@latest", want: R, metadata: true},
		{adapter: "go", key: "go/sumdb/sum.golang.org/supported", want: R, metadata: true},
		{adapter: "go", key: "go/sumdb/sum.golang.org/latest", want: R, metadata: true},
		{adapter: "go", key: "go/sumdb/sum.golang.org/lookup/example.com/mod@v1.0.0", want: I, metadata: true},
		{adapter: "go", key: "go/sumdb/sum.golang.org/tile/8/0/x001/234", want: I, metadata: true},
		{adapter: "go", key: "go/sumdb/sum.golang.org/tile/8/0/x001/234.p/45", want: I, metadata: true},

		// Cargo.
		{adapter: "cargo", key: "cargo/config.json", want: R, metadata: true},
		{adapter: "cargo", key: "cargo/index/se/rd/serde", want: R, metadata: true},
		{adapter: "cargo", key: "cargo/crates/serde/1.0.0.crate", want: I, baseline: BaselineAlert},

		// Maven.
		{adapter: "maven", key: "maven/com/acme/app/maven-metadata.xml", want: R, metadata: true},
		{adapter: "maven", key: "maven/com/acme/app/maven-metadata.xml.sha1", want: R, metadata: true},
		{adapter: "maven", key: "maven/archetype-catalog.xml", want: R, metadata: true},
		{adapter: "maven", key: "maven/.meta/prefixes.txt", want: R, metadata: true},
		{adapter: "maven", key: "maven/.index/nexus-maven-repository-index.gz", want: R, metadata: true},
		{adapter: "maven", key: "maven/com/acme/app/1.0-SNAPSHOT/app-1.0-SNAPSHOT.jar", want: R, metadata: true},
		{adapter: "maven", key: "maven/com/acme/app/1.0-SNAPSHOT/app-1.0-20260901.010203-7.jar", want: I, baseline: BaselineAlert},
		{adapter: "maven", key: "maven/com/acme/app/1.0/app-1.0.jar", want: I, baseline: BaselineAlert},
		{adapter: "maven", key: "maven/com/acme/app/1.0/app-1.0.jar.sha1", want: I, baseline: BaselineTrack},
		// The directories name the release of an archive, whatever its name.
		{adapter: "maven", key: "maven/com/acme/app/1.0/app-1.0-8u202.jar", want: I, baseline: BaselineAlert},
		{adapter: "maven", key: "maven/com/acme/app/1.0/other-1.0.jar", want: I, baseline: BaselineAlert},
		{adapter: "maven", key: "maven/com/acme/app/1.0-SNAPSHOT/other.jar", want: R, metadata: true},
		{adapter: "maven", key: "maven/com/acme/app/1.0/other.jar", want: R, baseline: BaselineTrack},
		{adapter: "maven", key: "maven/com.acme/lib/scala_2.12/1.0-SNAPSHOT/jars/lib.jar", want: R, metadata: true},
		{adapter: "maven", key: "maven/com.acme/lib/scala_2.12/1.0/jars/lib.jar", want: R, baseline: BaselineTrack},
		{adapter: "maven", key: "maven/com/acme/app/1.0/listing.html", want: R, metadata: true},

		// RubyGems.
		{adapter: "rubygems", key: "rubygems/gems/rake-13.0.0.gem", want: I, baseline: BaselineAlert},
		{adapter: "rubygems", key: "rubygems/quick/Marshal.4.8/rake-13.0.0.gemspec.rz", want: I, baseline: BaselineAlert},
		{adapter: "rubygems", key: "rubygems/info/rake", want: R, metadata: true},

		// Composer.
		{adapter: "composer", key: "composer/dist/acme/lib/1.0.0/0123abcd.zip", want: I, baseline: BaselineTrack},
		{adapter: "composer", key: "composer/p2/acme/lib.json", want: R, metadata: true},
		{adapter: "composer", key: "composer/packages.json", want: R, metadata: true},

		// NuGet.
		{adapter: "nuget", key: "nuget/v3-flatcontainer/json/13.0.1/json.13.0.1.nupkg", want: I, baseline: BaselineAlert},
		{adapter: "nuget", key: "nuget/api/v2/package/json/13.0.1.__query__." + sha + ".nupkg", want: I, baseline: BaselineAlert},
		{adapter: "nuget", key: "nuget/v3/index.json", want: R, metadata: true},

		// Conda.
		{adapter: "conda", key: "conda/conda-forge/linux-64/numpy-1.26.0-py311_0.conda", want: I, baseline: BaselineAlert},
		{adapter: "conda", key: "conda/conda-forge/linux-64/numpy-1.0-0.tar.bz2", want: I, baseline: BaselineAlert},
		{adapter: "conda", key: "conda/conda-forge/linux-64/repodata.json", want: R, metadata: true},

		// CRAN.
		{adapter: "cran", key: "cran/src/contrib/ABCoptim_0.15.0.tar.gz", want: I, baseline: BaselineAlert},
		{adapter: "cran", key: "cran/src/contrib/Archive/ABCoptim/ABCoptim_0.14.0.tar.gz", want: I, baseline: BaselineAlert},
		{adapter: "cran", key: "cran/bin/windows/contrib/4.5/ABCoptim_0.15.0.zip", want: I, baseline: BaselineTrack},
		{adapter: "cran", key: "cran/bin/macosx/big-sur-arm64/contrib/4.5/ABCoptim_0.15.0.tgz", want: I, baseline: BaselineTrack},
		{adapter: "cran", key: "cran/src/contrib/PACKAGES.gz", want: R, metadata: true},

		// Alpine.
		{adapter: "alpine", key: "alpine/v3.19/main/x86_64/bash-5.2.21-r0.apk", want: I, baseline: BaselineAlert},
		{adapter: "alpine", key: "alpine/v3.19/main/x86_64/APKINDEX.tar.gz", want: R, metadata: true},
		{adapter: "alpine", key: "alpine/v3.19/releases/x86_64/latest-releases.yaml", want: R, metadata: true},

		// Helm.
		{adapter: "helm", key: "helm/charts/nginx-1.0.0.tgz", want: I, baseline: BaselineAlert},
		{adapter: "helm", key: "helm/index.yaml", want: R, metadata: true},
		{adapter: "helm", key: "helm/charts/nginx-1.0.0.tgz.prov", want: R, metadata: true},

		// APT.
		{adapter: "apt", key: "apt/debian/debian/pool/main/c/curl/curl_8.5.0-2_amd64.deb", want: I, baseline: BaselineAlert},
		{adapter: "apt", key: "apt/debian/debian/dists/bookworm/main/binary-amd64/by-hash/SHA256/" + sha, want: I, metadata: true, address: []digest.Digest{{Algorithm: digest.SHA256, Hex: sha}}},
		{adapter: "apt", key: "apt/debian/debian/dists/bookworm/main/binary-amd64/by-hash/MD5Sum/" + strings.Repeat("2", 32), want: I, metadata: true, address: []digest.Digest{{Algorithm: digest.MD5, Hex: strings.Repeat("2", 32)}}},
		{adapter: "apt", key: "apt/debian/debian/dists/bookworm/main/i18n/Translation-en.bz2", want: R, metadata: true},
		{adapter: "apt", key: "apt/debian/debian/dists/bookworm/main/Contents-amd64.gz", want: R, metadata: true},
		{adapter: "apt", key: "apt/debian/debian/dists/bookworm/InRelease", want: R, metadata: true},

		// Docker.
		{adapter: "docker", key: "docker/hub/blobs/sha256__" + sha, want: I, baseline: BaselineAlert, address: []digest.Digest{{Algorithm: digest.SHA256, Hex: sha}}},
		{adapter: "docker", key: "docker/hub/manifests/library/blobs/sha256__" + sha, want: I, baseline: BaselineAlert, address: []digest.Digest{{Algorithm: digest.SHA256, Hex: sha}}},
		{adapter: "docker", key: "docker/hub/manifests/library/nginx/latest", want: R, metadata: true},
		{adapter: "docker", key: "docker/hub/tags/library/nginx/list", want: R, metadata: true},
		{adapter: "docker", key: "docker/hub/__query__/" + sha + "/tags/library/nginx/list", want: R, metadata: true},

		// Hugging Face.
		{adapter: "huggingface", key: "huggingface/gpt2/resolve/" + commit + "/config.json", want: I, baseline: BaselineAlert},
		{adapter: "huggingface", key: "huggingface/__query__/artifact/" + queryHash + "/gpt2/resolve/" + commit + "/config.json", want: I, baseline: BaselineAlert},
		{adapter: "huggingface", key: "huggingface/api/models/gpt2/revision/" + commit, want: R, metadata: true},
		{adapter: "huggingface", key: "huggingface/__query__/metadata/" + queryHash + "/api/models/gpt2", want: R, metadata: true},
		{adapter: "huggingface", key: "huggingface/gpt2/resolve/main/config.json", want: R},

		// Relay and unknown adapters.
		{adapter: "relay", key: "relay-v1/artifact/" + sha, want: I},
		{adapter: "relay", key: "relay-v1/index/" + sha, want: R, metadata: true},
		{adapter: "unknown", key: "unknown/anything", want: R, metadata: true},
	} {
		got := Classify(test.adapter, test.key)
		if got.Freshness != test.want || got.Metadata != test.metadata || got.Baseline != test.baseline || !sameDigests(got.Address, test.address) {
			t.Errorf("Classify(%q, %q) = %+v, want freshness %v metadata %v baseline %v address %v",
				test.adapter, test.key, got, test.want, test.metadata, test.baseline, test.address)
		}
	}
}

func sameDigests(left, right []digest.Digest) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}
