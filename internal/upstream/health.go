package upstream

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/db"
)

// RestoreFromDB loads the most recent latency data from the database to
// warm up in-memory metrics after a server restart. Without this, all
// upstreams show 0ms / "--" until the first health check completes.
func RestoreFromDB(pool *Pool, database *gorm.DB) {
	if database == nil {
		return
	}
	for _, u := range pool.Snapshot() {
		var logs []db.UpstreamLatencyLog
		query := database.Where("upstream_id = ? AND healthy = ?", u.ID, true)
		if u.ID == 0 {
			query = query.Where("name = ?", u.Name)
		}
		query.
			Order("datetime(created_at) DESC").
			Limit(10).
			Find(&logs)

		if len(logs) == 0 {
			continue
		}

		var total int64
		for _, l := range logs {
			total += l.LatencyMs
		}
		avgMs := total / int64(len(logs))

		u.mu.Lock()
		u.health.avgLatency = time.Duration(avgMs) * time.Millisecond
		u.health.healthy = logs[0].Healthy
		u.health.lastCheckedAt = logs[0].CreatedAt
		u.mu.Unlock()

		zap.L().Debug("restored upstream metrics from db",
			zap.String("upstream", u.Name),
			zap.Int64("avg_latency_ms", avgMs),
			zap.Int("data_points", len(logs)),
		)
	}
}

// StartHealthCheck runs one goroutine per active-mode upstream and blocks until
// they all stop. Each worker probes immediately and then on its configured
// interval. Passive-mode upstreams rely on request-time Report() calls.
func StartHealthCheck(ctx context.Context, pool *Pool, database *gorm.DB, defaultInterval time.Duration) {
	var workers sync.WaitGroup
	for _, u := range pool.Snapshot() {
		if u.ProbeMode != "active" {
			zap.L().Info("upstream in passive probe mode, skipping health check",
				zap.String("upstream", u.Name))
			continue
		}
		interval := u.ProbeInterval
		if interval <= 0 {
			interval = defaultInterval
		}
		workers.Add(1)
		go func() {
			defer workers.Done()
			runUpstreamHealthCheck(ctx, u, database, interval)
		}()
	}
	workers.Wait()
}

// Probe delays while live traffic keeps an upstream out of selection: short
// enough to readmit it soon after a link recovers, capped so an outage costs
// one probe every few minutes.
const (
	breakerRecheckInitial = 30 * time.Second
	breakerRecheckMax     = 5 * time.Minute
)

func runUpstreamHealthCheck(ctx context.Context, u *Upstream, database *gorm.DB, interval time.Duration) {
	runUpstreamHealthCheckWithRecheck(ctx, u, database, interval, breakerRecheckInitial, breakerRecheckMax)
}

func runUpstreamHealthCheckWithRecheck(ctx context.Context, u *Upstream, database *gorm.DB, interval, recheckInitial, recheckMax time.Duration) {
	zap.L().Info("starting health check goroutine",
		zap.String("upstream", u.Name),
		zap.Duration("interval", interval))
	check := func() {
		result := probe(ctx, u)
		u.applyProbe(result)
		if err := persistProbe(ctx, database, u, result); err != nil {
			zap.L().Warn("persist upstream probe", zap.Uint("upstream_id", u.ID), zap.Error(err))
		}
	}

	// Probe once as soon as the worker starts. Persisted unhealthy state must
	// not leave a recovered active upstream unavailable for a full interval
	// after every service restart or runtime worker replacement.
	select {
	case <-ctx.Done():
		return
	default:
	}
	check()

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			check()
		case <-u.recheck:
			if !recheckUntilHealthy(ctx, u, check, recheckInitial, recheckMax) {
				return
			}
		}
	}
}

// recheckUntilHealthy probes on a doubling delay until the upstream is healthy
// again, so traffic returns soon after the link recovers instead of after a
// full probe interval. It reports false when ctx ends first.
func recheckUntilHealthy(ctx context.Context, u *Upstream, check func(), delay, maxDelay time.Duration) bool {
	for !u.IsHealthy() {
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return false
		case <-timer.C:
		}
		check()
		delay = min(2*delay, maxDelay)
	}
	return true
}

func probe(ctx context.Context, u *Upstream) ProbeResult {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	// Upstream URLs are directory bases for adapter-relative requests. Probe
	// the canonical directory form directly: several mirrors redirect a
	// slashless path to legacy or internal hosts even though child resources
	// under that same base are healthy.
	targetURL := u.URL
	if !strings.HasSuffix(targetURL, "/") {
		targetURL += "/"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, targetURL, nil)
	if err != nil {
		return ProbeResult{CheckedAt: time.Now().UTC(), Err: err}
	}
	req.Header.Set("User-Agent", "depsilo/0.1")

	start := time.Now()
	resp, err := u.client.Do(req)
	result := ProbeResult{Latency: time.Since(start), CheckedAt: time.Now().UTC(), Err: err}
	if err == nil {
		resp.Body.Close()
		result.Healthy = resp.StatusCode < 500
		if !result.Healthy {
			result.Err = &StatusError{Code: resp.StatusCode}
		}
	}
	return result
}

func persistProbe(ctx context.Context, database *gorm.DB, u *Upstream, result ProbeResult) error {
	if database == nil {
		return nil
	}
	return persistProbeHealth(ctx, database, u, u.HealthSnapshot(), result)
}

// persistProbeHealth persists a health snapshot taken before its transaction
// began; a manual check may have committed a newer one in between, which the
// conditional update in persistHealthSnapshot keeps.
func persistProbeHealth(ctx context.Context, database *gorm.DB, u *Upstream, health HealthSnapshot, result ProbeResult) error {
	return database.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := persistHealthSnapshot(tx, u, health); err != nil {
			return err
		}
		return tx.Create(&db.UpstreamLatencyLog{
			UpstreamID: u.ID,
			Name:       u.Name,
			LatencyMs:  result.Latency.Milliseconds(),
			Healthy:    result.Healthy,
			CreatedAt:  result.CheckedAt,
		}).Error
	})
}

// persistHealthSnapshot publishes only observations newer than the durable
// state. A zero-row conditional update is a benign stale result when the
// Upstream still exists; a deleted Upstream remains an error so callers never
// append an orphan latency record.
func persistHealthSnapshot(tx *gorm.DB, u *Upstream, health HealthSnapshot) error {
	if u.ID == 0 {
		return nil
	}
	updated := tx.Model(&db.UpstreamRecord{}).
		Where("id = ? AND last_checked_at < ?", u.ID, health.LastCheckedAt).
		Updates(map[string]any{
			"healthy":         health.Healthy,
			"avg_latency_ms":  health.AvgLatency.Milliseconds(),
			"success_rate":    health.SuccessRate,
			"last_checked_at": health.LastCheckedAt,
		})
	if updated.Error != nil {
		return updated.Error
	}
	if updated.RowsAffected == 1 {
		return nil
	}
	var exists int64
	if err := tx.Model(&db.UpstreamRecord{}).Where("id = ?", u.ID).Count(&exists).Error; err != nil {
		return err
	}
	if exists == 0 {
		return fmt.Errorf("persist upstream %d: expected one row, updated 0", u.ID)
	}
	return nil
}

// StartLatencyLogCleanup periodically removes latency logs older than 7 days.
func StartLatencyLogCleanup(ctx context.Context, database *gorm.DB) {
	ticker := time.NewTicker(24 * time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			cutoff := time.Now().AddDate(0, 0, -7).UTC()
			database.Where("datetime(created_at) < datetime(?)", cutoff).Delete(&db.UpstreamLatencyLog{})
			zap.L().Info("cleaned up old latency logs", zap.Time("cutoff", cutoff))
		}
	}
}
