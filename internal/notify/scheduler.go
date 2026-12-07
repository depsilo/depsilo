package notify

import (
	"context"
	"errors"
	"time"

	"go.uber.org/zap"

	"depsilo/internal/asyncruntime"
	"depsilo/internal/upstream"
)

// SchedulerConfig holds the polling knobs for the webhook scheduler.
type SchedulerConfig struct {
	CheckInterval time.Duration // how often to poll (default 60s)
	DiskThreshold float64       // 0.0–1.0; trigger when usage exceeds (reserved for future)
	Pools         map[string]*upstream.Pool
}

// StartScheduler runs periodic checks and dispatches events when thresholds are crossed.
// It blocks until ctx is cancelled.
func StartScheduler(ctx context.Context, n *Notifier, cfg SchedulerConfig) {
	if cfg.CheckInterval <= 0 {
		cfg.CheckInterval = 60 * time.Second
	}
	if cfg.DiskThreshold <= 0 {
		cfg.DiskThreshold = 0.85
	}

	zap.L().Info("webhook scheduler started",
		zap.Duration("interval", cfg.CheckInterval),
	)

	// Wait for system to initialise, then run first check
	select {
	case <-ctx.Done():
		return
	case <-time.After(10 * time.Second):
	}

	// Immediate first run
	runChecks(ctx, n, cfg)

	ticker := time.NewTicker(cfg.CheckInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			runChecks(ctx, n, cfg)
		}
	}
}

func runChecks(ctx context.Context, n *Notifier, cfg SchedulerConfig) {
	if err := n.LoadConfigs(ctx); err != nil {
		if ctx.Err() != nil || errors.Is(err, context.Canceled) {
			return
		}
		// Keep checking against the last successfully loaded snapshot. A
		// transient database failure should not erase known notification routes.
		zap.L().Warn("failed to reload webhook configs", zap.Error(err))
	}
	checkUpstreamHealth(ctx, n, cfg.Pools)
}

// checkUpstreamHealth fires an event when ALL upstreams for any ecosystem are unhealthy.
func checkUpstreamHealth(ctx context.Context, n *Notifier, pools map[string]*upstream.Pool) {
	if pools == nil {
		return
	}
	for eco, pool := range pools {
		upstreams := pool.Snapshot()
		if len(upstreams) == 0 {
			continue
		}
		allDown := true
		for _, u := range upstreams {
			health := u.HealthSnapshot()
			if health.Healthy {
				allDown = false
				break
			}
		}
		if allDown {
			event := Event{
				Type:      EventUpstreamDown,
				Severity:  "critical",
				Title:     "All " + eco + " upstreams are down",
				Message:   "All upstream mirrors for " + eco + " are unreachable. Depsilo will serve stale cache if available.",
				Timestamp: time.Now(),
			}
			logDispatchAdmission(ctx, event, n.Dispatch(event))
			zap.L().Warn("webhook: all upstreams down", zap.String("ecosystem", eco))
		}
	}
}

func logDispatchAdmission(ctx context.Context, event Event, err error) {
	if err == nil || ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, asyncruntime.ErrClosed) {
		return
	}
	zap.L().Warn("webhook dispatch was not admitted",
		zap.String("event_type", event.Type),
		zap.Error(err),
	)
}
