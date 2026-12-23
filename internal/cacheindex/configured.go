package cacheindex

import (
	"fmt"
	"net/url"
	"strings"

	"depsilo/internal/adapter/pypi"
	"depsilo/internal/config"
	"depsilo/internal/db"
)

// Routes maps index keys with the configuration that StandardPath does not
// know: extra indexes, PyTorch channels, and Docker registries.
type Routes struct {
	ExtraIndexes []config.ExtraIndexConfig
	Docker       config.DockerConfig
}

// Path returns the public GET route of entry, whatever its adapter.
func (r Routes) Path(entry db.CacheEntry) (string, error) {
	if entry.AdapterType == "docker" {
		return dockerPath(entry, r.Docker)
	}
	if !strings.HasPrefix(entry.AdapterType, "extra:") {
		return StandardPath(entry)
	}

	name := strings.TrimPrefix(entry.AdapterType, "extra:")
	if name == "" {
		return "", fmt.Errorf("invalid extra index adapter %q", entry.AdapterType)
	}
	var selected *config.ExtraIndexConfig
	for _, index := range r.ExtraIndexes {
		if index.Name == name {
			copy := index
			selected = &copy
			break
		}
	}
	if selected == nil {
		return "", fmt.Errorf("no safe public route is configured for extra index %q", name)
	}
	route := strings.Trim(selected.Path, "/")
	if route == "" || !safeConfiguredRoute(route) {
		return "", fmt.Errorf("no safe public route is configured for extra index %q", name)
	}

	var pkg string
	if selected.Kind == config.ExtraIndexKindPyTorch {
		channel, packageName, ok := pypi.ChannelIndexFromCacheKey(entry.AdapterType, entry.Key)
		if !ok {
			return "", fmt.Errorf("unsupported PyTorch channel cache key %q", entry.Key)
		}
		route += "/" + channel
		pkg = packageName
	} else {
		packageName, ok := pypi.IndexPackageFromCacheKey(entry.AdapterType, entry.Key)
		if !ok {
			return "", fmt.Errorf("unsupported extra index cache key %q", entry.Key)
		}
		pkg = packageName
	}
	// Reuse the standard PyPI mapper for package-name and traversal checks,
	// then substitute the configured route prefix.
	synthetic := entry
	synthetic.AdapterType = "pypi"
	synthetic.Key = pypi.IndexCacheKey("pypi", pkg)
	standardPath, err := StandardPath(synthetic)
	if err != nil {
		return "", err
	}
	return "/" + route + strings.TrimPrefix(standardPath, "/pypi"), nil
}

func dockerPath(entry db.CacheEntry, dockerConfig config.DockerConfig) (string, error) {
	if entry.CacheKind != db.CacheKindMetadata {
		return "", fmt.Errorf("cache entry %d is not index metadata", entry.ID)
	}
	rest, ok := strings.CutPrefix(entry.Key, "docker/")
	if !ok {
		return "", fmt.Errorf("unsupported docker index cache key %q", entry.Key)
	}
	registryName, storedPath, ok := strings.Cut(rest, "/")
	if !ok || registryName == "" || storedPath == "" {
		return "", fmt.Errorf("unsupported docker index cache key %q", entry.Key)
	}
	kind, payload, ok := strings.Cut(storedPath, "/")
	if !ok || payload == "" {
		return "", fmt.Errorf("unsupported docker index cache key %q", entry.Key)
	}

	var publicSuffix string
	switch kind {
	case "tags":
		image, ok := strings.CutSuffix(payload, "/list")
		if !ok || image == "" {
			return "", fmt.Errorf("unsupported docker tag-list cache key %q", entry.Key)
		}
		publicSuffix = image + "/tags/list"
	case "manifests":
		lastSlash := strings.LastIndex(payload, "/")
		if lastSlash <= 0 || lastSlash == len(payload)-1 {
			return "", fmt.Errorf("unsupported docker manifest cache key %q", entry.Key)
		}
		image, reference := payload[:lastSlash], payload[lastSlash+1:]
		if strings.HasPrefix(reference, "sha256__") {
			return "", fmt.Errorf("digest-addressed docker manifest is not mutable index metadata")
		}
		publicSuffix = image + "/manifests/" + reference
	default:
		return "", fmt.Errorf("unsupported docker index cache key %q", entry.Key)
	}

	var registry *config.RegistryConfig
	for i := range dockerConfig.Registries {
		if dockerConfig.Registries[i].Name == registryName {
			registry = &dockerConfig.Registries[i]
			break
		}
	}
	if registry == nil {
		return "", fmt.Errorf("docker registry %q is no longer configured", registryName)
	}
	registryURL, err := url.Parse(registry.URL)
	if err != nil || registryURL.Host == "" {
		return "", fmt.Errorf("docker registry %q has an invalid URL", registryName)
	}

	// Resolver recognizes domains containing a dot or port. A plain hostname
	// such as "localhost" can only address the configured default registry, in
	// which case omitting the host selects it unambiguously.
	routePrefix := registryURL.Host
	if !strings.ContainsAny(routePrefix, ".:") {
		if configuredDockerDefaultName(dockerConfig) != registryName {
			return "", fmt.Errorf("docker registry %q cannot be selected through its public route", registryName)
		}
		routePrefix = ""
	}
	publicPath := "/v2/"
	if routePrefix != "" {
		publicPath += routePrefix + "/"
	}
	publicPath += publicSuffix
	if !safeConfiguredRoute(strings.TrimPrefix(publicPath, "/")) {
		return "", fmt.Errorf("unsafe docker index route derived from %q", entry.Key)
	}
	return publicPath, nil
}

func configuredDockerDefaultName(dockerConfig config.DockerConfig) string {
	if len(dockerConfig.Registries) == 0 {
		return ""
	}
	configured := dockerConfig.DefaultRegistry
	if configured != "" {
		for _, registry := range dockerConfig.Registries {
			if registry.Name == configured {
				return registry.Name
			}
			if parsed, err := url.Parse(registry.URL); err == nil &&
				(parsed.Host == configured || parsed.Hostname() == configured) {
				return registry.Name
			}
		}
	}
	return dockerConfig.Registries[0].Name
}

func safeConfiguredRoute(route string) bool {
	if route == "" || strings.ContainsAny(route, "\\?#%\x00\r\n") || strings.Contains(route, "//") {
		return false
	}
	for _, segment := range strings.Split(route, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return false
		}
	}
	return true
}
