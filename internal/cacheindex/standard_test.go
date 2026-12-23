package cacheindex

import (
	"testing"

	"depsilo/internal/db"
)

func TestStandardPath(t *testing.T) {
	metadata := func(adapterType, key string) db.CacheEntry {
		return db.CacheEntry{AdapterType: adapterType, CacheKind: db.CacheKindMetadata, Key: key}
	}
	tests := []struct {
		name    string
		entry   db.CacheEntry
		want    string
		wantErr bool
	}{
		{name: "pypi", entry: metadata("pypi", "pypi/simple/pillow/index.html"), want: "/pypi/simple/pillow/"},
		{name: "npm", entry: metadata("npm", "npm-exact-v1/react/metadata.json"), want: "/npm/react"},
		{name: "npm scoped", entry: metadata("npm", "npm-exact-v1/@types/node/metadata.json"), want: "/npm/@types/node"},
		{name: "npm exact identity", entry: metadata("npm", "npm-exact-v1/Express/metadata.json"), want: "/npm/Express"},
		{name: "npm exact identity scoped", entry: metadata("npm", "npm-exact-v1/@LegacyScope/Name/metadata.json"), want: "/npm/@LegacyScope/Name"},
		{name: "go list", entry: metadata("go", "go/example.com/acme/mod/@v/list"), want: "/go/example.com/acme/mod/@v/list"},
		{name: "go latest", entry: metadata("go", "go/example.com/acme/mod/@latest"), want: "/go/example.com/acme/mod/@latest"},
		{name: "cargo config", entry: metadata("cargo", "cargo/config.json"), want: "/crates/config.json"},
		{name: "cargo sparse index", entry: metadata("cargo", "cargo/index/pi/ll/pillow"), want: "/crates/pi/ll/pillow"},
		{name: "maven", entry: metadata("maven", "maven/org/acme/lib/maven-metadata.xml"), want: "/maven/org/acme/lib/maven-metadata.xml"},
		{name: "rubygems", entry: metadata("rubygems", "rubygems/versions"), want: "/rubygems/versions"},
		{name: "composer", entry: metadata("composer", "composer/p2/vendor/package.json"), want: "/composer/p2/vendor/package.json"},
		{name: "nuget", entry: metadata("nuget", "nuget/v3/index.json"), want: "/nuget/v3/index.json"},
		{name: "conda", entry: metadata("conda", "conda/linux-64/repodata.json"), want: "/conda/linux-64/repodata.json"},
		{name: "cran", entry: metadata("cran", "cran/src/contrib/PACKAGES.gz"), want: "/cran/src/contrib/PACKAGES.gz"},
		{name: "alpine", entry: metadata("alpine", "alpine/v3.20/main/x86_64/APKINDEX.tar.gz"), want: "/alpine/v3.20/main/x86_64/APKINDEX.tar.gz"},
		{name: "helm", entry: metadata("helm", "helm/index.yaml"), want: "/helm/index.yaml"},
		{name: "huggingface model API", entry: metadata("huggingface", "huggingface/api/models/google/flan-t5-base/tree/main"), want: "/huggingface/api/models/google/flan-t5-base/tree/main"},
		{name: "huggingface dataset API", entry: metadata("huggingface", "huggingface/api/datasets/org/corpus"), want: "/huggingface/api/datasets/org/corpus"},
		{name: "huggingface opaque query cannot be reconstructed", entry: metadata("huggingface", "huggingface/__query__/metadata/abc/api/models/acme/model/tree/main"), wantErr: true},
		{name: "huggingface file is not index metadata", entry: metadata("huggingface", "huggingface/acme/model/resolve/main/config.json"), wantErr: true},
		{name: "apt repeated repo", entry: metadata("apt", "apt/ubuntu/ubuntu/dists/jammy/InRelease"), want: "/apt/ubuntu/dists/jammy/InRelease"},
		{name: "apt key without the repeated repo", entry: metadata("apt", "apt/ubuntu/dists/jammy/Release"), wantErr: true},
		{name: "unsupported adapter", entry: metadata("docker", "docker/library/alpine/tags/list"), wantErr: true},
		{name: "artifact", entry: db.CacheEntry{AdapterType: "pypi", CacheKind: db.CacheKindArtifact, Key: "pypi/files/pkg.whl"}, wantErr: true},
		{name: "wrong prefix", entry: metadata("pypi", "extra:private/simple/pkg/index.html"), wantErr: true},
		{name: "invalid go metadata shape", entry: metadata("go", "go/example.com/mod/@v/v1.0.0.zip"), wantErr: true},
		{name: "go checksum database support", entry: metadata("go", "go/sumdb/sum.golang.org/supported"), wantErr: true},
		{name: "go checksum database tree head", entry: metadata("go", "go/sumdb/sum.golang.org/latest"), wantErr: true},
		{name: "go checksum database record", entry: metadata("go", "go/sumdb/sum.golang.org/lookup/example.com/mod@v1.0.0"), wantErr: true},
		{name: "go checksum database tile", entry: metadata("go", "go/sumdb/sum.golang.org/tile/8/0/x001/234"), wantErr: true},
		{name: "go checksum database key shaped like an index", entry: metadata("go", "go/sumdb/sum.golang.org/@latest"), wantErr: true},
		{name: "go module named sumdb below a host", entry: metadata("go", "go/example.com/sumdb/@v/list"), want: "/go/example.com/sumdb/@v/list"},
		{name: "invalid npm scope", entry: metadata("npm", "npm-exact-v1/@/pkg/metadata.json"), wantErr: true},
		{name: "apt artifact route", entry: metadata("apt", "apt/ubuntu/ubuntu/by-hash/file"), wantErr: true},
		{name: "plain traversal", entry: metadata("go", "go/../escape/@latest"), wantErr: true},
		{name: "encoded traversal", entry: metadata("go", "go/%252e%252e/escape/@latest"), wantErr: true},
		{name: "query injection", entry: metadata("helm", "helm/index.yaml?target=/admin"), wantErr: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := StandardPath(tt.entry)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("StandardPath(%+v) = %q, want error", tt.entry, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("StandardPath(%+v): %v", tt.entry, err)
			}
			if got != tt.want {
				t.Fatalf("StandardPath(%+v) = %q, want %q", tt.entry, got, tt.want)
			}
		})
	}
}
