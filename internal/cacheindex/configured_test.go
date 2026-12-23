package cacheindex

import (
	"strings"
	"testing"

	"depsilo/internal/config"
	"depsilo/internal/db"
)

func TestRoutesPathSupportsConfiguredExtraPyPIIndex(t *testing.T) {
	for _, key := range []string{
		"extra:private/simple/pillow/index.html",
		"extra:private/simple/pillow/_signed/v1/" + strings.Repeat("a", 64) + "/index.html",
	} {
		entry := db.CacheEntry{
			AdapterType: "extra:private",
			CacheKind:   db.CacheKindMetadata,
			Key:         key,
		}
		got, err := (Routes{ExtraIndexes: []config.ExtraIndexConfig{{Name: "private", Path: "python/private"}}}).Path(entry)
		if err != nil {
			t.Fatal(err)
		}
		if got != "/python/private/simple/pillow/" {
			t.Fatalf("extra index proxy path = %q", got)
		}
	}

	entry := db.CacheEntry{AdapterType: "extra:private", CacheKind: db.CacheKindMetadata, Key: "extra:private/simple/pillow/index.html"}
	if _, err := (Routes{ExtraIndexes: []config.ExtraIndexConfig{{Name: "private", Path: "../admin"}}}).Path(entry); err == nil {
		t.Fatal("unsafe configured route was accepted")
	}
}

func TestRoutesPathSupportsPyTorchChannelFamily(t *testing.T) {
	entry := db.CacheEntry{
		AdapterType: "extra:pytorch",
		CacheKind:   db.CacheKindMetadata,
		Key:         "extra:pytorch/channels/rocm6.4/simple/torch/index.html",
	}
	indexes := []config.ExtraIndexConfig{{
		Name: "pytorch", Kind: config.ExtraIndexKindPyTorch, Path: "pypi-torch",
	}}
	got, err := (Routes{ExtraIndexes: indexes}).Path(entry)
	if err != nil {
		t.Fatal(err)
	}
	if got != "/pypi-torch/rocm6.4/simple/torch/" {
		t.Fatalf("PyTorch channel proxy path = %q", got)
	}

	entry.Key = "extra:pytorch/channels/../simple/torch/index.html"
	if _, err := (Routes{ExtraIndexes: indexes}).Path(entry); err == nil {
		t.Fatal("unsafe PyTorch channel cache key was accepted")
	}
}

func TestRoutesPathSupportsDockerMetadata(t *testing.T) {
	dockerConfig := config.DockerConfig{
		DefaultRegistry: "dockerhub",
		Registries: []config.RegistryConfig{
			{Name: "dockerhub", URL: "https://registry-1.docker.io"},
			{Name: "private", URL: "https://registry.example.com:5443"},
		},
	}
	tests := []struct {
		name  string
		entry db.CacheEntry
		want  string
	}{
		{
			name: "tag list",
			entry: db.CacheEntry{AdapterType: "docker", CacheKind: db.CacheKindMetadata,
				Key: "docker/dockerhub/tags/library/alpine/list"},
			want: "/v2/registry-1.docker.io/library/alpine/tags/list",
		},
		{
			name: "tagged manifest in non-default registry",
			entry: db.CacheEntry{AdapterType: "docker", CacheKind: db.CacheKindMetadata,
				Key: "docker/private/manifests/team/app/v1.2.3"},
			want: "/v2/registry.example.com:5443/team/app/manifests/v1.2.3",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := (Routes{Docker: dockerConfig}).Path(tt.entry)
			if err != nil {
				t.Fatal(err)
			}
			if got != tt.want {
				t.Fatalf("docker proxy path = %q, want %q", got, tt.want)
			}
		})
	}

	digest := db.CacheEntry{AdapterType: "docker", CacheKind: db.CacheKindMetadata,
		Key: "docker/dockerhub/manifests/library/alpine/sha256__abc"}
	if _, err := (Routes{Docker: dockerConfig}).Path(digest); err == nil {
		t.Fatal("digest-addressed Docker manifest was accepted as mutable metadata")
	}
}
