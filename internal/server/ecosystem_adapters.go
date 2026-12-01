package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"depsilo/internal/adapter"
	"depsilo/internal/adapter/alpine"
	"depsilo/internal/adapter/apt"
	"depsilo/internal/adapter/cargo"
	"depsilo/internal/adapter/composer"
	"depsilo/internal/adapter/conda"
	"depsilo/internal/adapter/cran"
	"depsilo/internal/adapter/goproxy"
	"depsilo/internal/adapter/helm"
	"depsilo/internal/adapter/huggingface"
	"depsilo/internal/adapter/maven"
	"depsilo/internal/adapter/npm"
	"depsilo/internal/adapter/nuget"
	"depsilo/internal/adapter/pypi"
	"depsilo/internal/adapter/rubygems"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/ecosystem"
	"depsilo/internal/upstream"
)

type adapterFactory func(*cache.Manager, upstream.Selector, config.CacheConfig, *gorm.DB) adapter.Adapter

type ecosystemDef struct {
	name      string
	route     string
	upstreams []config.UpstreamConfig
	explicit  bool
	factory   adapterFactory
}

type adapterBinding struct {
	upstreams func(*config.Config) []config.UpstreamConfig
	factory   adapterFactory
}

func standardEcosystemDefinitions(cfg *config.Config, npmTarballSigningKey []byte) []ecosystemDef {
	bindings := map[string]adapterBinding{
		"pypi": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.PyPI.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return pypi.New(cm, s, cc, database)
		}},
		"apt": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.APT.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return apt.New(cm, s, cc, database)
		}},
		"npm": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.NPM.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return npm.New(cm, s, cc, database, append([]byte(nil), npmTarballSigningKey...))
		}},
		"go": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.Go.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return goproxy.New(cm, s, cc, database)
		}},
		"cargo": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.Cargo.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return cargo.New(cm, s, cc, database)
		}},
		"maven": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.Maven.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return maven.New(cm, s, cc, database)
		}},
		"rubygems": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.RubyGems.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return rubygems.New(cm, s, cc, database)
		}},
		"composer": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.Composer.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return composer.New(cm, s, cc, database)
		}},
		"nuget": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.NuGet.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return nuget.New(cm, s, cc, database)
		}},
		"conda": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.Conda.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return conda.New(cm, s, cc, database)
		}},
		"cran": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.CRAN.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return cran.New(cm, s, cc, database)
		}},
		"alpine": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.Alpine.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return alpine.New(cm, s, cc, database)
		}},
		"helm": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.Helm.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return helm.New(cm, s, cc, database)
		}},
		"huggingface": {func(cfg *config.Config) []config.UpstreamConfig { return cfg.HuggingFace.Upstreams }, func(cm *cache.Manager, s upstream.Selector, cc config.CacheConfig, database *gorm.DB) adapter.Adapter {
			return huggingface.New(cm, s, cc, database)
		}},
	}

	metadata := ecosystem.StandardUpstreamDefinitions()
	definitions := make([]ecosystemDef, 0, len(metadata))
	for _, definition := range metadata {
		binding, ok := bindings[definition.Name]
		if !ok {
			panic(fmt.Sprintf("ecosystem catalog entry %q has no compiled adapter binding", definition.Name))
		}
		definitions = append(definitions, ecosystemDef{
			name:      definition.Name,
			route:     definition.Route,
			upstreams: binding.upstreams(cfg),
			explicit:  cfg.ExplicitUpstreamEcosystems[definition.Name],
			factory:   binding.factory,
		})
	}
	if len(definitions) != len(bindings) {
		panic("compiled standard adapter binding is missing from the ecosystem catalog")
	}
	return definitions
}

func seedSources(definitions []ecosystemDef) []upstream.SeedSource {
	sources := make([]upstream.SeedSource, 0, len(definitions))
	for _, definition := range definitions {
		if definition.explicit {
			sources = append(sources, upstream.SeedSource{Ecosystem: definition.name, Upstreams: definition.upstreams})
		}
	}
	return sources
}

// builtInSeedSources returns the setup wizard's default Upstreams, which an
// instance without a config file serves from.
func builtInSeedSources() []upstream.SeedSource {
	definitions := ecosystem.SetupDefinitions()
	sources := make([]upstream.SeedSource, 0, len(definitions))
	for _, definition := range definitions {
		defaults := ecosystem.DefaultUpstreams(definition.Name)
		upstreams := make([]config.UpstreamConfig, 0, len(defaults))
		for _, item := range defaults {
			upstreams = append(upstreams, config.UpstreamConfig{Name: item.Name, URL: item.URL, Priority: item.Priority})
		}
		sources = append(sources, upstream.SeedSource{Ecosystem: definition.Name, Upstreams: upstreams})
	}
	return sources
}

func activeDefinitions(definitions []ecosystemDef, active []string) ([]ecosystemDef, error) {
	byName := make(map[string]ecosystemDef, len(definitions))
	for _, definition := range definitions {
		byName[definition.name] = definition
	}
	result := make([]ecosystemDef, 0, len(active))
	for _, ecosystem := range active {
		definition, ok := byName[ecosystem]
		if !ok {
			return nil, fmt.Errorf("active ecosystem %q has no compiled adapter", ecosystem)
		}
		result = append(result, definition)
	}
	return result, nil
}

// adapterProvenanceWiring carries the composition-root decisions each adapter
// needs. The *Required fields enable release-age provenance for a positive
// threshold, except rubygemsRequired which also turns on compact-index
// identity when the known-malicious dataset covers RubyGems (dataset identity
// and release age share the same resolution path).
type adapterProvenanceWiring struct {
	pypiKey              []byte
	pypiBlocklistCovered bool
	nugetRequired        bool
	cargoRequired        bool
	rubygemsRequired     bool
	condaRequired        bool
	cranRequired         bool
	mavenRequired        bool
	alpineRequired       bool
	helmRequired         bool

	// pypiLocal serves activated dependency sets ahead of the PyPI Upstreams.
	pypiLocal pypi.LocalSets
	// offline answers every ecosystem but PyPI with OFFLINE_NO_UPSTREAM and
	// keeps PyPI to the active sets.
	offline bool
}

func registerActiveAdapters(root *gin.Engine, project *gin.RouterGroup, definitions []ecosystemDef, pools map[string]*upstream.Pool, cacheMgr *cache.Manager, cacheConfig config.CacheConfig, database *gorm.DB, wiring adapterProvenanceWiring) error {
	if wiring.offline {
		pypiActive := false
		for _, definition := range definitions {
			pypiActive = pypiActive || definition.name == "pypi"
		}
		// An isolated instance needs no PyPI Upstream to serve its active
		// sets. Its handler never reaches a selector in isolated mode.
		if !pypiActive {
			handler := pypi.New(cacheMgr, noUpstreamSelector{}, cacheConfig, database)
			handler.SetLocalSets(wiring.pypiLocal, true)
			handler.Register(root.Group("/pypi"))
			handler.Register(project.Group("/pypi"))
		}
	}
	for _, definition := range definitions {
		if wiring.offline && definition.name != "pypi" {
			registerOfflineRoutes(root.Group(definition.route))
			registerOfflineRoutes(project.Group(definition.route))
			continue
		}
		pool := pools[definition.name]
		if pool == nil {
			return fmt.Errorf("active ecosystem %s has no pool", definition.name)
		}
		handler := definition.factory(cacheMgr, upstream.NewPassiveRecoverySelector(pool), cacheConfig, database)
		if definition.name == "pypi" && len(wiring.pypiKey) > 0 {
			setter, ok := handler.(interface {
				SetArtifactSigningKey([]byte, bool) error
			})
			if !ok {
				return fmt.Errorf("pypi adapter does not support provenance signing")
			}
			if err := setter.SetArtifactSigningKey(wiring.pypiKey, true); err != nil {
				return fmt.Errorf("enable pypi provenance: %w", err)
			}
		}
		if definition.name == "pypi" && wiring.pypiBlocklistCovered {
			setter, ok := handler.(interface {
				SetBlocklistCovered(bool)
			})
			if !ok {
				return fmt.Errorf("pypi adapter does not support blocklist identity coverage")
			}
			setter.SetBlocklistCovered(true)
		}
		if definition.name == "pypi" && (wiring.pypiLocal != nil || wiring.offline) {
			setter, ok := handler.(interface {
				SetLocalSets(pypi.LocalSets, bool)
			})
			if !ok {
				return fmt.Errorf("pypi adapter does not support dependency-set serving")
			}
			setter.SetLocalSets(wiring.pypiLocal, wiring.offline)
		}
		if definition.name == "nuget" && wiring.nugetRequired {
			setter, ok := handler.(interface {
				SetProvenanceRequired(bool)
			})
			if !ok {
				return fmt.Errorf("nuget adapter does not support provenance")
			}
			setter.SetProvenanceRequired(true)
		}
		if definition.name == "cargo" && wiring.cargoRequired {
			setter, ok := handler.(interface {
				SetProvenanceRequired(bool)
			})
			if !ok {
				return fmt.Errorf("cargo adapter does not support provenance")
			}
			setter.SetProvenanceRequired(true)
		}
		if definition.name == "rubygems" && wiring.rubygemsRequired {
			setter, ok := handler.(interface {
				SetProvenanceRequired(bool)
			})
			if !ok {
				return fmt.Errorf("rubygems adapter does not support provenance")
			}
			setter.SetProvenanceRequired(true)
		}
		if definition.name == "conda" && wiring.condaRequired {
			setter, ok := handler.(interface {
				SetProvenanceRequired(bool)
			})
			if !ok {
				return fmt.Errorf("conda adapter does not support provenance")
			}
			setter.SetProvenanceRequired(true)
		}
		if definition.name == "cran" && wiring.cranRequired {
			setter, ok := handler.(interface {
				SetProvenanceRequired(bool)
			})
			if !ok {
				return fmt.Errorf("cran adapter does not support provenance")
			}
			setter.SetProvenanceRequired(true)
		}
		if definition.name == "maven" && wiring.mavenRequired {
			setter, ok := handler.(interface {
				SetProvenanceRequired(bool)
			})
			if !ok {
				return fmt.Errorf("maven adapter does not support provenance")
			}
			setter.SetProvenanceRequired(true)
		}
		if definition.name == "alpine" && wiring.alpineRequired {
			setter, ok := handler.(interface {
				SetProvenanceRequired(bool)
			})
			if !ok {
				return fmt.Errorf("alpine adapter does not support provenance")
			}
			setter.SetProvenanceRequired(true)
		}
		if definition.name == "helm" && wiring.helmRequired {
			setter, ok := handler.(interface {
				SetProvenanceRequired(bool)
			})
			if !ok {
				return fmt.Errorf("helm adapter does not support provenance")
			}
			setter.SetProvenanceRequired(true)
		}
		handler.Register(root.Group(definition.route))
		handler.Register(project.Group(definition.route))
	}
	return nil
}

// registerOfflineRoutes answers a package route an isolated instance cannot
// serve, before it could fall through to the SPA or dial an Upstream.
func registerOfflineRoutes(group *gin.RouterGroup) {
	group.Any("/*path", func(c *gin.Context) {
		c.JSON(http.StatusServiceUnavailable, gin.H{
			"code":    "OFFLINE_NO_UPSTREAM",
			"message": "this instance runs in isolated mode (offline.enabled) and serves only activated PyPI dependency sets",
		})
	})
}

// noUpstreamSelector backs the isolated-mode PyPI route when no PyPI Upstream
// is configured.
type noUpstreamSelector struct{}

func (noUpstreamSelector) Select(context.Context) (*upstream.Upstream, error) {
	return nil, errors.New("isolated mode has no PyPI Upstream")
}
