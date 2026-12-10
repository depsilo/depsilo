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
	if len(preview.Items) != 1 || preview.Items[0].ID != oldestModel.ID {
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

// seedNeverExpiringEntry seeds an artifact row the way a fill now writes one:
// without an expiry.
func seedNeverExpiringEntry(t *testing.T, fixture retentionFixture, adapterType, key string, size int, lastAccessed time.Time) db.CacheEntry {
	t.Helper()
	entry := seedShareEntry(t, fixture, adapterType, key, size, lastAccessed)
	if err := fixture.database.Model(&db.CacheEntry{}).Where("id = ?", entry.ID).Update("expires_at", nil).Error; err != nil {
		t.Fatal(err)
	}
	entry.ExpiresAt = nil
	return entry
}

// Artifacts never expire, so nothing but eviction bounds them. A manual pass
// first takes an ecosystem over its share back down to its target, then
// evicts the least recently used entries of every ecosystem down to the
// global target; the preview lists the same entries in that order.
func TestManualReclaimEvictsTheShareFirstAndThenDownToTheTarget(t *testing.T) {
	fixture := newRetentionFixture(t, RetentionPolicy{
		MaxBytes: 1000, ThresholdPercent: 90, TargetPercent: 80,
		Shares: map[string]int64{"huggingface": 600},
	})
	now := time.Now().UTC()
	// Hugging Face holds 600 of its 600-byte share (threshold 540, target
	// 480); the cache holds 1200 of 1000 bytes (target 800).
	oldestModel := seedNeverExpiringEntry(t, fixture, "huggingface", "hf-oldest", 300, now.Add(-5*time.Hour))
	newerModel := seedNeverExpiringEntry(t, fixture, "huggingface", "hf-newer", 200, now.Add(-3*time.Hour))
	newestModel := seedNeverExpiringEntry(t, fixture, "huggingface", "hf-newest", 100, now.Add(-time.Hour))
	oldestPackage := seedNeverExpiringEntry(t, fixture, "pypi", "pypi-oldest", 250, now.Add(-6*time.Hour))
	newerPackage := seedNeverExpiringEntry(t, fixture, "pypi", "pypi-newer", 200, now.Add(-4*time.Hour))
	newestPackage := seedNeverExpiringEntry(t, fixture, "pypi", "pypi-newest", 150, now.Add(-2*time.Hour))

	preview, err := fixture.retention.Preview(context.Background(), 1, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(preview.Items) != 2 || preview.Items[0].ID != oldestModel.ID || preview.Items[1].ID != oldestPackage.ID ||
		preview.CandidateCount != 2 || preview.LogicalBytes != 550 {
		t.Fatalf("preview = %+v, want the oldest model for the share, then the oldest package", preview)
	}
	if page, err := fixture.retention.Preview(context.Background(), 2, 1); err != nil || len(page.Items) != 1 || page.Items[0].ID != oldestPackage.ID {
		t.Fatalf("second preview page = %+v, %v; want the oldest package", page.Items, err)
	}

	report, err := fixture.retention.Reclaim(context.Background(), ReclaimModeManual)
	if err != nil {
		t.Fatal(err)
	}
	// The share pass removes the oldest model (300), leaving 900; the global
	// pass then removes the least recently used remaining entry, the oldest
	// package (250), which reaches 650, below the 800-byte target.
	if report.ShareRemoved != 1 || report.LRURemoved != 1 || report.Removed != 2 || report.UsageAfter != 650 {
		t.Fatalf("report = %+v", report)
	}
	assertRetentionEntryExists(t, fixture, oldestModel.ID, false)
	assertRetentionEntryExists(t, fixture, oldestPackage.ID, false)
	for _, kept := range []db.CacheEntry{newerModel, newestModel, newerPackage, newestPackage} {
		assertRetentionEntryExists(t, fixture, kept.ID, true)
	}
}

// Below the global threshold, the periodic capacity pass still keeps an
// ecosystem within its share, and evicts nothing else.
func TestCapacityReclaimBelowTheThresholdOnlyEnforcesShares(t *testing.T) {
	fixture := newRetentionFixture(t, RetentionPolicy{
		MaxBytes: 1000, ThresholdPercent: 90, TargetPercent: 80,
		Shares: map[string]int64{"huggingface": 600},
	})
	now := time.Now().UTC()
	oldestModel := seedNeverExpiringEntry(t, fixture, "huggingface", "hf-oldest", 300, now.Add(-5*time.Hour))
	newerModel := seedNeverExpiringEntry(t, fixture, "huggingface", "hf-newer", 300, now.Add(-3*time.Hour))
	oldestPackage := seedNeverExpiringEntry(t, fixture, "pypi", "pypi-oldest", 200, now.Add(-6*time.Hour))

	report, err := fixture.retention.Reclaim(context.Background(), ReclaimModeCapacity)
	if err != nil {
		t.Fatal(err)
	}
	if report.ShareRemoved != 1 || report.LRURemoved != 0 || report.Removed != 1 {
		t.Fatalf("report = %+v, want only the share pass below the threshold", report)
	}
	assertRetentionEntryExists(t, fixture, oldestModel.ID, false)
	assertRetentionEntryExists(t, fixture, newerModel.ID, true)
	assertRetentionEntryExists(t, fixture, oldestPackage.ID, true)
}
