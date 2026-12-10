package admin

import (
	"context"
	"path/filepath"
	"testing"

	"depsilo/internal/db"
)

func TestCacheRuntimeReportsTheEffectiveSizeAndShareUsage(t *testing.T) {
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "cache-runtime.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	for _, entry := range []db.CacheEntry{
		{Key: "huggingface/a", AdapterType: "huggingface", Size: 300},
		{Key: "huggingface/b", AdapterType: "huggingface", Size: 200},
		{Key: "pypi/a", AdapterType: "pypi", Size: 50},
	} {
		if err := database.Create(&entry).Error; err != nil {
			t.Fatal(err)
		}
	}
	runtime := NewCacheRuntime(database, 1000, true, map[string]int{"huggingface": 60, "npm": 100})
	snapshot := runtime.snapshot(context.Background())
	if snapshot == nil || snapshot.EffectiveMaxBytes != 1000 || !snapshot.Automatic {
		t.Fatalf("snapshot = %+v", snapshot)
	}
	// A share of 100 is no limit and is not listed.
	if len(snapshot.Shares) != 1 {
		t.Fatalf("shares = %+v", snapshot.Shares)
	}
	share := snapshot.Shares[0]
	if share.AdapterType != "huggingface" || share.Percent != 60 || share.MaxBytes != 600 || share.UsedBytes != 500 {
		t.Fatalf("huggingface share = %+v", share)
	}
	if (*CacheRuntime)(nil).snapshot(context.Background()) != nil {
		t.Fatal("a handler without a cache runtime reported one")
	}
}
