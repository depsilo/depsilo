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
	"depsilo/internal/blocklist"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/ecosystem"
	"depsilo/internal/quarantine"
	"depsilo/internal/upstream"
)

// adapterDeps carries what the adapter factories build their handlers from.
type adapterDeps struct {
	cache       *cache.Manager
	cacheConfig config.CacheConfig
	database    *gorm.DB

	policy           *quarantine.Policy
	blocklistEnabled bool

	// npmTarballKey signs the tarball references of served packuments. It is
	// set whenever npm is active.
	npmTarballKey []byte
	// pypiKey signs PyPI artifact references that carry their upload time;
	// nil while PyPI has no release-age threshold.
	pypiKey []byte
	// pypiLocal serves activated dependency sets ahead of the PyPI Upstreams.
	pypiLocal pypi.LocalSets
	// huggingFaceCacheGuard keeps a file too large for the Hugging Face share,
	// or for the free space, out of the cache; nil stores every size.
	huggingFaceCacheGuard func(size int64) bool

	// registerActiveAdapters sets these for each adapter it builds.
	ecosystem string
	selector  upstream.Selector
}

// ageGated reports whether the ecosystem has a positive release-age
// threshold. Its adapter then collects publish-time evidence and refuses an
// artifact whose identity cannot be proven. npm and Composer always present
// their evidence, so their factories do not ask.
func (d adapterDeps) ageGated() bool {
	return d.policy.Threshold(d.ecosystem) > 0
}

// blocklistCovered reports whether the known-malicious dataset covers the
// ecosystem. Its adapter then resolves artifacts whose filename does not
// prove their identity through the index, and refuses one the index cannot
// prove only for a known-malicious reading of its filename or a snapshot
// exclusion.
func (d adapterDeps) blocklistCovered() bool {
	return d.blocklistEnabled && blocklist.IsSyncedEcosystem(d.ecosystem)
}

type adapterFactory func(adapterDeps) (adapter.Adapter, error)

// adapterFactories builds and configures the adapter of each ecosystem with
// standard Upstreams.
var adapterFactories = map[string]adapterFactory{
	"pypi": func(d adapterDeps) (adapter.Adapter, error) {
		handler := pypi.New(d.cache, d.selector, d.cacheConfig, d.database)
		if len(d.pypiKey) > 0 {
			if err := handler.SetArtifactSigningKey(d.pypiKey, true); err != nil {
				return nil, fmt.Errorf("enable pypi provenance: %w", err)
			}
		}
		handler.SetBlocklistCovered(d.blocklistCovered())
		handler.SetLocalSets(d.pypiLocal, false)
		return handler, nil
	},
	"apt": func(d adapterDeps) (adapter.Adapter, error) {
		return apt.New(d.cache, d.selector, d.cacheConfig, d.database), nil
	},
	"npm": func(d adapterDeps) (adapter.Adapter, error) {
		return npm.New(d.cache, d.selector, d.cacheConfig, d.database, append([]byte(nil), d.npmTarballKey...)), nil
	},
	"go": func(d adapterDeps) (adapter.Adapter, error) {
		return goproxy.New(d.cache, d.selector, d.cacheConfig, d.database), nil
	},
	"cargo": func(d adapterDeps) (adapter.Adapter, error) {
		handler := cargo.New(d.cache, d.selector, d.cacheConfig, d.database)
		handler.SetProvenanceRequired(d.ageGated())
		return handler, nil
	},
	"maven": func(d adapterDeps) (adapter.Adapter, error) {
		handler := maven.New(d.cache, d.selector, d.cacheConfig, d.database)
		handler.SetProvenanceRequired(d.ageGated())
		return handler, nil
	},
	"rubygems": func(d adapterDeps) (adapter.Adapter, error) {
		handler := rubygems.New(d.cache, d.selector, d.cacheConfig, d.database)
		handler.SetProvenanceRequired(d.ageGated())
		handler.SetBlocklistCovered(d.blocklistCovered())
		return handler, nil
	},
	"composer": func(d adapterDeps) (adapter.Adapter, error) {
		return composer.New(d.cache, d.selector, d.cacheConfig, d.database), nil
	},
	"nuget": func(d adapterDeps) (adapter.Adapter, error) {
		handler := nuget.New(d.cache, d.selector, d.cacheConfig, d.database)
		handler.SetProvenanceRequired(d.ageGated())
		return handler, nil
	},
	"conda": func(d adapterDeps) (adapter.Adapter, error) {
		handler := conda.New(d.cache, d.selector, d.cacheConfig, d.database)
		handler.SetProvenanceRequired(d.ageGated())
		return handler, nil
	},
	"cran": func(d adapterDeps) (adapter.Adapter, error) {
		handler := cran.New(d.cache, d.selector, d.cacheConfig, d.database)
		handler.SetProvenanceRequired(d.ageGated())
		return handler, nil
	},
	"alpine": func(d adapterDeps) (adapter.Adapter, error) {
		handler := alpine.New(d.cache, d.selector, d.cacheConfig, d.database)
		handler.SetProvenanceRequired(d.ageGated())
		return handler, nil
	},
	"helm": func(d adapterDeps) (adapter.Adapter, error) {
		handler := helm.New(d.cache, d.selector, d.cacheConfig, d.database)
		handler.SetProvenanceRequired(d.ageGated())
		return handler, nil
	},
	"huggingface": func(d adapterDeps) (adapter.Adapter, error) {
		handler := huggingface.New(d.cache, d.selector, d.cacheConfig, d.database)
		handler.SetCacheObjectGuard(d.huggingFaceCacheGuard)
		return handler, nil
	},
}

type ecosystemDef struct {
	name      string
	route     string
	upstreams []config.UpstreamConfig
	// builtin is [<ecosystem>] builtin_upstreams.
	builtin  bool
	explicit bool
	factory  adapterFactory
}

func standardEcosystemDefinitions(cfg *config.Config) []ecosystemDef {
	metadata := ecosystem.StandardUpstreamDefinitions()
	definitions := make([]ecosystemDef, 0, len(metadata))
	for _, definition := range metadata {
		factory, ok := adapterFactories[definition.Name]
		if !ok {
			panic(fmt.Sprintf("ecosystem catalog entry %q has no compiled adapter binding", definition.Name))
		}
		section, ok := cfg.StandardAdapter(definition.Name)
		if !ok {
			panic(fmt.Sprintf("ecosystem catalog entry %q has no config section", definition.Name))
		}
		definitions = append(definitions, ecosystemDef{
			name:      definition.Name,
			route:     definition.Route,
			upstreams: section.Upstreams,
			builtin:   section.BuiltinUpstreams,
			explicit:  cfg.ExplicitUpstreamEcosystems[definition.Name],
			factory:   factory,
		})
	}
	if len(definitions) != len(adapterFactories) {
		panic("compiled standard adapter binding is missing from the ecosystem catalog")
	}
	return definitions
}

func seedSources(definitions []ecosystemDef) []upstream.SeedSource {
	sources := make([]upstream.SeedSource, 0, len(definitions))
	for _, definition := range definitions {
		if definition.explicit {
			sources = append(sources, upstream.SeedSource{Ecosystem: definition.name, Upstreams: definition.upstreams, Builtin: definition.builtin})
		}
	}
	return sources
}

// builtInSeedSources returns the built-in Upstreams of every setup ecosystem,
// which an instance without a config file serves from. An ecosystem without
// built-ins (Helm) is not served before setup.
func builtInSeedSources() []upstream.SeedSource {
	definitions := ecosystem.SetupDefinitions()
	sources := make([]upstream.SeedSource, 0, len(definitions))
	for _, definition := range definitions {
		sources = append(sources, upstream.SeedSource{Ecosystem: definition.Name, Builtin: true})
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

func registerActiveAdapters(root *gin.Engine, project *gin.RouterGroup, definitions []ecosystemDef, pools map[string]*upstream.Pool, deps adapterDeps) error {
	for _, definition := range definitions {
		pool := pools[definition.name]
		if pool == nil {
			return fmt.Errorf("active ecosystem %s has no pool", definition.name)
		}
		deps.ecosystem = definition.name
		deps.selector = upstream.NewPassiveRecoverySelector(pool)
		handler, err := definition.factory(deps)
		if err != nil {
			return err
		}
		handler.Register(root.Group(definition.route))
		handler.Register(project.Group(definition.route))
	}
	return nil
}

// registerIsolatedRoutes mounts the package routes of an isolated instance.
// PyPI answers from the active dependency sets, so it needs no Upstream and
// never reaches a selector. Every other route of the catalog, Docker's /v2
// included, answers OFFLINE_NO_UPSTREAM whether or not its ecosystem has
// Upstreams, so a client learns why instead of getting the plain 404 of an
// unknown route.
func registerIsolatedRoutes(root *gin.Engine, project *gin.RouterGroup, deps adapterDeps) {
	for _, definition := range ecosystem.All() {
		switch {
		case definition.Name == "pypi":
			handler := pypi.New(deps.cache, noUpstreamSelector{}, deps.cacheConfig, deps.database)
			handler.SetLocalSets(deps.pypiLocal, true)
			handler.Register(root.Group(definition.Route))
			handler.Register(project.Group(definition.Route))
		case definition.StandardUpstreams:
			registerOfflineRoutes(root.Group(definition.Route))
			registerOfflineRoutes(project.Group(definition.Route))
		default:
			// The Docker registry has no project-scoped route, and its
			// clients read the registry's error format.
			root.Group(definition.Route).Any("/*path", func(c *gin.Context) {
				writePackageRouteRefusal(c, http.StatusServiceUnavailable, "OFFLINE_NO_UPSTREAM", offlineMessage, "UNAVAILABLE")
			})
		}
	}
}

const offlineMessage = "this instance runs in isolated mode (offline.enabled) and serves only activated PyPI dependency sets"

// registerOfflineRoutes answers a package route an isolated instance cannot
// serve, before it could fall through to the SPA or dial an Upstream.
func registerOfflineRoutes(group *gin.RouterGroup) {
	group.Any("/*path", func(c *gin.Context) {
		writePackageRouteRefusal(c, http.StatusServiceUnavailable, "OFFLINE_NO_UPSTREAM", offlineMessage, "")
	})
}

// registerNotServedRoutes answers the package routes of the ecosystems this
// instance does not serve with 404 ECOSYSTEM_NOT_SERVED and how to turn the
// ecosystem on, before a request could fall through to the SPA. served lists
// the active ecosystems, and "docker" when a Docker registry is configured.
// huggingface_hub shows X-Error-Message, so Hugging Face also gets it.
// Docker's /v2 has no project-scoped route, and it answers in the registry's
// error format too, which docker, containerd and crane show.
func registerNotServedRoutes(root *gin.Engine, project *gin.RouterGroup, served []string) {
	serves := make(map[string]bool, len(served))
	for _, name := range served {
		serves[name] = true
	}
	for _, definition := range ecosystem.All() {
		if serves[definition.Name] {
			continue
		}
		message := notServedMessage(definition.Name)
		registryCode := ""
		if definition.Name == "docker" {
			registryCode = "UNSUPPORTED"
		}
		answer := func(c *gin.Context) {
			if definition.Name == "huggingface" {
				c.Header("X-Error-Message", message)
			}
			writePackageRouteRefusal(c, http.StatusNotFound, "ECOSYSTEM_NOT_SERVED", message, registryCode)
		}
		root.Group(definition.Route).Any("/*path", answer)
		if definition.StandardUpstreams {
			project.Group(definition.Route).Any("/*path", answer)
		}
	}
}

// writePackageRouteRefusal writes the {code, message} body of a package
// route that cannot serve. A registryCode adds the Docker registry's error
// format, {"errors":[{"code","message"}]}, with that error code: a Docker
// client shows its message, while a body without it reads to the client as
// an unparsable answer. The answer never carries
// Docker-Distribution-API-Version, so a ping does not take it for a registry.
func writePackageRouteRefusal(c *gin.Context, status int, code, message, registryCode string) {
	body := gin.H{"code": code, "message": message}
	if registryCode != "" {
		body["errors"] = []gin.H{{"code": registryCode, "message": message}}
	}
	c.JSON(status, body)
}

func notServedMessage(name string) string {
	if name == "docker" {
		return "this instance does not serve docker; signed in as an administrator, select Enable Docker Hub in the last step of Quick Start's Docker guide (Verify the first request), or add [[docker.registries]] to config.toml, and restart"
	}
	if len(ecosystem.DefaultUpstreams(name)) == 0 {
		return fmt.Sprintf("this instance does not serve %s; add the repository to serve under [[%s.upstreams]] in config.toml and restart", name, name)
	}
	return fmt.Sprintf("this instance does not serve %s; set [%s] builtin_upstreams = true in config.toml, or add [[%s.upstreams]], and restart", name, name, name)
}

// noUpstreamSelector backs the isolated-mode PyPI route, which serves the
// active sets alone whether or not a PyPI Upstream is configured.
type noUpstreamSelector struct{}

func (noUpstreamSelector) Select(context.Context) (*upstream.Upstream, error) {
	return nil, errors.New("isolated mode has no PyPI Upstream")
}
