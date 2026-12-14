package admin

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"depsilo/internal/db"
)

type dashboardSavedBody struct {
	Window struct {
		BytesServed                int64  `json:"bytes_served"`
		HitRequests                int64  `json:"hit_requests"`
		UpstreamBytes              int64  `json:"upstream_bytes"`
		BackgroundUpstreamRequests int64  `json:"background_upstream_requests"`
		BackgroundUpstreamBytes    int64  `json:"background_upstream_bytes"`
		SavedBytes                 *int64 `json:"saved_bytes"`
	} `json:"window"`
	CacheLRUThresholdPercent int `json:"cache_lru_threshold_percent"`
}

func getDashboardSaved(t *testing.T, router http.Handler, query string) dashboardSavedBody {
	t.Helper()
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/dashboard"+query, nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var body dashboardSavedBody
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	return body
}

// bytesOrNull prints a nullable byte count the way the response carries it.
func bytesOrNull(value *int64) string {
	if value == nil {
		return "null"
	}
	return strconv.FormatInt(*value, 10)
}

// Overview's saving is net: bytes served minus everything Depsilo read from
// upstreams for them, including background traffic that only the rollups
// hold. Without a recorded metering start there is no saving to report.
func TestDashboardSavedBytesAreServedMinusUpstreamIncludingBackground(t *testing.T) {
	database, router := newDashboardResponseTestServer(t, true, 0)
	now := time.Now().UTC()
	rows := []db.AccessLog{
		{AdapterType: "pypi", Method: "GET", CacheKey: "pypi/files/a.whl", Hit: false, StatusCode: 200,
			BytesSent: 1000, UpstreamRequests: 1, UpstreamBytes: 600, CacheResult: "miss", CreatedAt: now.Add(-time.Hour)},
		{AdapterType: "pypi", Method: "GET", CacheKey: "pypi/files/a.whl", Hit: true, StatusCode: 200,
			BytesSent: 1000, CacheResult: "hit", CreatedAt: now.Add(-20 * time.Minute)},
	}
	if err := database.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Create(&db.AccessLogFiveMinutely{
		BucketStart: (now.Add(-30*time.Minute).Unix() / 300) * 300, AdapterType: "pypi", Upstream: "mirror",
		UpstreamRequests: 1, UpstreamBytes: 300, BackgroundUpstreamRequests: 1, BackgroundUpstreamBytes: 300,
	}).Error; err != nil {
		t.Fatal(err)
	}

	if body := getDashboardSaved(t, router, "?range=24h"); body.Window.SavedBytes != nil || body.CacheLRUThresholdPercent != 90 {
		t.Fatalf("without a metering start: saved bytes = %s, LRU threshold = %d, want null and 90",
			bytesOrNull(body.Window.SavedBytes), body.CacheLRUThresholdPercent)
	}

	if err := database.Create(&db.ControlPlaneState{Key: db.OriginTrafficCoverageKey, Value: now.Add(-72 * time.Hour).Format(time.RFC3339)}).Error; err != nil {
		t.Fatal(err)
	}
	body := getDashboardSaved(t, router, "?range=24h")
	if body.Window.BytesServed != 2000 || body.Window.UpstreamBytes != 900 ||
		body.Window.BackgroundUpstreamRequests != 1 || body.Window.BackgroundUpstreamBytes != 300 ||
		bytesOrNull(body.Window.SavedBytes) != "1100" {
		t.Fatalf("window = %+v, saved bytes = %s, want 2000 served, 900 upstream (300 background), 1100 saved",
			body.Window, bytesOrNull(body.Window.SavedBytes))
	}
}

// Only a cache hit avoids an upstream read, so a period without one saved
// nothing: a measured 0, not withheld and not the difference rewritten
// metadata leaves when the bytes served exceed the bytes read. This one is
// a fresh instance's first day, which began before its database.
func TestDashboardPeriodWithoutAHitSavedNothing(t *testing.T) {
	database, router := newDashboardResponseTestServer(t, false, 0)
	now := time.Now().UTC()
	if err := database.Create(&db.ControlPlaneState{Key: db.OriginTrafficCoverageKey, Value: now.Add(-time.Hour).Format(time.RFC3339)}).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Create(&db.AccessLog{
		AdapterType: "pypi", Method: "GET", CacheKey: "pypi/simple/six/", Hit: false, StatusCode: 200,
		BytesSent: 12_900, UpstreamRequests: 1, UpstreamBytes: 11_600, CacheResult: "miss", CreatedAt: now.Add(-10 * time.Minute),
	}).Error; err != nil {
		t.Fatal(err)
	}

	body := getDashboardSaved(t, router, "?range=24h")
	if body.Window.HitRequests != 0 || body.Window.BytesServed != 12_900 || bytesOrNull(body.Window.SavedBytes) != "0" {
		t.Fatalf("hits = %d, served = %d, saved bytes = %s, want 0 saved from one request without a hit",
			body.Window.HitRequests, body.Window.BytesServed, bytesOrNull(body.Window.SavedBytes))
	}
}
