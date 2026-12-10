package admin

import (
	"context"
	"sort"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/api/contract"
	"depsilo/internal/config"
	"depsilo/internal/db"
)

// CacheRuntime reports the package cache size this run uses, which an
// automatic size fixes at start, and the usage of each ecosystem share.
type CacheRuntime struct {
	db        *gorm.DB
	maxBytes  int64
	automatic bool
	percent   map[string]int
}

// NewCacheRuntime describes a run whose cache holds maxBytes.
func NewCacheRuntime(database *gorm.DB, maxBytes int64, automatic bool, sharePercent map[string]int) *CacheRuntime {
	return &CacheRuntime{db: database, maxBytes: maxBytes, automatic: automatic, percent: sharePercent}
}

func (runtime *CacheRuntime) snapshot(ctx context.Context) *contract.AdminCacheRuntime {
	if runtime == nil || runtime.maxBytes <= 0 {
		return nil
	}
	out := &contract.AdminCacheRuntime{
		EffectiveMaxBytes: runtime.maxBytes,
		Automatic:         runtime.automatic,
		Shares:            []contract.AdminCacheShare{},
	}
	shares := config.ShareBytes(runtime.maxBytes, runtime.percent)
	names := make([]string, 0, len(shares))
	for name := range shares {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		var used int64
		if runtime.db != nil {
			if err := runtime.db.WithContext(ctx).Model(&db.CacheEntry{}).
				Where("adapter_type = ?", name).Select("COALESCE(SUM(size), 0)").Scan(&used).Error; err != nil {
				zap.L().Warn("measure cache share usage", zap.String("ecosystem", name), zap.Error(err))
			}
		}
		out.Shares = append(out.Shares, contract.AdminCacheShare{
			AdapterType: name, Percent: runtime.percent[name], MaxBytes: shares[name], UsedBytes: used,
		})
	}
	return out
}
