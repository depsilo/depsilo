package server

import (
	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/config"
	"depsilo/internal/sysmetrics"
)

// cacheSizing is the package cache size of this run. An automatic size is
// computed once per start, so a download in progress never sees the cache
// shrink.
type cacheSizing struct {
	maxBytes  int64
	automatic bool
	// shares caps an ecosystem's logical bytes ([cache.ecosystem_share_percent]).
	shares map[string]int64
	// freeKnown and free describe the cache filesystem at start.
	freeKnown bool
	free      int64
}

// resolveCacheSizing measures the cache filesystem and what the cache holds,
// and applies config.EffectiveCacheBytes.
func resolveCacheSizing(database *gorm.DB, cfg *config.Config) cacheSizing {
	var cached int64
	if err := database.Raw("SELECT COALESCE(SUM(size), 0) FROM cache_entries").Scan(&cached).Error; err != nil {
		zap.L().Warn("measure cached bytes for the cache size", zap.Error(err))
	}
	sizing := cacheSizing{}
	if cfg.Storage.Type != "s3" {
		if _, free, err := sysmetrics.DiskSpace(cfg.Storage.Path); err == nil {
			sizing.free, sizing.freeKnown = free, true
		} else if cfg.Cache.MaxSizeGB <= 0 {
			zap.L().Warn("free space of the cache disk is unknown; the automatic cache size uses its fallback", zap.Error(err))
		}
	}
	sizing.maxBytes, sizing.automatic = config.EffectiveCacheBytes(cfg.Storage.Type, cfg.Cache.MaxSizeGB, sizing.free, cached, sizing.freeKnown)
	sizing.shares = config.ShareBytes(sizing.maxBytes, cfg.Cache.EcosystemSharePercent)
	zap.L().Info("cache size",
		zap.Int64("max_bytes", sizing.maxBytes),
		zap.Bool("automatic", sizing.automatic),
		zap.Int64("cached_bytes", cached),
	)
	if sizing.automatic && sizing.maxBytes < config.SmallCacheWarningBytes {
		zap.L().Warn("the cache disk is nearly full: the automatic cache size is under 1 GiB; free space on it or set [cache] max_size_gb",
			zap.Int64("max_bytes", sizing.maxBytes))
	}
	return sizing
}
