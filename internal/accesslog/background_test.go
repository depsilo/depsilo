package accesslog

import (
	"context"
	"testing"
	"time"

	"depsilo/internal/db"
)

// Background traffic adds only to the upstream columns of the rollups and
// their background subset: no raw row, request, served byte or package row,
// so public statistics that count raw rows never see it.
func TestRecorderFoldsBackgroundTrafficIntoTheRollupsOnly(t *testing.T) {
	d := newTestDB(t)
	r := NewRecorder(d, Config{Enabled: true, BatchSize: 1000, BatchInterval: time.Hour})
	t.Cleanup(func() { _ = r.Close(context.Background()) })
	at := mustParse(t, "2026-06-26T10:00:00Z")
	client := mkEvent("pypi", "requests", false, at)
	client.CacheResult = "miss"
	client.UpstreamRequests, client.UpstreamBytes = 1, 60
	r.Record(client)
	r.Record(BackgroundEvent("pypi", "tuna", 0, 40, at))
	if err := r.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}

	var raw int64
	if err := d.Model(&db.AccessLog{}).Count(&raw).Error; err != nil || raw != 1 {
		t.Fatalf("raw rows = %d, err %v; want only the client row", raw, err)
	}
	var packages int64
	if err := d.Model(&db.AccessLogPackageDaily{}).Count(&packages).Error; err != nil || packages != 1 {
		t.Fatalf("package rows = %d, err %v", packages, err)
	}
	var hourly db.AccessLogHourly
	if err := d.Where("hit = ?", false).First(&hourly).Error; err != nil {
		t.Fatal(err)
	}
	if hourly.RequestCount != 1 || hourly.TotalBytes != 100 || hourly.UpstreamRequests != 1 || hourly.UpstreamBytes != 100 ||
		hourly.BackgroundUpstreamRequests != 0 || hourly.BackgroundUpstreamBytes != 40 {
		t.Fatalf("hourly rollup = %+v", hourly)
	}
	var five db.AccessLogFiveMinutely
	if err := d.Where("hit = ?", false).First(&five).Error; err != nil {
		t.Fatal(err)
	}
	if five.RequestCount != 1 || five.UpstreamBytes != 100 || five.BackgroundUpstreamBytes != 40 {
		t.Fatalf("five-minute rollup = %+v", five)
	}

	// The nightly compactor and the archive fold carry the subset along.
	if err := compactDate(context.Background(), d, "2026-06-26"); err != nil {
		t.Fatal(err)
	}
	var daily db.AccessLogDaily
	if err := d.Where("hit = ?", false).First(&daily).Error; err != nil {
		t.Fatal(err)
	}
	if daily.UpstreamBytes != 100 || daily.BackgroundUpstreamBytes != 40 {
		t.Fatalf("daily rollup = %+v", daily)
	}
}

func TestRawOnlyRecorderDropsBackgroundTraffic(t *testing.T) {
	d := newTestDB(t)
	r := NewRecorder(d, Config{Enabled: false, BatchSize: 1000, BatchInterval: time.Hour})
	t.Cleanup(func() { _ = r.Close(context.Background()) })
	r.Record(BackgroundEvent("pypi", "tuna", 1, 40, time.Now().UTC()))
	if err := r.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	var raw int64
	if err := d.Model(&db.AccessLog{}).Count(&raw).Error; err != nil || raw != 0 {
		t.Fatalf("raw rows = %d, err %v; want none", raw, err)
	}
}
