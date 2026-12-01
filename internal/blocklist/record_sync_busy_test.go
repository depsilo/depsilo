package blocklist

import (
	"context"
	"path/filepath"
	"testing"

	"depsilo/internal/db"
	"gorm.io/gorm"
)

// RecordSync reads the earlier state before writing. A commit by another
// connection in between invalidates the deferred transaction's WAL snapshot,
// which SQLite reports at once as SQLITE_BUSY. The record used to be lost
// with only a warning, so the status never showed the run's success.
func TestRecordSyncRerunsAfterAStaleSnapshot(t *testing.T) {
	path := filepath.Join(t.TempDir(), "blocklist.db")
	database, err := db.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	writer, err := db.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	for _, handle := range []*gorm.DB{database, writer} {
		sqlDB, err := handle.DB()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = sqlDB.Close() })
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	if err := database.Exec("CREATE TABLE competing_writes (value INTEGER)").Error; err != nil {
		t.Fatal(err)
	}
	competing := 0
	inject := func(tx *gorm.DB) {
		if competing > 0 {
			return
		}
		competing++
		if err := writer.Exec("INSERT INTO competing_writes VALUES (1)").Error; err != nil {
			tx.AddError(err)
		}
	}
	if err := database.Callback().Update().Before("gorm:update").Register("test:competing_update", inject); err != nil {
		t.Fatal(err)
	}
	if err := database.Callback().Create().Before("gorm:create").Register("test:competing_create", inject); err != nil {
		t.Fatal(err)
	}

	store := NewStore(database)
	result := SyncResult{Refreshed: map[string]int64{"npm": 1, "go": 1}, Failed: map[string]error{}}
	if err := store.RecordSync(context.Background(), result, 0); err != nil {
		t.Fatalf("record after a concurrent commit: %v", err)
	}
	var state db.BlocklistSyncState
	if err := database.First(&state, 1).Error; err != nil || state.LastSuccessAt == nil || state.EntryCount != 2 {
		t.Fatalf("recorded state = %+v, %v", state, err)
	}
	if competing != 1 {
		t.Fatalf("competing commits = %d, want exactly one injected conflict", competing)
	}
}
