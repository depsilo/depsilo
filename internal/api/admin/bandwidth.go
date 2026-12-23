package admin

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"depsilo/internal/api/contract"
	"depsilo/internal/db"
)

type BandwidthHandler struct {
	db        *gorm.DB
	useRollup bool
}

func NewBandwidthHandler(database *gorm.DB, useRollup bool) *BandwidthHandler {
	return &BandwidthHandler{db: database, useRollup: useRollup}
}

func (h *BandwidthHandler) GetReport(c *gin.Context) {
	rangeParam := c.DefaultQuery("range", "7d")
	startParam := c.Query("start")
	endParam := c.Query("end")

	var start, end time.Time
	now := time.Now()

	switch rangeParam {
	case "custom":
		var err error
		start, err = time.Parse("2006-01-02", startParam)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"code": "INVALID_DATE", "message": "invalid start date"})
			return
		}
		end, err = time.Parse("2006-01-02", endParam)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"code": "INVALID_DATE", "message": "invalid end date"})
			return
		}
		end = end.Add(24*time.Hour - time.Nanosecond) // end of day
	case "30d":
		start = now.AddDate(0, 0, -30).Truncate(24 * time.Hour)
		end = now
	case "90d":
		start = now.AddDate(0, 0, -90).Truncate(24 * time.Hour)
		end = now
	default: // 7d
		start = now.AddDate(0, 0, -7).Truncate(24 * time.Hour)
		end = now
	}

	// Normalise to UTC. The rollup tables key on UTC date strings, and the
	// raw fallback compares via datetime() so the boundary case is the same.
	start = start.UTC()
	end = end.UTC()
	startDateStr := start.Format("2006-01-02")
	endDateStr := end.Format("2006-01-02")

	// A failed query must not read as a period without traffic: the first error
	// ends the reading, and the report is not sent.
	var readErr error
	read := func(query *gorm.DB, rows any) {
		if readErr == nil {
			readErr = query.Scan(rows).Error
		}
	}

	// Summary: total/hit/miss bytes and counts
	type summaryRow struct {
		Hit        bool
		TotalBytes int64
		Count      int64
		AvgLatency float64
	}
	var summaryRows []summaryRow
	if h.useRollup {
		// access_log_daily — avg latency derived from sum/count.
		read(h.db.Table("access_log_daily").
			Select("hit, COALESCE(SUM(total_bytes), 0) AS total_bytes, COALESCE(SUM(request_count), 0) AS count, COALESCE(SUM(sum_latency_ms) * 1.0 / NULLIF(SUM(request_count), 0), 0) AS avg_latency").
			Where("date >= ? AND date <= ?", startDateStr, endDateStr).
			Group("hit"), &summaryRows)
	} else {
		read(h.db.Model(&db.AccessLog{}).
			Select("hit, COALESCE(SUM(bytes_sent), 0) as total_bytes, COUNT(*) as count, COALESCE(AVG(latency_ms), 0) as avg_latency").
			Where("datetime(created_at) >= datetime(?) AND datetime(created_at) <= datetime(?)", start, end).
			Group("hit"), &summaryRows)
	}

	var totalBytes, hitBytes, missBytes, totalRequests, hitRequests, missRequests int64
	var avgHitLatency, avgMissLatency float64
	for _, r := range summaryRows {
		totalBytes += r.TotalBytes
		totalRequests += r.Count
		if r.Hit {
			hitBytes = r.TotalBytes
			hitRequests = r.Count
			avgHitLatency = r.AvgLatency
		} else {
			missBytes = r.TotalBytes
			missRequests = r.Count
			avgMissLatency = r.AvgLatency
		}
	}

	// The saving is net: bytes served minus what Depsilo read from upstreams
	// for them, background traffic included.
	upstreamBytes, backgroundBytes := h.upstreamBytes(read, start, end, startDateStr, endDateStr)
	savedBytes := totalBytes - upstreamBytes
	if savedBytes < 0 {
		savedBytes = 0
	}
	var savingsRate float64
	if totalBytes > 0 {
		savingsRate = float64(savedBytes) / float64(totalBytes)
	}

	// Time saved: hit_count * (avg_miss_latency - avg_hit_latency) per ecosystem
	type ecoLatency struct {
		AdapterType  string
		Hit          bool
		AvgLatencyMs float64
		Count        int64
	}
	var ecoLatencies []ecoLatency
	if h.useRollup {
		read(h.db.Table("access_log_daily").
			Select("adapter_type, hit, COALESCE(SUM(sum_latency_ms) * 1.0 / NULLIF(SUM(request_count), 0), 0) AS avg_latency_ms, COALESCE(SUM(request_count), 0) AS count").
			Where("date >= ? AND date <= ?", startDateStr, endDateStr).
			Group("adapter_type, hit"), &ecoLatencies)
	} else {
		read(h.db.Model(&db.AccessLog{}).
			Select("adapter_type, hit, AVG(latency_ms) as avg_latency_ms, COUNT(*) as count").
			Where("datetime(created_at) >= datetime(?) AND datetime(created_at) <= datetime(?)", start, end).
			Group("adapter_type, hit"), &ecoLatencies)
	}

	// Build per-ecosystem latency maps
	type ecoStats struct {
		hitCount       int64
		avgHitLatency  float64
		avgMissLatency float64
	}
	ecoMap := make(map[string]*ecoStats)
	for _, el := range ecoLatencies {
		if ecoMap[el.AdapterType] == nil {
			ecoMap[el.AdapterType] = &ecoStats{}
		}
		if el.Hit {
			ecoMap[el.AdapterType].hitCount = el.Count
			ecoMap[el.AdapterType].avgHitLatency = el.AvgLatencyMs
		} else {
			ecoMap[el.AdapterType].avgMissLatency = el.AvgLatencyMs
		}
	}

	var timeSavedMs int64
	for _, es := range ecoMap {
		missLat := es.avgMissLatency
		if missLat == 0 && avgMissLatency > 0 {
			missLat = avgMissLatency // fallback to global avg
		}
		diff := missLat - es.avgHitLatency
		if diff > 0 {
			timeSavedMs += int64(diff * float64(es.hitCount))
		}
	}

	// Daily breakdown
	type dailyRow struct {
		Date  string
		Hit   bool
		Bytes int64
		Count int64
	}
	var dailyRows []dailyRow
	if h.useRollup {
		read(h.db.Table("access_log_daily").
			Select("date, hit, COALESCE(SUM(total_bytes), 0) AS bytes, COALESCE(SUM(request_count), 0) AS count").
			Where("date >= ? AND date <= ?", startDateStr, endDateStr).
			Group("date, hit").Order("date"), &dailyRows)
	} else {
		read(h.db.Model(&db.AccessLog{}).
			Select("DATE(created_at) as date, hit, COALESCE(SUM(bytes_sent), 0) as bytes, COUNT(*) as count").
			Where("datetime(created_at) >= datetime(?) AND datetime(created_at) <= datetime(?)", start, end).
			Group("date, hit").Order("date"), &dailyRows)
	}

	dailyMap := make(map[string]*contract.BandwidthDaily)
	var dailyOrder []string
	for _, r := range dailyRows {
		if dailyMap[r.Date] == nil {
			dailyMap[r.Date] = &contract.BandwidthDaily{Date: r.Date}
			dailyOrder = append(dailyOrder, r.Date)
		}
		dp := dailyMap[r.Date]
		if r.Hit {
			dp.HitBytes = r.Bytes
			dp.HitCount = r.Count
		} else {
			dp.MissBytes = r.Bytes
			dp.MissCount = r.Count
		}
	}
	daily := make([]contract.BandwidthDaily, 0, len(dailyOrder))
	for _, d := range dailyOrder {
		daily = append(daily, *dailyMap[d])
	}

	// By ecosystem
	type ecoRow struct {
		AdapterType string
		Hit         bool
		Bytes       int64
		Count       int64
		AvgLatency  float64
	}
	var ecoRows []ecoRow
	if h.useRollup {
		read(h.db.Table("access_log_daily").
			Select("adapter_type, hit, COALESCE(SUM(total_bytes), 0) AS bytes, COALESCE(SUM(request_count), 0) AS count, COALESCE(SUM(sum_latency_ms) * 1.0 / NULLIF(SUM(request_count), 0), 0) AS avg_latency").
			Where("date >= ? AND date <= ?", startDateStr, endDateStr).
			Group("adapter_type, hit"), &ecoRows)
	} else {
		read(h.db.Model(&db.AccessLog{}).
			Select("adapter_type, hit, COALESCE(SUM(bytes_sent), 0) as bytes, COUNT(*) as count, COALESCE(AVG(latency_ms), 0) as avg_latency").
			Where("datetime(created_at) >= datetime(?) AND datetime(created_at) <= datetime(?)", start, end).
			Group("adapter_type, hit"), &ecoRows)
	}

	ecoPointMap := make(map[string]*contract.BandwidthEcosystem)
	for _, r := range ecoRows {
		if ecoPointMap[r.AdapterType] == nil {
			ecoPointMap[r.AdapterType] = &contract.BandwidthEcosystem{Ecosystem: r.AdapterType}
		}
		ep := ecoPointMap[r.AdapterType]
		if r.Hit {
			ep.HitBytes = r.Bytes
			ep.HitCount = r.Count
			ep.AvgHitLatencyMs = r.AvgLatency
		} else {
			ep.MissBytes = r.Bytes
			ep.MissCount = r.Count
			ep.AvgMissLatencyMs = r.AvgLatency
		}
	}
	byEcosystem := make([]contract.BandwidthEcosystem, 0, len(ecoPointMap))
	for _, ep := range ecoPointMap {
		byEcosystem = append(byEcosystem, *ep)
	}

	// Top packages by total bytes
	var topPackages []contract.BandwidthPackage
	if h.useRollup {
		read(h.db.Table("access_log_package_daily").
			Select("package_name, adapter_type AS ecosystem, COALESCE(SUM(total_bytes), 0) AS total_bytes, COALESCE(SUM(CASE WHEN hit = 1 THEN total_bytes ELSE 0 END), 0) AS hit_bytes, COALESCE(SUM(request_count), 0) AS request_count").
			Where("date >= ? AND date <= ? AND package_name != ''", startDateStr, endDateStr).
			Group("package_name, adapter_type").
			Order("total_bytes DESC").Limit(10), &topPackages)
	} else {
		read(h.db.Model(&db.AccessLog{}).
			Select("package_name, adapter_type as ecosystem, SUM(bytes_sent) as total_bytes, SUM(CASE WHEN hit = 1 THEN bytes_sent ELSE 0 END) as hit_bytes, COUNT(*) as request_count").
			Where("datetime(created_at) >= datetime(?) AND datetime(created_at) <= datetime(?) AND package_name != ''", start, end).
			Group("package_name, adapter_type").
			Order("total_bytes DESC").Limit(10), &topPackages)
	}

	// By upstream (miss only)
	var byUpstream []contract.BandwidthUpstream
	if h.useRollup {
		read(h.db.Table("access_log_daily").
			Select("upstream, COALESCE(SUM(total_bytes), 0) AS miss_bytes, COALESCE(SUM(request_count), 0) AS request_count, COALESCE(SUM(sum_latency_ms) * 1.0 / NULLIF(SUM(request_count), 0), 0) AS avg_latency_ms").
			Where("date >= ? AND date <= ? AND hit = ? AND upstream != ''", startDateStr, endDateStr, false).
			Group("upstream").Order("miss_bytes DESC"), &byUpstream)
	} else {
		read(h.db.Model(&db.AccessLog{}).
			Select("upstream, COALESCE(SUM(bytes_sent), 0) as miss_bytes, COUNT(*) as request_count, COALESCE(AVG(latency_ms), 0) as avg_latency_ms").
			Where("datetime(created_at) >= datetime(?) AND datetime(created_at) <= datetime(?) AND hit = ? AND upstream != ''", start, end, false).
			Group("upstream").Order("miss_bytes DESC"), &byUpstream)
	}

	if readErr != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"code": "INTERNAL", "message": readErr.Error()})
		return
	}
	c.JSON(http.StatusOK, contract.BandwidthReportResponse{
		Range: contract.BandwidthRange{Start: start.Format("2006-01-02"), End: end.Format("2006-01-02")},
		Summary: contract.BandwidthSummary{
			TotalBytes:              totalBytes,
			HitBytes:                hitBytes,
			MissBytes:               missBytes,
			UpstreamBytes:           upstreamBytes,
			BackgroundUpstreamBytes: backgroundBytes,
			SavedBytes:              savedBytes,
			SavingsRate:             savingsRate,
			TotalRequests:           totalRequests,
			HitRequests:             hitRequests,
			MissRequests:            missRequests,
			TimeSavedMs:             timeSavedMs,
			AvgHitLatency:           avgHitLatency,
			AvgMissLatency:          avgMissLatency,
		},
		Daily:       daily,
		ByEcosystem: byEcosystem,
		TopPackages: topPackages,
		ByUpstream:  byUpstream,
	})
}

// upstreamBytes returns what Depsilo read from upstreams in the report range
// and the background part of it. The daily rollup holds both; without
// rollups, raw rows give the client-attributed part and the five-minute
// grain whatever background traffic it holds. read runs each query and keeps
// its error.
func (h *BandwidthHandler) upstreamBytes(read func(query *gorm.DB, rows any), start, end time.Time, startDate, endDate string) (int64, int64) {
	var sums struct {
		Upstream   int64
		Background int64
	}
	if h.useRollup {
		read(h.db.Table("access_log_daily").
			Select("COALESCE(SUM(upstream_bytes), 0) AS upstream, COALESCE(SUM(background_upstream_bytes), 0) AS background").
			Where("date >= ? AND date <= ?", startDate, endDate), &sums)
		return sums.Upstream, sums.Background
	}
	read(h.db.Model(&db.AccessLog{}).
		Select("COALESCE(SUM(upstream_bytes), 0) AS upstream").
		Where("datetime(created_at) >= datetime(?) AND datetime(created_at) <= datetime(?)", start, end), &sums)
	var background int64
	read(h.db.Table("access_log_five_minutely").
		Select("COALESCE(SUM(background_upstream_bytes), 0)").
		Where("bucket_start >= ? AND bucket_start <= ?", start.Unix(), end.Unix()), &background)
	return sums.Upstream + background, background
}
