package cache

import (
	"context"
	"testing"
	"time"

	"depsilo/internal/db"
)

func seedShareEntry(t *testing.T, fixture retentionFixture, adapterType, key string, size int, lastAccessed time.Time) db.CacheEntry {
	t.Helper()
	entry := seedRetentionEntry(t, fixture, key, size, time.Now().UTC().Add(time.Hour), lastAccessed)
	if err := fixture.database.Model(&db.CacheEntry{}).Where("id = ?", entry.ID).Update("adapter_type", adapterType).Error; err != nil {
		t.Fatal(err)
	}
	entry.AdapterType = adapterType
	return entry
}

// Hugging Face may use 60 of 1000 bytes here. Total usage stays far below
// the global threshold, yet Hugging Face over its share gives up its own
// least recently used entries, and no other ecosystem loses anything.
func TestAnEcosystemOverItsShareEvictsOnlyItsOwnEntries(t *testing.T) {
	fixture := newRetentionFixture(t, RetentionPolicy{
		MaxBytes: 1000, ThresholdPercent: 90, TargetPercent: 80,
		Shares: map[string]int64{"huggingface": 60},
	})
	now := time.Now().UTC()
	oldestModel := seedShareEntry(t, fixture, "huggingface", "hf-oldest", 30, now.Add(-3*time.Hour))
	olderPackage := seedShareEntry(t, fixture, "pypi", "pypi-older", 40, now.Add(-4*time.Hour))
	newerModel := seedShareEntry(t, fixture, "huggingface", "hf-newer", 25, now.Add(-2*time.Hour))
	newestModel := seedShareEntry(t, fixture, "huggingface", "hf-newest", 5, now.Add(-time.Hour))

	preview, err := fixture.retention.Preview(context.Background(), 1, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(preview.Items) != 1 || preview.Items[0].ID != oldestModel.ID || preview.Items[0].Reason != "share" {
		t.Fatalf("preview items = %+v, want the oldest model as a share candidate", preview.Items)
	}

	report, err := fixture.retention.Reclaim(context.Background(), ReclaimModeCapacity)
	if err != nil {
		t.Fatal(err)
	}
	// 60 bytes of models reach 90% of the 60-byte share; removing the oldest
	// (30) leaves 30, within 80% of it (48).
	if report.ShareRemoved != 1 || report.Removed != 1 || report.LRURemoved != 0 {
		t.Fatalf("report = %+v", report)
	}
	assertRetentionEntryExists(t, fixture, oldestModel.ID, false)
	assertRetentionEntryExists(t, fixture, newerModel.ID, true)
	assertRetentionEntryExists(t, fixture, newestModel.ID, true)
	assertRetentionEntryExists(t, fixture, olderPackage.ID, true)
}

func TestAnEcosystemWithinItsShareKeepsItsEntries(t *testing.T) {
	fixture := newRetentionFixture(t, RetentionPolicy{
		MaxBytes: 1000, ThresholdPercent: 90, TargetPercent: 80,
		Shares: map[string]int64{"huggingface": 600},
	})
	model := seedShareEntry(t, fixture, "huggingface", "hf-model", 500, time.Now().UTC().Add(-time.Hour))
	report, err := fixture.retention.Reclaim(context.Background(), ReclaimModeManual)
	if err != nil {
		t.Fatal(err)
	}
	if report.ShareRemoved != 0 || report.Removed != 0 {
		t.Fatalf("report = %+v, want nothing removed below 90%% of the share", report)
	}
	assertRetentionEntryExists(t, fixture, model.ID, true)
}
