package server

import (
	"fmt"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/config"
	"depsilo/internal/upstreamupdates"
)

// startUpstreamUpdates starts the producer that refreshes cached metadata
// ahead of requests, unless the configuration or isolated mode turns it off.
func startUpstreamUpdates(cfg *config.Config, database *gorm.DB, refresher upstreamupdates.Refresher, submit submitBackgroundFunc) error {
	if cfg.Offline.Enabled {
		zap.L().Info("proactive upstream metadata updates disabled in isolated mode")
		return nil
	}
	if !cfg.UpstreamUpdates.IsEnabled() {
		zap.L().Info("proactive upstream metadata updates disabled by config")
		return nil
	}
	interval, enabled, err := config.ParseUpdateCheckInterval(cfg.UpstreamUpdates.CheckInterval)
	if err != nil {
		return fmt.Errorf("configure upstream metadata updates: %w", err)
	}
	if !enabled {
		return nil
	}
	producer, err := upstreamupdates.New(database, interval, refresher)
	if err != nil {
		return fmt.Errorf("build upstream metadata producer: %w", err)
	}
	if err := submit("upstream metadata producer", producer.Run); err != nil {
		return err
	}
	zap.L().Info("proactive upstream metadata updates enabled", zap.Duration("check_interval", interval))
	return nil
}
