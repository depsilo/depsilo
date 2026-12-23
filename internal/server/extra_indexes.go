package server

import (
	"context"
	"fmt"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"

	"depsilo/internal/adapter/pypi"
	"depsilo/internal/blocklist"
	"depsilo/internal/config"
	"depsilo/internal/egress"
	"depsilo/internal/upstream"
)

// registerExtraIndexes mounts the extra PyPI-compatible indexes and starts
// their health checks. An isolated instance answers their routes as it
// answers every other package route it cannot serve.
func registerExtraIndexes(root *gin.Engine, project *gin.RouterGroup, cfg *config.Config, deps adapterDeps, policy egress.Policy, submit submitBackgroundFunc) error {
	if len(cfg.ExtraIndexes) == 0 {
		return nil
	}
	// One domain-separated key signs only artifact URLs that were declared by a
	// fetched index page; binding the MAC to each adapter ID prevents references
	// from being replayed across routes with different cache or egress policy.
	artifactKey, err := derivePyPIArtifactSigningKey(cfg.Auth.JWTSecret)
	if err != nil {
		return err
	}
	for _, idx := range cfg.ExtraIndexes {
		route := "/" + idx.Path
		if cfg.Offline.Enabled {
			registerOfflineRoutes(root.Group(route))
			registerOfflineRoutes(project.Group(route))
			continue
		}
		pool, err := upstream.NewPoolWithOptions(idx.Upstreams, upstream.PoolOptions{Egress: policy})
		if err != nil {
			return fmt.Errorf("create extra index %s pool: %w", idx.Name, err)
		}
		syncConfigOwnedUpstreams(deps.database, "extra:"+idx.Name, idx.Upstreams)
		upstream.RestoreFromDB(pool, deps.database)
		if err := submit("extra index "+idx.Name+" health check", func(ctx context.Context) {
			upstream.StartHealthCheck(ctx, pool, deps.database, upstream.DefaultProbeInterval)
		}); err != nil {
			return err
		}

		handler, err := newExtraIndexAdapter(idx, pool, deps, artifactKey)
		if err != nil {
			return err
		}
		handler.Register(root.Group(route))
		handler.Register(project.Group(route))

		zap.L().Info("extra index registered",
			zap.String("name", idx.Name),
			zap.String("kind", idx.Kind),
			zap.String("path", route),
			zap.Int("upstreams", len(idx.Upstreams)),
		)
	}
	return nil
}

// extraIndexAdapter is a package index at its own route: a plain PyPI-compatible
// index or a PyTorch channel family.
type extraIndexAdapter interface {
	Register(*gin.RouterGroup)
}

func newExtraIndexAdapter(idx config.ExtraIndexConfig, pool *upstream.Pool, deps adapterDeps, artifactKey []byte) (extraIndexAdapter, error) {
	selector := upstream.NewPassiveRecoverySelector(pool)
	options := pypi.Options{
		PathPrefix:         "/" + idx.Path,
		AdapterID:          "extra:" + idx.Name,
		UpstreamSimplePath: idx.SimplePath,
		ArtifactSigningKey: artifactKey,
		ArtifactSelector:   upstream.NewEgressSelector(pool),
		BlocklistCovered:   deps.blocklistEnabled && blocklist.IsSyncedEcosystem("pypi"),
	}
	if idx.Kind == config.ExtraIndexKindPyTorch {
		family, err := pypi.NewChannelFamily(deps.cache, selector, deps.cacheConfig, deps.database, options)
		if err != nil {
			return nil, fmt.Errorf("create extra index %s channel adapter: %w", idx.Name, err)
		}
		return family, nil
	}
	handler, err := pypi.NewWithOptions(deps.cache, selector, deps.cacheConfig, deps.database, options)
	if err != nil {
		return nil, fmt.Errorf("create extra index %s adapter: %w", idx.Name, err)
	}
	return handler, nil
}
