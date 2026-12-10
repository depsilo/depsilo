package admin

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"depsilo/internal/db"
)

type dashboardSavedBody struct {
	Window struct {
		BytesServed                int64  `json:"bytes_served"`
		UpstreamBytes              int64  `json:"upstream_bytes"`
		BackgroundUpstreamRequests int64  `json:"background_upstream_requests"`
		BackgroundUpstreamBytes    int64  `json:"background_upstream_bytes"`
		SavedBytes                 *int64 `json:"saved_bytes"`
	} `json:"window"`
	CacheLRUThresholdPercent int `json:"cache_lru_threshold_percent"`
}

// Overview's saving is net: bytes served minus everything Depsilo read from
// upstreams for them, including background traffic that only the rollups
// hold. Without measured origin coverage there is no saving to report.
func TestDashboardSavedBytesAreServedMinusUpstreamIncludingBackground(t *testing.T) {
	database, router := newDashboardResponseTestServer(t, true, 0)
	now := time.Now().UTC()
	if err := database.Create(&db.AccessLog{
		AdapterType: "pypi", Method: "GET", CacheKey: "pypi/files/a.whl", Hit: false, StatusCode: 200,
		BytesSent: 1000, UpstreamRequests: 1, UpstreamBytes: 600, CacheResult: "miss", CreatedAt: now.Add(-time.Hour),
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Create(&db.AccessLogFiveMinutely{
		BucketStart: (now.Add(-30*time.Minute).Unix() / 300) * 300, AdapterType: "pypi", Upstream: "mirror",
		UpstreamRequests: 1, UpstreamBytes: 300, BackgroundUpstreamRequests: 1, BackgroundUpstreamBytes: 300,
	}).Error; err != nil {
		t.Fatal(err)
	}

	get := func() dashboardSavedBody {
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/dashboard?range=24h", nil))
		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
		}
		var body dashboardSavedBody
		if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body
	}
	if body := get(); body.Window.SavedBytes != nil || body.CacheLRUThresholdPercent != 90 {
		t.Fatalf("without origin coverage = %+v, want no saving and the LRU threshold", body)
	}

	if err := database.Create(&db.ControlPlaneState{Key: db.OriginTrafficCoverageKey, Value: now.Add(-72 * time.Hour).Format(time.RFC3339)}).Error; err != nil {
		t.Fatal(err)
	}
	body := get()
	if body.Window.BytesServed != 1000 || body.Window.UpstreamBytes != 900 ||
		body.Window.BackgroundUpstreamRequests != 1 || body.Window.BackgroundUpstreamBytes != 300 ||
		body.Window.SavedBytes == nil || *body.Window.SavedBytes != 100 {
		t.Fatalf("window = %+v, want 1000 served, 900 upstream (300 background), 100 saved", body.Window)
	}
}
