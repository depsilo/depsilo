package upstream

import (
	"context"
	"fmt"
	"net/http"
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
			zap.L().Debug("upstream in passive probe mode, skipping health check",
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
	runUpstreamHealthCheckWithTiming(ctx, u, database, interval, defaultHealthWorkerTiming)
}

func runUpstreamHealthCheckWithTiming(ctx context.Context, u *Upstream, database *gorm.DB, interval time.Duration, timing healthWorkerTiming) {
	zap.L().Debug("starting health check goroutine",
		zap.String("upstream", u.Name),
		zap.Duration("interval", interval))
	apply := func(result ProbeResult) {
		if ctx.Err() != nil {
			// A probe cut short by shutdown or a worker replacement says
			// nothing about the upstream.
			return
		}
		u.applyProbe(result)
		if err := persistProbe(ctx, database, u, result); err != nil {
			zap.L().Warn("persist upstream probe", zap.Uint("upstream_id", u.ID), zap.Error(err))
		}
	}
	check := func() { apply(probe(ctx, u)) }

	// Probe as soon as the worker starts: persisted unhealthy state must not
	// leave a recovered active upstream unavailable for a full interval after
	// every service restart or runtime worker replacement. The warm-up
	// samples then replace a persisted average that may describe another
	// network with the median of fresh ones.
	samples := make([]time.Duration, 0, warmupProbes)
	for index := range warmupProbes {
		if index > 0 && !sleepContext(ctx, timing.warmupSpacing) {
			return
		}
		if ctx.Err() != nil {
			return
		}
		result := probe(ctx, u)
		if result.Healthy {
			samples = append(samples, result.Latency)
		}
		if index == warmupProbes-1 {
			result.warmupMedian = medianDuration(samples)
		}
		apply(result)
	}

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			check()
		case <-u.recheck:
			if !recheckUntilHealthy(ctx, u, check, timing.recheckInitial, timing.recheckMax) {
				return
			}
		case <-u.probeNow:
			// Slow successes ask for a fresh sample, at most once per
			// probeNowSpacing after the newest probe.
			if time.Since(u.HealthSnapshot().LastCheckedAt) >= timing.probeNowSpacing {
				check()
			}
		}
	}
}

func sleepContext(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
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

// probe sends one HEAD to the Upstream's protocol path (probeURL) on a fresh
// connection, following redirects, and times it to the final response
// headers. Any status below 500 is healthy: a 404 still says the member
// answers and how fast.
func probe(ctx context.Context, u *Upstream) ProbeResult {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodHead, u.probeURL(), nil)
	if err != nil {
		return ProbeResult{CheckedAt: time.Now().UTC(), Err: err}
	}
	req.Header.Set("User-Agent", "depsilo/0.1")

	client := u.probeClient
	if client == nil {
		client = u.client
	}
	start := time.Now()
	resp, err := client.Do(req)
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
			LatencyMs:  LatencyMilliseconds(result.Latency),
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
			"avg_latency_ms":  LatencyMilliseconds(health.AvgLatency),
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
