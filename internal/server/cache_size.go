package server

import (
	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/cache"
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

// freeSpaceReserve is the free space a single Hugging Face file must leave
// on the cache disk to be stored.
const freeSpaceReserve = int64(1) << 30

// cacheDiskSpace measures the filesystem of the cache path. Tests replace it
// to stand for a full disk.
var cacheDiskSpace = sysmetrics.DiskSpace

// huggingFaceGuard reports whether a Hugging Face file of the announced size
// may be stored: at most the share's target (so one file cannot flush the
// share at once) and, on local storage, at most the current free space less
// 1 GiB. A file it refuses streams to the client without being stored.
func (sizing cacheSizing) huggingFaceGuard(cfg *config.Config) func(size int64) bool {
	limit := sizing.maxBytes
	if share, ok := sizing.shares["huggingface"]; ok {
		limit = share
	}
	limit = limit / 100 * int64(cache.DefaultRetentionPolicy(limit, cfg.Cache.LRUThreshold).TargetPercent)
	local := cfg.Storage.Type != "s3"
	path := cfg.Storage.Path
	return func(size int64) bool {
		if size > limit {
			return false
		}
		if !local {
			return true
		}
		_, free, err := cacheDiskSpace(path)
		return err != nil || size <= free-freeSpaceReserve
	}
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
		if _, free, err := cacheDiskSpace(cfg.Storage.Path); err == nil {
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
