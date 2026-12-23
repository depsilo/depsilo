package admin

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/accesslog"
	"depsilo/internal/api/contract"
	"depsilo/internal/db"
	"depsilo/internal/exposure"
	"depsilo/internal/servetls"
	"depsilo/internal/upstream"
)

type DashboardHandler struct {
	db         *gorm.DB
	pools      map[string]*upstream.Pool
	ecosystems []string
	useRollup  bool
	maxBytes   int64
	// lruThresholdPercent is the cache usage at which LRU cleanup runs; a
	// healthy cache sits just below it.
	lruThresholdPercent int
	now                 func() time.Time
	usage               accesslog.UsageReader
	publicClients       *exposure.Monitor
	isolated            bool
	https               func() servetls.Status
}

func NewDashboardHandler(database *gorm.DB, pools map[string]*upstream.Pool, ecosystems []string, useRollup bool, maxBytes int64, lruThresholdPercent int, usageReaders ...accesslog.UsageReader) *DashboardHandler {
	handler := &DashboardHandler{
		db:         database,
		pools:      pools,
		ecosystems: ecosystems,
		useRollup:  useRollup,
		maxBytes:   maxBytes,
		now:        time.Now,

		lruThresholdPercent: lruThresholdPercent,
	}
	if len(usageReaders) > 0 {
		handler.usage = usageReaders[0]
	}
	return handler
}

// SetPublicClients adds the record of clients from public networks, and its
// acknowledgement, to the dashboard. Without it the record is empty.
func (h *DashboardHandler) SetPublicClients(monitor *exposure.Monitor) {
	h.publicClients = monitor
}

// SetHTTPS adds the state of the service's own HTTPS certificate, read for
// every answer. Without it the dashboard reports plain HTTP.
func (h *DashboardHandler) SetHTTPS(status func() servetls.Status) {
	h.https = status
}

// SetIsolated records that the instance runs in isolated mode ([offline]),
// which the dashboard reports so the Overview can name the mode. Without it
// the dashboard reports a connected instance.
func (h *DashboardHandler) SetIsolated(isolated bool) {
	h.isolated = isolated
}

func (h *DashboardHandler) GetDashboard(c *gin.Context) {
	response, err := h.buildDashboard(c.Request.Context(), normalizeWindowRange(c.Query("range")), time.Now().UTC())
	if err != nil {
		dashboardDatabaseError(c, err)
		return
	}
	c.JSON(http.StatusOK, response)
}

func (h *DashboardHandler) buildDashboard(ctx context.Context, spec windowRange, now time.Time) (contract.DashboardResponse, error) {
	var none contract.DashboardResponse

	// Rolling windows replace the calendar-day "today" concept. The headline
	// cards report the last 24 hours; the change indicators below them
	// compare against the preceding 24 hours (i.e. now-48h..now-24h).
	last24h, err := h.aggWindow(ctx, now.Add(-24*time.Hour), now)
	if err != nil {
		return none, err
	}
	prev24h, err := h.aggWindow(ctx, now.Add(-48*time.Hour), now.Add(-24*time.Hour))
	if err != nil {
		return none, err
	}
	from, err := h.resolvePeriod(ctx, spec, now)
	if err != nil {
		return none, err
	}
	period, err := h.periodTotals(ctx, spec, from, now)
	if err != nil {
		return none, err
	}
	coverageStart, coverageMeasured, err := h.originCoverageStart(ctx)
	if err != nil {
		return none, err
	}
	usage, err := h.dependencyUsage(ctx)
	if err != nil {
		return none, err
	}
	dailyStats, err := h.dailyStats(ctx, now)
	if err != nil {
		return none, err
	}
	topPackages, err := h.topPackages(ctx)
	if err != nil {
		return none, err
	}
	cacheUsagePercent, err := h.cacheUsagePercent(ctx)
	if err != nil {
		return none, err
	}
	publicClients, err := h.publicClients.Report(ctx)
	if err != nil {
		return none, err
	}

	response := contract.DashboardResponse{
		CacheUsagePercent:        cacheUsagePercent,
		CacheLRUThresholdPercent: h.lruThresholdPercent,
		Offline:                  h.isolated,
		Usage: contract.DashboardUsage{
			State:                    contract.DashboardUsageState(usage.State),
			FirstSuccessfulRequestAt: usage.FirstSuccessfulRequestAt,
		},
		Range: contract.DashboardRangeSpan{
			Key:      contract.DashboardRange(spec.key),
			Start:    from.UTC().Format(time.RFC3339),
			End:      now.Format(time.RFC3339),
			Archived: period.archived,
		},
		Window: windowPayload(period.current),
		// Metering starts when the database is created, so no recorded
		// request predates it: once that start is recorded, the upstream
		// totals of any period are complete, one that starts earlier included.
		OriginCoverage: contract.OriginCoverage{
			Measured:       coverageMeasured,
			WindowComplete: coverageMeasured,
		},
		Last24h:       rollingDay(last24h),
		Prev24h:       rollingDay(prev24h),
		DailyStats:    dailyStats,
		Upstreams:     h.upstreamCards(now),
		TopPackages:   topPackages,
		PublicClients: publicClientsContract(publicClients),
		HTTPS:         h.httpsContract(),
	}
	response.Last24h.HitCount = &last24h.Hits
	if coverageMeasured {
		since := coverageStart.Format(time.RFC3339)
		response.OriginCoverage.Since = &since
	} else {
		// Without a recorded metering start, the upstream side of a saving is
		// unknown.
		response.Window.SavedBytes = nil
	}
	if spec.key != allTimeKey {
		prev := windowPayload(period.previous)
		// The instance existed for only part of a previous period that began
		// before the database did, so that saving is withheld and no change
		// is computed against it.
		if !coverageMeasured || from.Add(-spec.duration).Before(coverageStart) {
			prev.SavedBytes = nil
		}
		response.Prev = &prev
	}
	return response, nil
}

// resolvePeriod returns the start of the selected Overview period, which ends
// at now. All time starts where coverage begins, or at now when nothing has
// been recorded.
func (h *DashboardHandler) resolvePeriod(ctx context.Context, spec windowRange, now time.Time) (time.Time, error) {
	if spec.key != allTimeKey {
		return now.Add(-spec.duration), nil
	}
	start, ok, err := h.allTimeStart(ctx)
	if err != nil || !ok || !start.Before(now) {
		return now, err
	}
	return start, nil
}

// periodAggregates holds the figures of the selected Overview period. All time has
// no previous period; only all time reports archived.
type periodAggregates struct {
	current, previous aggSnapshot
	archived          *bool
}

// periodTotals reads raw rows for exact 1h/24h boundaries; 7d/30d read the
// hourly rollup so polling stays bounded. Both cover the same request set: hit
// and miss rows.
func (h *DashboardHandler) periodTotals(ctx context.Context, spec windowRange, from, now time.Time) (periodAggregates, error) {
	var totals periodAggregates
	var err error
	if spec.key == allTimeKey {
		if totals.current, err = h.aggAllTime(ctx, now); err != nil {
			return totals, err
		}
		archived, err := h.hasArchive(ctx)
		totals.archived = &archived
		return totals, err
	}
	aggregateWindow := h.aggWindow
	if spec.rollup && h.useRollup {
		aggregateWindow = h.aggWindowHourly
	}
	if totals.current, err = aggregateWindow(ctx, from, now); err != nil {
		return totals, err
	}
	totals.previous, err = aggregateWindow(ctx, from.Add(-spec.duration), from)
	return totals, err
}

func (h *DashboardHandler) dependencyUsage(ctx context.Context) (db.DependencyUsage, error) {
	if h.usage != nil {
		return h.usage.DependencyUsage(ctx)
	}
	return db.ReadDependencyUsage(ctx, h.db)
}

// dailyStats counts requests per day and ecosystem for the last 7 days.
func (h *DashboardHandler) dailyStats(ctx context.Context, now time.Time) ([]contract.DashboardDailyStat, error) {
	var stats []contract.DashboardDailyStat
	sevenDaysAgo := now.AddDate(0, 0, -7)
	if h.useRollup {
		// Read from access_log_hourly (not access_log_daily) so today's
		// partial-hour data is included — daily lags until the nightly
		// compactor runs and would render today as 0.
		err := h.db.WithContext(ctx).Table("access_log_hourly").
			Select("date, adapter_type, COALESCE(SUM(request_count),0) AS count").
			Where("date >= ?", sevenDaysAgo.Format("2006-01-02")).
			Group("date, adapter_type").Order("date").
			Scan(&stats).Error
		return stats, err
	}
	err := h.db.WithContext(ctx).Model(&db.AccessLog{}).
		Select("DATE(created_at) as date, adapter_type, COUNT(*) as count").
		Where("datetime(created_at) >= datetime(?)", sevenDaysAgo).
		Group("date, adapter_type").Order("date").
		Scan(&stats).Error
	return stats, err
}

func (h *DashboardHandler) upstreamCards(now time.Time) []contract.DashboardUpstream {
	upstreams := make([]contract.DashboardUpstream, 0)
	for _, name := range h.ecosystems {
		pool := h.pools[name]
		if pool == nil {
			continue
		}
		inUse := pool.InUse(now)
		for _, u := range pool.Snapshot() {
			health := u.HealthSnapshot()
			upstreams = append(upstreams, contract.DashboardUpstream{
				ID:           u.ID,
				Name:         u.Name,
				Adapter:      name,
				Healthy:      health.Healthy,
				AvgLatencyMs: upstream.LatencyMilliseconds(health.AvgLatency),
				SuccessRate:  health.SuccessRate,
				InUse:        inUse[u.ID],
			})
		}
	}
	return upstreams
}

// topPackages ranks the ten most requested packages, grouped by ecosystem.
func (h *DashboardHandler) topPackages(ctx context.Context) (map[string][]contract.DashboardTopPackage, error) {
	query := h.db.WithContext(ctx).Model(&db.AccessLog{}).
		Select("adapter_type, package_name, COUNT(*) AS hit_count")
	if h.useRollup {
		query = h.db.WithContext(ctx).Table("access_log_package_daily").
			Select("adapter_type, package_name, COALESCE(SUM(request_count),0) AS hit_count")
	}
	var rows []struct {
		AdapterType string
		PackageName string
		HitCount    int64
	}
	if err := query.
		Where("package_name != ''").
		Group("adapter_type, package_name").
		Order("hit_count DESC, adapter_type ASC, package_name ASC").
		Limit(10).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	packages := make(map[string][]contract.DashboardTopPackage)
	for _, row := range rows {
		packages[row.AdapterType] = append(packages[row.AdapterType], contract.DashboardTopPackage{
			Name:     row.PackageName,
			HitCount: row.HitCount,
		})
	}
	return packages, nil
}

// cacheUsagePercent is nil when the cache has no size limit.
func (h *DashboardHandler) cacheUsagePercent(ctx context.Context) (*float64, error) {
	if h.maxBytes <= 0 {
		return nil, nil
	}
	var totalSize int64
	if err := h.db.WithContext(ctx).Model(&db.CacheEntry{}).
		Select("COALESCE(SUM(size), 0)").
		Scan(&totalSize).Error; err != nil {
		return nil, err
	}
	percent := float64(totalSize) / float64(h.maxBytes) * 100
	return &percent, nil
}

// rollingDay is one of the two headline 24-hour windows.
func rollingDay(s aggSnapshot) contract.DashboardWindow {
	window := contract.DashboardWindow{
		TotalRequests: s.Total,
		HitRate:       s.hitRate(),
		BytesServed:   s.Bytes,
	}
	if s.Total > 0 {
		window.AvgLatencyMs = float64(s.SumLatency) / float64(s.Total)
	}
	return window
}

func (h *DashboardHandler) httpsContract() contract.HTTPSStatus {
	body := contract.HTTPSStatus{Names: []string{}}
	if h.https == nil {
		return body
	}
	status := h.https()
	body.Active, body.Detail = status.Active, status.Detail
	body.Names = append(body.Names, status.Names...)
	body.NotAfter = contract.NullableTime(status.NotAfter)
	if status.Problem != servetls.ProblemNone {
		problem := contract.HTTPSProblem(status.Problem)
		body.Problem = &problem
	}
	return body
}

func dashboardDatabaseError(c *gin.Context, err error) {
	zap.L().Error("load dashboard statistics", zap.Error(err))
	c.JSON(http.StatusInternalServerError, gin.H{
		"code":    "DB_ERROR",
		"message": "failed to load dashboard statistics",
	})
}

// aggSnapshot is the cross-cutting count/SUM tuple every rolling-window
// query of the dashboard wants. Defined as a struct (not gin.H) so the
// SQL Scan can land in fixed fields without reflection.
type aggSnapshot struct {
	Total            int64
	Hits             int64
	Bytes            int64
	UpstreamRequests int64
	UpstreamBytes    int64
	SumLatency       int64
	SumHitLatency    int64
	SumMissLatency   int64
	HitBytes         int64
	MissBytes        int64
	Errors           int64
	// BackgroundUpstream* are the part of Upstream* no client request
	// carried; the rollups hold them, raw access rows never do.
	BackgroundUpstreamRequests int64
	BackgroundUpstreamBytes    int64
}

func (s aggSnapshot) hitRate() float64 {
	if s.Total <= 0 {
		return 0
	}
	return float64(s.Hits) / float64(s.Total)
}

func (s aggSnapshot) avgHitLatency() float64 {
	if s.Hits <= 0 {
		return 0
	}
	return float64(s.SumHitLatency) / float64(s.Hits)
}

func (s aggSnapshot) avgMissLatency() float64 {
	misses := s.Total - s.Hits
	if misses <= 0 {
		return 0
	}
	return float64(s.SumMissLatency) / float64(misses)
}

// aggWindow runs one SUM over access_logs for [from, to). Raw rather than
// rollup because rolling windows aren't hour-aligned — access_log_hourly's
// granularity would force snap-to-hour which silently dropped the partial
// most-recent hour. 24h of raw rows scans cheaply (~thousands of rows on a
// busy server) and the same query also covers the prev-24h comparison.
func (h *DashboardHandler) aggWindow(ctx context.Context, from, to time.Time) (aggSnapshot, error) {
	var out aggSnapshot
	err := h.db.WithContext(ctx).Model(&db.AccessLog{}).
		Select(`COUNT(*) AS total,
			COALESCE(SUM(CASE WHEN hit = 1 THEN 1 ELSE 0 END), 0) AS hits,
			COALESCE(SUM(bytes_sent), 0) AS bytes,
			COALESCE(SUM(upstream_requests), 0) AS upstream_requests,
			COALESCE(SUM(upstream_bytes), 0) AS upstream_bytes,
			COALESCE(SUM(latency_ms), 0) AS sum_latency,
			COALESCE(SUM(CASE WHEN hit = 1 THEN latency_ms ELSE 0 END), 0) AS sum_hit_latency,
			COALESCE(SUM(CASE WHEN hit = 0 THEN latency_ms ELSE 0 END), 0) AS sum_miss_latency,
			COALESCE(SUM(CASE WHEN hit = 1 THEN bytes_sent ELSE 0 END), 0) AS hit_bytes,
			COALESCE(SUM(CASE WHEN hit = 0 THEN bytes_sent ELSE 0 END), 0) AS miss_bytes,
			COALESCE(SUM(CASE WHEN status_code >= 500 THEN 1 ELSE 0 END), 0) AS errors`).
		// Empty cache_result is retained for pre-diagnostics rows. New
		// diagnostic rows use "unknown" for blocked/incomplete outcomes;
		// those must not inflate the hit-rate denominator or served bytes.
		Where("created_at >= ? AND created_at < ? AND cache_result IN (?, ?)", from, to, "hit", "miss").
		Scan(&out).Error
	if err != nil {
		return out, err
	}
	requests, bytes, err := h.backgroundWindow(ctx, from, to)
	out.UpstreamRequests += requests
	out.UpstreamBytes += bytes
	out.BackgroundUpstreamRequests, out.BackgroundUpstreamBytes = requests, bytes
	return out, err
}

// backgroundWindow sums the background upstream traffic of [from, to) from
// the five-minute rollup, the only grain raw windows can merge with. Raw
// access rows never carry background traffic, and without rollups it is not
// recorded.
func (h *DashboardHandler) backgroundWindow(ctx context.Context, from, to time.Time) (int64, int64, error) {
	if !h.useRollup {
		return 0, 0, nil
	}
	var sums struct {
		Requests int64
		Bytes    int64
	}
	err := h.db.WithContext(ctx).Table("access_log_five_minutely").
		Select(`COALESCE(SUM(background_upstream_requests), 0) AS requests,
			COALESCE(SUM(background_upstream_bytes), 0) AS bytes`).
		Where("bucket_start >= ? AND bucket_start < ?", from.Unix(), to.Unix()).
		Scan(&sums).Error
	return sums.Requests, sums.Bytes, err
}

// aggWindowHourly is the coarse-range equivalent of aggWindow. It reads the
// hourly rollup (retained for a year by default) instead of scanning raw rows,
// so a 30d Overview refresh never walks the access log. The recorder folds only
// hit and miss rows into rollups, matching the raw filter above.
func (h *DashboardHandler) aggWindowHourly(ctx context.Context, from, to time.Time) (aggSnapshot, error) {
	var out aggSnapshot
	from, to = from.UTC(), to.UTC()
	err := h.db.WithContext(ctx).Table("access_log_hourly").
		Select(`COALESCE(SUM(request_count), 0) AS total,
			COALESCE(SUM(CASE WHEN hit = 1 THEN request_count ELSE 0 END), 0) AS hits,
			COALESCE(SUM(total_bytes), 0) AS bytes,
			COALESCE(SUM(upstream_requests), 0) AS upstream_requests,
			COALESCE(SUM(upstream_bytes), 0) AS upstream_bytes,
			COALESCE(SUM(sum_latency_ms), 0) AS sum_latency,
			COALESCE(SUM(CASE WHEN hit = 1 THEN sum_latency_ms ELSE 0 END), 0) AS sum_hit_latency,
			COALESCE(SUM(CASE WHEN hit = 0 THEN sum_latency_ms ELSE 0 END), 0) AS sum_miss_latency,
			COALESCE(SUM(CASE WHEN hit = 1 THEN total_bytes ELSE 0 END), 0) AS hit_bytes,
			COALESCE(SUM(CASE WHEN hit = 0 THEN total_bytes ELSE 0 END), 0) AS miss_bytes,
			COALESCE(SUM(error_count), 0) AS errors,
			COALESCE(SUM(background_upstream_requests), 0) AS background_upstream_requests,
			COALESCE(SUM(background_upstream_bytes), 0) AS background_upstream_bytes`).
		Where(`(date > ? OR (date = ? AND hour >= ?))
			AND (date < ? OR (date = ? AND hour <= ?))`,
			from.Format("2006-01-02"), from.Format("2006-01-02"), from.Hour(),
			to.Format("2006-01-02"), to.Format("2006-01-02"), to.Hour()).
		Scan(&out).Error
	return out, err
}

// windowRange describes one Overview period. Ranges beyond a day use the
// hourly rollup to keep polling bounded; hour-aligned boundaries are the
// documented granularity for those ranges.
type windowRange struct {
	key      string
	duration time.Duration
	rollup   bool
}

var windowRanges = map[string]windowRange{
	"1h":  {key: "1h", duration: time.Hour},
	"24h": {key: "24h", duration: 24 * time.Hour},
	"7d":  {key: "7d", duration: 7 * 24 * time.Hour, rollup: true},
	"30d": {key: "30d", duration: 30 * 24 * time.Hour, rollup: true},
	// Bounded by coverage, not a duration; see allTimeKey.
	allTimeKey: {key: allTimeKey, rollup: true},
}

func normalizeWindowRange(raw string) windowRange {
	if spec, ok := windowRanges[raw]; ok {
		return spec
	}
	return windowRanges["24h"]
}

// windowPayload is the single shape every Overview period block uses, so the
// client never has to guess which fields a given range carries.
func windowPayload(s aggSnapshot) contract.DashboardPeriod {
	misses := s.Total - s.Hits
	avgLatency := 0.0
	if s.Total > 0 {
		avgLatency = float64(s.SumLatency) / float64(s.Total)
	}
	// Estimated wall-clock waiting avoided by serving from cache:
	// (avg miss latency − avg hit latency) × hit requests, from this period's
	// own weighted averages. It is an estimate over comparable samples, not a
	// measured build duration, and stays 0 when either side has no samples —
	// callers gate on hit_requests/miss_requests instead of trusting the 0.
	timeSavedMs := int64(0)
	if s.Hits > 0 && misses > 0 {
		if diff := s.avgMissLatency() - s.avgHitLatency(); diff > 0 {
			timeSavedMs = int64(diff * float64(s.Hits))
		}
	}
	// The net saving: what clients received minus what Depsilo read from
	// upstreams for it, background traffic included. Only a cache hit avoids
	// an upstream read (a coalesced follower, a stale copy and a revalidated
	// one are hits too), so a period without one saved nothing, even when
	// rewritten responses make the bytes served exceed the bytes read.
	saved := s.Bytes - s.UpstreamBytes
	if saved < 0 || s.Hits == 0 {
		saved = 0
	}
	return contract.DashboardPeriod{
		TotalRequests:              s.Total,
		HitCount:                   s.Hits,
		MissCount:                  misses,
		HitRequests:                s.Hits,
		MissRequests:               misses,
		HitRate:                    s.hitRate(),
		BytesServed:                s.Bytes,
		HitBytes:                   s.HitBytes,
		MissBytes:                  s.MissBytes,
		AvgLatencyMs:               avgLatency,
		AvgHitLatencyMs:            s.avgHitLatency(),
		AvgMissLatencyMs:           s.avgMissLatency(),
		TimeSavedMs:                timeSavedMs,
		UpstreamRequests:           s.UpstreamRequests,
		UpstreamBytes:              s.UpstreamBytes,
		BackgroundUpstreamRequests: s.BackgroundUpstreamRequests,
		BackgroundUpstreamBytes:    s.BackgroundUpstreamBytes,
		SavedBytes:                 &saved,
		Errors:                     s.Errors,
	}
}

// originCoverageStart reports when origin metering began: when the database
// was created, so no recorded request predates it. ok is false when the
// database records no start; upstream totals are then not known to be
// complete.
func (h *DashboardHandler) originCoverageStart(ctx context.Context) (time.Time, bool, error) {
	var state db.ControlPlaneState
	if err := h.db.WithContext(ctx).Where("key = ?", db.OriginTrafficCoverageKey).First(&state).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return time.Time{}, false, nil
		}
		return time.Time{}, false, err
	}
	parsed, err := time.Parse(time.RFC3339, state.Value)
	if err != nil {
		return time.Time{}, false, err
	}
	return parsed.UTC(), true, nil
}

type trendSpec struct {
	buckets  int
	interval time.Duration
}

var trendSpecs = map[string]trendSpec{
	"1h":  {buckets: 360, interval: 10 * time.Second},
	"24h": {buckets: 288, interval: 5 * time.Minute},
	"7d":  {buckets: 336, interval: 30 * time.Minute},
	"30d": {buckets: 360, interval: 2 * time.Hour},
}

var sevenDayHourlyFallbackSpec = trendSpec{buckets: 168, interval: time.Hour}

// GetTrends returns a fixed-size UTC-aligned series. The current unfinished
// bucket is always the final point, and absent buckets are represented by
// zero-valued points.
func (h *DashboardHandler) GetTrends(c *gin.Context) {
	rangeParam := c.DefaultQuery("range", "1h")
	spec, ok := trendSpecs[rangeParam]
	if !ok && rangeParam != allTimeKey {
		rangeParam = "7d"
		spec = trendSpecs[rangeParam]
	}

	ctx := c.Request.Context()
	now := h.trendNow()
	var (
		points []contract.DashboardTrendPoint
		err    error
	)
	if rangeParam == allTimeKey {
		points, err = h.trendsAllTime(ctx, now)
	} else if !h.useRollup {
		points, err = h.trendsRaw(ctx, spec, now)
	} else {
		switch rangeParam {
		case "1h":
			points, err = h.trendsRaw(ctx, spec, now)
		case "24h":
			points, err = h.trendsFiveMinutely(ctx, spec, now)
		case "30d":
			points, err = h.trendsHourlyGrouped(ctx, spec, now)
		default: // "7d"
			points, err = h.trendsSevenDays(ctx, spec, now)
		}
	}
	if err != nil {
		zap.L().Error("load dashboard trends", zap.String("range", rangeParam), zap.Error(err))
		c.JSON(http.StatusInternalServerError, gin.H{
			"code":    "DB_ERROR",
			"message": "failed to load dashboard trends",
		})
		return
	}

	c.JSON(http.StatusOK, contract.DashboardTrendsResponse{Points: points})
}

// trendHourBucket is the common aggregate row all three sources produce.
type trendHourBucket struct {
	Bucket           int64
	Requests         int64
	Hits             int64
	Misses           int64
	BytesHit         int64
	BytesMiss        int64
	UpstreamRequests int64
	UpstreamBytes    int64
	SumLatencyMs     int64
	Errors           int64
}

func (b *trendHourBucket) add(other trendHourBucket) {
	b.Requests += other.Requests
	b.Hits += other.Hits
	b.Misses += other.Misses
	b.BytesHit += other.BytesHit
	b.BytesMiss += other.BytesMiss
	b.UpstreamRequests += other.UpstreamRequests
	b.UpstreamBytes += other.UpstreamBytes
	b.SumLatencyMs += other.SumLatencyMs
	b.Errors += other.Errors
}

func (b trendHourBucket) toPoint(bucketStart time.Time) contract.DashboardTrendPoint {
	p := contract.DashboardTrendPoint{
		Bucket:           bucketStart.Unix(),
		Requests:         b.Requests,
		Hits:             b.Hits,
		Misses:           b.Misses,
		BytesHit:         b.BytesHit,
		BytesMiss:        b.BytesMiss,
		BytesServed:      b.BytesHit + b.BytesMiss,
		UpstreamRequests: b.UpstreamRequests,
		UpstreamBytes:    b.UpstreamBytes,
		SumLatencyMs:     b.SumLatencyMs,
		Errors:           b.Errors,
	}
	if b.Requests > 0 {
		p.HitRate = float64(b.Hits) / float64(b.Requests)
		p.AvgLatencyMs = float64(b.SumLatencyMs) / float64(b.Requests)
	}
	return p
}

type trendWindow struct {
	now   time.Time
	start time.Time
	end   time.Time
	spec  trendSpec
}

func makeTrendWindow(now time.Time, spec trendSpec) trendWindow {
	now = now.UTC()
	// Align to the Unix epoch, the grid the SQL bucketing uses. time.Truncate
	// counts from year 1, which differs for intervals that do not divide a day.
	sec := int64(spec.interval / time.Second)
	end := time.Unix((now.Unix()/sec)*sec, 0).UTC()
	return trendWindow{
		now:   now,
		start: end.Add(-time.Duration(spec.buckets-1) * spec.interval),
		end:   end,
		spec:  spec,
	}
}

func (h *DashboardHandler) trendNow() time.Time {
	if h.now == nil {
		return time.Now().UTC()
	}
	return h.now().UTC()
}

func buildTrendPoints(window trendWindow, rows []trendHourBucket) []contract.DashboardTrendPoint {
	lookup := make(map[int64]trendHourBucket, len(rows))
	for _, row := range rows {
		lookup[row.Bucket] = row
	}

	out := make([]contract.DashboardTrendPoint, 0, window.spec.buckets)
	for i := 0; i < window.spec.buckets; i++ {
		bucket := window.start.Add(time.Duration(i) * window.spec.interval)
		out = append(out, lookup[bucket.Unix()].toPoint(bucket))
	}
	return out
}

func (h *DashboardHandler) trendsRaw(ctx context.Context, spec trendSpec, now time.Time) ([]contract.DashboardTrendPoint, error) {
	return h.trendsRawWindow(ctx, makeTrendWindow(now, spec))
}

func (h *DashboardHandler) trendsRawWindow(ctx context.Context, window trendWindow) ([]contract.DashboardTrendPoint, error) {
	rows, err := h.trendRowsRaw(ctx, window)
	if err != nil {
		return nil, err
	}
	return buildTrendPoints(window, rows), nil
}

// trendRowsRaw buckets raw access rows and adds the background upstream
// traffic of the five-minute rollup to each bucket's upstream totals.
func (h *DashboardHandler) trendRowsRaw(ctx context.Context, window trendWindow) ([]trendHourBucket, error) {
	intervalSec := int64(window.spec.interval / time.Second)
	var rows []trendHourBucket
	result := h.db.WithContext(ctx).Model(&db.AccessLog{}).
		Select(`(CAST(strftime('%s', created_at) AS INTEGER) / ?) * ? AS bucket,
			COUNT(*) AS requests,
			COALESCE(SUM(CASE WHEN hit = 1 THEN 1 ELSE 0 END), 0) AS hits,
			COALESCE(SUM(CASE WHEN hit = 0 THEN 1 ELSE 0 END), 0) AS misses,
			COALESCE(SUM(CASE WHEN hit = 1 THEN bytes_sent ELSE 0 END), 0) AS bytes_hit,
			COALESCE(SUM(CASE WHEN hit = 0 THEN bytes_sent ELSE 0 END), 0) AS bytes_miss,
			COALESCE(SUM(upstream_requests), 0) AS upstream_requests,
			COALESCE(SUM(upstream_bytes), 0) AS upstream_bytes,
			COALESCE(SUM(latency_ms), 0) AS sum_latency_ms,
			COALESCE(SUM(CASE WHEN status_code >= 500 THEN 1 ELSE 0 END), 0) AS errors`,
			intervalSec, intervalSec).
		Where("created_at >= ? AND created_at <= ? AND cache_result IN (?, ?)", window.start, window.now, "hit", "miss").
		Group("bucket").Order("bucket ASC").Scan(&rows)
	if result.Error != nil || !h.useRollup {
		return rows, result.Error
	}
	var background []trendHourBucket
	if err := h.db.WithContext(ctx).Table("access_log_five_minutely").
		Select(`(bucket_start / ?) * ? AS bucket,
			COALESCE(SUM(background_upstream_requests), 0) AS upstream_requests,
			COALESCE(SUM(background_upstream_bytes), 0) AS upstream_bytes`,
			intervalSec, intervalSec).
		Where("bucket_start >= ? AND bucket_start <= ?", window.start.Unix(), window.now.Unix()).
		Group("bucket").Scan(&background).Error; err != nil {
		return nil, err
	}
	index := make(map[int64]int, len(rows))
	for i, row := range rows {
		index[row.Bucket] = i
	}
	for _, extra := range background {
		if i, ok := index[extra.Bucket]; ok {
			rows[i].add(extra)
			continue
		}
		rows = append(rows, extra)
	}
	return rows, nil
}

func (h *DashboardHandler) trendsFiveMinutely(ctx context.Context, spec trendSpec, now time.Time) ([]contract.DashboardTrendPoint, error) {
	window := makeTrendWindow(now, spec)
	hasHistory, err := h.hasFiveMinuteHistory(ctx)
	if err != nil {
		return nil, err
	}
	if !hasHistory {
		return h.trendsRawWindow(ctx, window)
	}
	return h.trendsFiveMinutelyWindow(ctx, window)
}

func (h *DashboardHandler) trendsFiveMinutelyWindow(ctx context.Context, window trendWindow) ([]contract.DashboardTrendPoint, error) {
	intervalSec := int64(window.spec.interval / time.Second)
	var rows []trendHourBucket
	result := h.db.WithContext(ctx).Table("access_log_five_minutely").
		Select(`(bucket_start / ?) * ? AS bucket,
			COALESCE(SUM(request_count), 0) AS requests,
			COALESCE(SUM(CASE WHEN hit = 1 THEN request_count ELSE 0 END), 0) AS hits,
			COALESCE(SUM(CASE WHEN hit = 0 THEN request_count ELSE 0 END), 0) AS misses,
			COALESCE(SUM(CASE WHEN hit = 1 THEN total_bytes ELSE 0 END), 0) AS bytes_hit,
			COALESCE(SUM(CASE WHEN hit = 0 THEN total_bytes ELSE 0 END), 0) AS bytes_miss,
			COALESCE(SUM(upstream_requests), 0) AS upstream_requests,
			COALESCE(SUM(upstream_bytes), 0) AS upstream_bytes,
			COALESCE(SUM(sum_latency_ms), 0) AS sum_latency_ms,
			COALESCE(SUM(error_count), 0) AS errors`,
			intervalSec, intervalSec).
		Where("bucket_start >= ? AND bucket_start <= ?", window.start.Unix(), window.now.Unix()).
		Group("bucket").Order("bucket ASC").Scan(&rows)
	if result.Error != nil {
		return nil, result.Error
	}
	return buildTrendPoints(window, rows), nil
}

func (h *DashboardHandler) hasFiveMinuteHistory(ctx context.Context) (bool, error) {
	var exists int
	result := h.db.WithContext(ctx).Table("control_plane_states").
		Select("1").
		Where("key = ?", accesslog.FiveMinuteBackfillMarker).
		Limit(1).
		Scan(&exists)
	if result.Error != nil {
		return false, result.Error
	}
	return exists == 1, nil
}

func (h *DashboardHandler) trendsSevenDays(ctx context.Context, spec trendSpec, now time.Time) ([]contract.DashboardTrendPoint, error) {
	window := makeTrendWindow(now, spec)
	hasHistory, err := h.hasFiveMinuteHistory(ctx)
	if err != nil {
		return nil, err
	}
	if hasHistory {
		return h.trendsFiveMinutelyWindow(ctx, window)
	}
	return h.trendsHourlyGroupedWindow(ctx, makeTrendWindow(now, sevenDayHourlyFallbackSpec))
}

func (h *DashboardHandler) trendsHourlyGrouped(ctx context.Context, spec trendSpec, now time.Time) ([]contract.DashboardTrendPoint, error) {
	return h.trendsHourlyGroupedWindow(ctx, makeTrendWindow(now, spec))
}

func (h *DashboardHandler) trendsHourlyGroupedWindow(ctx context.Context, window trendWindow) ([]contract.DashboardTrendPoint, error) {
	type hourlyRow struct {
		Date             string
		Hour             int
		Requests         int64
		Hits             int64
		Misses           int64
		BytesHit         int64
		BytesMiss        int64
		UpstreamRequests int64
		UpstreamBytes    int64
		SumLatencyMs     int64
		Errors           int64
	}

	var rows []hourlyRow
	result := h.db.WithContext(ctx).Table("access_log_hourly").
		Select(`date, hour,
			COALESCE(SUM(request_count), 0) AS requests,
			COALESCE(SUM(CASE WHEN hit = 1 THEN request_count ELSE 0 END), 0) AS hits,
			COALESCE(SUM(CASE WHEN hit = 0 THEN request_count ELSE 0 END), 0) AS misses,
			COALESCE(SUM(CASE WHEN hit = 1 THEN total_bytes ELSE 0 END), 0) AS bytes_hit,
			COALESCE(SUM(CASE WHEN hit = 0 THEN total_bytes ELSE 0 END), 0) AS bytes_miss,
			COALESCE(SUM(upstream_requests), 0) AS upstream_requests,
			COALESCE(SUM(upstream_bytes), 0) AS upstream_bytes,
			COALESCE(SUM(sum_latency_ms), 0) AS sum_latency_ms,
			COALESCE(SUM(error_count), 0) AS errors`).
		Where(`(date > ? OR (date = ? AND hour >= ?))
			AND (date < ? OR (date = ? AND hour <= ?))`,
			window.start.Format("2006-01-02"), window.start.Format("2006-01-02"), window.start.Hour(),
			window.now.Format("2006-01-02"), window.now.Format("2006-01-02"), window.now.Hour()).
		Group("date, hour").Order("date ASC, hour ASC").Scan(&rows)
	if result.Error != nil {
		return nil, result.Error
	}

	intervalSec := int64(window.spec.interval / time.Second)
	grouped := make(map[int64]trendHourBucket, len(rows))
	for _, row := range rows {
		date, err := time.Parse("2006-01-02", row.Date)
		if err != nil {
			continue
		}
		hourStart := time.Date(date.Year(), date.Month(), date.Day(), row.Hour, 0, 0, 0, time.UTC)
		bucket := (hourStart.Unix() / intervalSec) * intervalSec
		aggregate := grouped[bucket]
		aggregate.Bucket = bucket
		aggregate.add(trendHourBucket{
			Requests:         row.Requests,
			Hits:             row.Hits,
			Misses:           row.Misses,
			BytesHit:         row.BytesHit,
			BytesMiss:        row.BytesMiss,
			UpstreamRequests: row.UpstreamRequests,
			UpstreamBytes:    row.UpstreamBytes,
			SumLatencyMs:     row.SumLatencyMs,
			Errors:           row.Errors,
		})
		grouped[bucket] = aggregate
	}

	aggregates := make([]trendHourBucket, 0, len(grouped))
	for _, aggregate := range grouped {
		aggregates = append(aggregates, aggregate)
	}
	return buildTrendPoints(window, aggregates), nil
}
