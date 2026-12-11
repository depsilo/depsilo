package public

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"depsilo/internal/api/contract"
	"depsilo/internal/db"
	"depsilo/internal/upstream"
)

func TestNowQueryFailuresDoNotBecomeIdleStatistics(t *testing.T) {
	for _, query := range []string{"strftime", "created_at, adapter_type", "requests_per_min"} {
		t.Run(query, func(t *testing.T) {
			database := newStatsTestDB(t)
			if err := database.AutoMigrate(&db.AccessLog{}); err != nil {
				t.Fatal(err)
			}
			injected := false
			if err := database.Callback().Row().Before("gorm:row").Register("test:query_failure", func(tx *gorm.DB) {
				selectSQL := strings.Join(tx.Statement.Selects, " ") + fmt.Sprint(tx.Statement.Clauses["SELECT"].Expression)
				if strings.Contains(selectSQL, query) {
					injected = true
					tx.AddError(errors.New("private database failure"))
				}
			}); err != nil {
				t.Fatal(err)
			}

			response := requestNow(NewNowHandler(database, nil, time.Now(), nil))
			if !injected {
				t.Fatal("test did not reach the target query")
			}
			if response.Code != http.StatusInternalServerError {
				t.Fatalf("failed query returned %d: %s", response.Code, response.Body.String())
			}
			var body map[string]any
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body["code"] != "DB_ERROR" || body["rate"] != nil || body["sparkline"] != nil {
				t.Fatalf("failure must be explicit, without fabricated samples: %#v", body)
			}
			if strings.Contains(response.Body.String(), "private database failure") {
				t.Fatal("response exposed database details")
			}
		})
	}
}

func TestNowSuccessfulEmptyQueryRemainsMeasuredZero(t *testing.T) {
	database := newStatsTestDB(t)
	if err := database.AutoMigrate(&db.AccessLog{}); err != nil {
		t.Fatal(err)
	}
	response := requestNow(NewNowHandler(database, nil, time.Now(), nil))
	if response.Code != http.StatusOK {
		t.Fatalf("empty database returned %d: %s", response.Code, response.Body.String())
	}
	var body contract.NowResponse
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.LastActivity != nil || body.Rate.HasData || body.Rate.RequestsPerMin != 0 || len(body.Sparkline) != 30 {
		t.Fatalf("unexpected empty statistics: %#v", body)
	}
}

// The Overview's live status counts what serves requests, as the service
// status does: an unreachable standby, such as an official source a mainland
// instance does not use, leaves it healthy, and an Upstream in use that fails
// degrades it.
func TestNowStatusIgnoresStandbyUpstreams(t *testing.T) {
	tests := []struct {
		name    string
		records []db.UpstreamRecord
		want    contract.NowStatus
	}{
		{name: "no upstreams", want: contract.NowStatusHealthy},
		{
			name: "unreachable standby",
			records: []db.UpstreamRecord{
				{ID: 1, AdapterType: "go", Name: "goproxy-cn", URL: "https://goproxy.example", Healthy: true},
				{ID: 2, AdapterType: "go", Name: "official", URL: "https://proxy.example", Healthy: false},
			},
			want: contract.NowStatusHealthy,
		},
		{
			name: "an upstream in use fails",
			records: []db.UpstreamRecord{
				{ID: 1, AdapterType: "go", Name: "goproxy-cn", URL: "https://goproxy.example", Healthy: true},
				{ID: 2, AdapterType: "npm", Name: "npmmirror", URL: "https://npm.example", Healthy: false},
			},
			want: contract.NowStatusDegraded,
		},
		{
			name: "no upstream is healthy",
			records: []db.UpstreamRecord{
				{ID: 1, AdapterType: "go", Name: "goproxy-cn", URL: "https://goproxy.example", Healthy: false},
				{ID: 2, AdapterType: "go", Name: "official", URL: "https://proxy.example", Healthy: false},
			},
			want: contract.NowStatusDown,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			database := newStatsTestDB(t)
			if err := database.AutoMigrate(&db.AccessLog{}); err != nil {
				t.Fatal(err)
			}
			byEcosystem := map[string][]db.UpstreamRecord{}
			for _, record := range tt.records {
				byEcosystem[record.AdapterType] = append(byEcosystem[record.AdapterType], record)
			}
			pools := map[string]*upstream.Pool{}
			for name, records := range byEcosystem {
				pool, err := upstream.NewPoolFromRecords(records)
				if err != nil {
					t.Fatal(err)
				}
				pools[name] = pool
			}
			response := requestNow(NewNowHandler(database, pools, time.Now(), nil))
			if response.Code != http.StatusOK {
				t.Fatalf("now returned %d: %s", response.Code, response.Body.String())
			}
			var body contract.NowResponse
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body.Status != tt.want {
				t.Fatalf("status=%q want %q (upstreams %+v)", body.Status, tt.want, body.Upstreams)
			}
		})
	}
}

func requestNow(handler *NowHandler) *httptest.ResponseRecorder {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.GET("/now", handler.Get)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/now", nil))
	return response
}
