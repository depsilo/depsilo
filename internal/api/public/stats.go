package public

import (
	"fmt"
	"math"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/api/contract"
	"depsilo/internal/api/credentialurl"
	"depsilo/internal/cache"
	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/upstream"
	"depsilo/internal/version"
)

type StatsHandler struct {
	db           *gorm.DB
	storage      cache.Storage
	pools        map[string]*upstream.Pool
	ecosystems   []string
	startTime    time.Time
	extraIndexes []config.ExtraIndexConfig
	useRollup    bool
	isolated     bool
	served       []string
}

func NewStatsHandler(database *gorm.DB, storage cache.Storage, pools map[string]*upstream.Pool, ecosystems []string, extraIndexes []config.ExtraIndexConfig, useRollup bool) *StatsHandler {
	return &StatsHandler{
		db:           database,
		storage:      storage,
		pools:        pools,
		ecosystems:   ecosystems,
		startTime:    time.Now(),
		extraIndexes: extraIndexes,
		useRollup:    useRollup,
	}
}

// StartTime exposes the process start instant captured at handler
// construction. Used by NewNowHandler so /api/v1/now's uptime agrees
// with /api/v1/stats.
func (h *StatsHandler) StartTime() time.Time { return h.startTime }

// SetIsolated records that the instance runs in isolated mode. Its health
// workers never start and no request reaches an Upstream, so the snapshot
// reports every Upstream as not checked and derives the service status
// without them. Its extra-index routes all answer 503, so the snapshot
// reports no extra index.
func (h *StatsHandler) SetIsolated(isolated bool) { h.isolated = isolated }

// SetServedEcosystems records the ecosystems whose package routes answer
// from this instance, so Quick Start can tell a client guide for an
// ecosystem this instance does not serve from one it does.
func (h *StatsHandler) SetServedEcosystems(names []string) {
	h.served = append([]string(nil), names...)
}

// kpiSeries returns 12 five-minute buckets covering the last hour,
// aggregated from the access_logs table.
func (h *StatsHandler) kpiSeries(since time.Time) []contract.StatsSeriesPoint {
	const buckets = 12
	const intervalMin = 5

	type bucketRow struct {
		Bucket      int64
		Requests    int64
		Hits        int64
		BytesSaved  int64
		MissLatency float64
		MissCount   int64
	}

	var rows []bucketRow
	h.db.Model(&db.AccessLog{}).
		Select(`(CAST(strftime('%s', created_at) AS INTEGER) / ?) * ? AS bucket,
			COUNT(*) AS requests,
			SUM(CASE WHEN hit = 1 THEN 1 ELSE 0 END) AS hits,
			COALESCE(SUM(CASE WHEN hit = 1 THEN bytes_sent ELSE 0 END), 0) AS bytes_saved,
			COALESCE(SUM(CASE WHEN hit = 0 THEN latency_ms ELSE 0 END), 0) AS miss_latency,
			SUM(CASE WHEN hit = 0 THEN 1 ELSE 0 END) AS miss_count`,
			intervalMin*60, intervalMin*60).
		Where("datetime(created_at) >= datetime(?)", since.UTC()).
		Group("bucket").
		Order("bucket ASC").
		Scan(&rows)

	// Build a lookup map
	lookup := make(map[int64]*bucketRow, len(rows))
	for i := range rows {
		lookup[rows[i].Bucket] = &rows[i]
	}

	// Compute the aligned start bucket
	startBucket := (since.Unix() / int64(intervalMin*60)) * int64(intervalMin*60)

	points := make([]contract.StatsSeriesPoint, 0, buckets)
	for i := 0; i < buckets; i++ {
		ts := startBucket + int64(i*intervalMin*60)
		p := contract.StatsSeriesPoint{TimeUnix: ts}
		if r, ok := lookup[ts]; ok {
			var hitRate float64
			if r.Requests > 0 {
				hitRate = math.Round(float64(r.Hits)/float64(r.Requests)*1000) / 1000
			}
			var avgLat float64
			if r.MissCount > 0 {
				avgLat = math.Round(float64(r.MissLatency)/float64(r.MissCount)*10) / 10
			}
			p.Requests = r.Requests
			p.Hits = r.Hits
			p.HitRate = hitRate
			p.BytesSaved = r.BytesSaved
			p.AvgLatencyMs = avgLat
		}
		points = append(points, p)
	}
	return points
}

const latencyBuckets = 90
const latencyIntervalMin = 16

// Keep aligned with the shared public status rule in web/src/lib/upstreamStatus.ts:
// an available upstream becomes degraded at one second. The old 150 ms bar was
// tuned for a same-region mirror and marked the whole service degraded on any
// setup whose upstreams are overseas, which is most of them: healthy sources
// answering in 300-900 ms are normal there, not a service condition.
const publicUpstreamDegradedLatency = time.Second

// allUpstreamLatencySeries runs a single query for ALL upstreams and returns
// a map of Upstream ID → 90-point series. Keying by ID keeps same-named
// Upstreams in different ecosystems apart and survives a rename.
func (h *StatsHandler) allUpstreamLatencySeries(since time.Time) (contract.StatsLatencySeries, error) {
	type bucketRow struct {
		UpstreamID uint
		Bucket     int64
		AvgLat     float64
		AvgHP      float64
		Requests   int64
	}

	var rows []bucketRow
	query := h.db.Table("upstream_latency_logs").
		Select(fmt.Sprintf(`upstream_id,
			(CAST(strftime('%%s', created_at) AS INTEGER) / %d) * %d AS bucket,
			AVG(latency_ms) AS avg_lat,
			AVG(CASE WHEN healthy = 1 THEN 1.0 ELSE 0.0 END) AS avg_hp,
			COUNT(*) AS requests`,
			latencyIntervalMin*60, latencyIntervalMin*60)).
		Where("upstream_id <> 0 AND datetime(created_at) >= datetime(?)", since.UTC()).
		Group("upstream_id, bucket").
		Scan(&rows)
	if query.Error != nil {
		return nil, query.Error
	}

	type bucketKey struct {
		upstreamID uint
		bucket     int64
	}
	lookup := make(map[bucketKey]bucketRow, len(rows))
	upstreamIDs := make(map[uint]struct{})
	for _, row := range rows {
		lookup[bucketKey{upstreamID: row.UpstreamID, bucket: row.Bucket}] = row
		upstreamIDs[row.UpstreamID] = struct{}{}
	}

	startBucket := (since.Unix() / int64(latencyIntervalMin*60)) * int64(latencyIntervalMin*60)

	result := make(contract.StatsLatencySeries, len(upstreamIDs))
	for upstreamID := range upstreamIDs {
		points := make([]contract.StatsLatencyPoint, 0, latencyBuckets)
		for i := 0; i < latencyBuckets; i++ {
			ts := startBucket + int64(i*latencyIntervalMin*60)
			p := contract.StatsLatencyPoint{Time: time.Unix(ts, 0).UTC().Format(time.RFC3339), Healthy: true}
			if row, ok := lookup[bucketKey{upstreamID: upstreamID, bucket: ts}]; ok && row.Requests > 0 {
				p.LatencyMs = int64(math.Round(row.AvgLat))
				p.Healthy = row.AvgHP > 0.5
				p.Requests = row.Requests
			}
			points = append(points, p)
		}
		result[strconv.FormatUint(uint64(upstreamID), 10)] = points
	}
	return result, nil
}

// GetLatencySeries returns all upstream latency series in one response (public, no auth).
func (h *StatsHandler) GetLatencySeries(c *gin.Context) {
	all, err := h.allUpstreamLatencySeries(time.Now().Add(-24 * time.Hour))
	if err != nil {
		zap.L().Error("load upstream latency series", zap.Error(err))
		c.JSON(http.StatusInternalServerError, gin.H{"code": "DB_ERROR", "message": "failed to load latency series"})
		return
	}
	c.JSON(http.StatusOK, all)
}

func (h *StatsHandler) GetStats(c *gin.Context) {
	c.JSON(http.StatusOK, h.snapshot(time.Now()))
}

// snapshot is the single in-process source for the public stats contract.
// HTTP and MCP callers serialize this value directly; neither needs to fetch
// the public route over the network.
func (h *StatsHandler) snapshot(now time.Time) contract.StatsResponse {
	// "Today" is the current UTC day (docs/adr/0002-access-log-rollup.md):
	// rollup rows are keyed by the request's UTC date, so the day boundary
	// must not follow the host's time zone. Local midnight converted to UTC
	// names the previous UTC date east of Greenwich and hid every request
	// made after the UTC day began.
	nowUTC := now.UTC()
	todayStartUTC := time.Date(nowUTC.Year(), nowUTC.Month(), nowUTC.Day(), 0, 0, 0, 0, time.UTC)
	since := now.Add(-1 * time.Hour)

	// KPI series (12 x 5-min buckets)
	seriesPoints := h.kpiSeries(since)

	// Today's stats. Rollup path reads from access_log_hourly (one query
	// covers all four KPIs); raw path keeps the original four-COUNT/SUM
	// shape so the fallback diff stays small.
	var totalRequests, hitCount, missCount int64
	var bytesSent, bytesSaved int64

	if h.useRollup {
		todayDate := todayStartUTC.Format("2006-01-02")
		var t struct {
			Total      int64
			Hits       int64
			Bytes      int64
			BytesSaved int64
		}
		h.db.Table("access_log_hourly").
			Select(`COALESCE(SUM(request_count),0) AS total,
				COALESCE(SUM(CASE WHEN hit=1 THEN request_count ELSE 0 END),0) AS hits,
				COALESCE(SUM(total_bytes),0) AS bytes,
				COALESCE(SUM(CASE WHEN hit=1 THEN total_bytes ELSE 0 END),0) AS bytes_saved`).
			Where("date = ?", todayDate).
			Scan(&t)
		totalRequests = t.Total
		hitCount = t.Hits
		bytesSent = t.Bytes
		bytesSaved = t.BytesSaved
	} else {
		h.db.Model(&db.AccessLog{}).Where("datetime(created_at) >= datetime(?)", todayStartUTC).Count(&totalRequests)
		h.db.Model(&db.AccessLog{}).Where("datetime(created_at) >= datetime(?) AND hit = ?", todayStartUTC, true).Count(&hitCount)
		h.db.Model(&db.AccessLog{}).Where("datetime(created_at) >= datetime(?)", todayStartUTC).
			Select("COALESCE(SUM(bytes_sent), 0)").Scan(&bytesSent)
		h.db.Model(&db.AccessLog{}).Where("datetime(created_at) >= datetime(?) AND hit = ?", todayStartUTC, true).
			Select("COALESCE(SUM(bytes_sent), 0)").Scan(&bytesSaved)
	}
	missCount = totalRequests - hitCount

	var hitRate float64
	if totalRequests > 0 {
		hitRate = float64(hitCount) / float64(totalRequests)
	}

	// 7-day rolling window (6 finished days + today). The daily rollup
	// only holds FINISHED days (the compactor runs at UTC 00:05), so
	// the week block sums access_log_daily for [today-6, yesterday] and
	// adds today's totals computed above. The public pages use this
	// instead of the today block — a day-scoped hit rate resets at
	// midnight and swings wildly at low sample counts.
	var weekTotal, weekHits, weekBytesSaved int64
	if h.useRollup {
		todayDate := todayStartUTC.Format("2006-01-02")
		weekStartDate := todayStartUTC.AddDate(0, 0, -6).Format("2006-01-02")
		var w struct {
			Total      int64
			Hits       int64
			BytesSaved int64
		}
		h.db.Table("access_log_daily").
			Select(`COALESCE(SUM(request_count),0) AS total,
				COALESCE(SUM(CASE WHEN hit=1 THEN request_count ELSE 0 END),0) AS hits,
				COALESCE(SUM(CASE WHEN hit=1 THEN total_bytes ELSE 0 END),0) AS bytes_saved`).
			Where("date >= ? AND date < ?", weekStartDate, todayDate).
			Scan(&w)
		weekTotal = w.Total + totalRequests
		weekHits = w.Hits + hitCount
		weekBytesSaved = w.BytesSaved + bytesSaved
	} else {
		weekStartUTC := todayStartUTC.AddDate(0, 0, -6)
		h.db.Model(&db.AccessLog{}).Where("datetime(created_at) >= datetime(?)", weekStartUTC).Count(&weekTotal)
		h.db.Model(&db.AccessLog{}).Where("datetime(created_at) >= datetime(?) AND hit = ?", weekStartUTC, true).Count(&weekHits)
		h.db.Model(&db.AccessLog{}).Where("datetime(created_at) >= datetime(?) AND hit = ?", weekStartUTC, true).
			Select("COALESCE(SUM(bytes_sent), 0)").Scan(&weekBytesSaved)
	}
	var weekHitRate float64
	if weekTotal > 0 {
		weekHitRate = float64(weekHits) / float64(weekTotal)
	}

	// Cache stats
	var totalFiles int64
	var totalSizeBytes int64
	var pypiFiles, aptFiles int64

	h.db.Model(&db.CacheEntry{}).Count(&totalFiles)
	h.db.Model(&db.CacheEntry{}).Select("COALESCE(SUM(size), 0)").Scan(&totalSizeBytes)
	h.db.Model(&db.CacheEntry{}).Where("adapter_type = ?", "pypi").Count(&pypiFiles)
	h.db.Model(&db.CacheEntry{}).Where("adapter_type = ?", "apt").Count(&aptFiles)

	// Upstream status. An isolated instance contacts no Upstream: what its
	// runtime holds is the routing default or a check from before it was
	// isolated, so none counts as an observation or toward the status.
	upstreams := make([]contract.StatsUpstream, 0)
	// Only what serves requests counts: an ecosystem without a healthy
	// member, or a member in use that is slow. An unreachable standby, such
	// as an official source a mainland instance does not use, does not.
	servedEcosystems, ecosystemsWithHealthy := 0, 0
	hasDegradedServiceCondition := false
	for _, name := range h.ecosystems {
		pool := h.pools[name]
		if pool == nil {
			continue
		}
		inUse := pool.InUse(now)
		members := pool.Snapshot()
		if len(members) > 0 {
			servedEcosystems++
		}
		anyHealthy := false
		for _, u := range members {
			health := u.HealthSnapshot()
			if health.Healthy {
				anyHealthy = true
			}
			if inUse[u.ID] && health.Healthy && health.AvgLatency >= publicUpstreamDegradedLatency {
				hasDegradedServiceCondition = true
			}
			upstreams = append(upstreams, contract.StatsUpstream{
				ID:              u.ID,
				Name:            u.Name,
				Adapter:         name,
				URL:             credentialurl.PublicOrigin(u.URL),
				Healthy:         health.Healthy,
				AvgLatencyMs:    upstream.LatencyMilliseconds(health.AvgLatency),
				SuccessRate:     health.SuccessRate,
				HasObservations: health.HasObservations && !h.isolated,
				InUse:           inUse[u.ID] && !h.isolated,
			})
		}
		if anyHealthy {
			ecosystemsWithHealthy++
		} else if len(members) > 0 {
			hasDegradedServiceCondition = true
		}
	}
	serviceStatus := contract.StatsServiceStatusHealthy
	if !h.isolated && servedEcosystems > 0 && hasDegradedServiceCondition {
		serviceStatus = contract.StatsServiceStatusDegraded
		if ecosystemsWithHealthy == 0 {
			serviceStatus = contract.StatsServiceStatusFailed
		}
	}

	// Extra indexes. An isolated instance answers every extra-index route
	// with 503 OFFLINE_NO_UPSTREAM, so it reports none, and neither
	// Quick Start nor an MCP client offers an install command that would fail.
	extraIdxs := make([]contract.StatsExtraIndex, 0, len(h.extraIndexes))
	if !h.isolated {
		for _, idx := range h.extraIndexes {
			extraIdxs = append(extraIdxs, contract.StatsExtraIndex{Name: idx.Name, Kind: idx.Kind, Path: idx.Path})
		}
	}

	return contract.StatsResponse{
		Service: contract.StatsService{
			Version:       version.Version,
			UptimeSeconds: int64(now.Sub(h.startTime).Seconds()),
			Status:        serviceStatus,
			Offline:       h.isolated,
		},
		Ecosystems: append(make([]string, 0, len(h.served)), h.served...),
		Today: contract.StatsToday{
			TotalRequests: totalRequests,
			HitCount:      hitCount,
			MissCount:     missCount,
			HitRate:       hitRate,
			BytesServed:   bytesSent,
			BytesSaved:    bytesSaved,
		},
		Week: contract.StatsWeek{
			TotalRequests: weekTotal,
			HitCount:      weekHits,
			HitRate:       weekHitRate,
			BytesSaved:    weekBytesSaved,
		},
		Cache: contract.StatsCache{
			TotalFiles:     totalFiles,
			TotalSizeBytes: totalSizeBytes,
			PypiFiles:      pypiFiles,
			AptFiles:       aptFiles,
		},
		Series: contract.StatsSeries{
			IntervalMinutes: 5,
			Points:          seriesPoints,
		},
		Upstreams:    upstreams,
		ExtraIndexes: extraIdxs,
	}
}
