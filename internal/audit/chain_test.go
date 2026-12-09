package audit

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"

	"depsilo/internal/db"
)

func newChainTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "audit-chain.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	return database
}

func sampleAuditRow(pkg string) db.AuditLog {
	return db.AuditLog{
		Ecosystem: "pypi", PackageName: pkg, Version: "1.0.0",
		Action: "download", CacheResult: "hit", StatusCode: 200,
		CreatedAt: time.Date(2026, 10, 6, 10, 0, 0, 0, time.UTC),
	}
}

func TestAppendAuditRowsChainsInOrder(t *testing.T) {
	database := newChainTestDB(t)
	rows := []db.AuditLog{sampleAuditRow("requests"), sampleAuditRow("numpy"), sampleAuditRow("scipy")}
	if err := AppendAuditRows(context.Background(), database, rows); err != nil {
		t.Fatal(err)
	}
	var stored []db.AuditLog
	if err := database.Order("id").Find(&stored).Error; err != nil {
		t.Fatal(err)
	}
	if len(stored) != 3 {
		t.Fatalf("stored %d rows", len(stored))
	}
	prev := ""
	for _, row := range stored {
		if row.PrevHash == nil || *row.PrevHash != prev {
			t.Fatalf("row %d prev_hash = %v, want %q", row.ID, row.PrevHash, prev)
		}
		if expected := ComputeAuditHash(prev, row); row.Hash != expected {
			t.Fatalf("row %d hash = %q, want %q", row.ID, row.Hash, expected)
		}
		prev = row.Hash
	}
}

func TestVerifyChainReportsHealthyChain(t *testing.T) {
	database := newChainTestDB(t)
	if err := AppendAuditRows(context.Background(), database, []db.AuditLog{sampleAuditRow("fresh-a"), sampleAuditRow("fresh-b")}); err != nil {
		t.Fatal(err)
	}
	var rows []db.AuditLog
	if err := database.Order("id").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}

	report, err := VerifyChain(context.Background(), database, 1)
	if err != nil {
		t.Fatal(err)
	}
	if !report.OK || report.ChainedRows != 2 || report.RowsScanned != 2 {
		t.Fatalf("report = %+v", report)
	}
	if report.HeadID != rows[1].ID || report.HeadHash != rows[1].Hash {
		t.Fatalf("report head = %+v", report)
	}
}

func TestVerifyChainDetectsContentTampering(t *testing.T) {
	database := newChainTestDB(t)
	if err := AppendAuditRows(context.Background(), database, []db.AuditLog{
		sampleAuditRow("alpha"), sampleAuditRow("beta"), sampleAuditRow("gamma"),
	}); err != nil {
		t.Fatal(err)
	}
	var rows []db.AuditLog
	if err := database.Order("id").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Model(&db.AuditLog{}).Where("id = ?", rows[1].ID).
		Update("package_name", "tampered").Error; err != nil {
		t.Fatal(err)
	}

	report, err := VerifyChain(context.Background(), database, 100)
	if err != nil {
		t.Fatal(err)
	}
	if report.OK || report.BrokenAtID != rows[1].ID || !strings.Contains(report.Reason, "content") {
		t.Fatalf("report = %+v, want content break at %d", report, rows[1].ID)
	}
}

func TestVerifyChainDetectsDeletionAndUnchainedRows(t *testing.T) {
	database := newChainTestDB(t)
	if err := AppendAuditRows(context.Background(), database, []db.AuditLog{
		sampleAuditRow("one"), sampleAuditRow("two"), sampleAuditRow("three"),
	}); err != nil {
		t.Fatal(err)
	}
	var rows []db.AuditLog
	if err := database.Order("id").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Delete(&db.AuditLog{}, rows[1].ID).Error; err != nil {
		t.Fatal(err)
	}
	report, err := VerifyChain(context.Background(), database, 100)
	if err != nil {
		t.Fatal(err)
	}
	if report.OK || report.BrokenAtID != rows[2].ID || !strings.Contains(report.Reason, "prev_hash") {
		t.Fatalf("deletion report = %+v, want prev_hash break at %d", report, rows[2].ID)
	}

	// An unchained row inserted after the chain started is a break too.
	fresh := newChainTestDB(t)
	if err := AppendAuditRows(context.Background(), fresh, []db.AuditLog{sampleAuditRow("one")}); err != nil {
		t.Fatal(err)
	}
	if err := fresh.Create(&db.AuditLog{Action: "download", CreatedAt: time.Now().UTC()}).Error; err != nil {
		t.Fatal(err)
	}
	report, err = VerifyChain(context.Background(), fresh, 100)
	if err != nil {
		t.Fatal(err)
	}
	if report.OK || !strings.Contains(report.Reason, "not chained") {
		t.Fatalf("unchained report = %+v", report)
	}

	// So is an unchained first row.
	unchainedFirst := newChainTestDB(t)
	if err := unchainedFirst.Create(&db.AuditLog{Action: "download", CreatedAt: time.Now().UTC()}).Error; err != nil {
		t.Fatal(err)
	}
	report, err = VerifyChain(context.Background(), unchainedFirst, 100)
	if err != nil {
		t.Fatal(err)
	}
	if report.OK || !strings.Contains(report.Reason, "not chained") {
		t.Fatalf("unchained first row report = %+v", report)
	}
}

func TestComputeAuditHashIsStableAcrossLocations(t *testing.T) {
	instant := time.Date(2026, 10, 6, 12, 0, 0, 0, time.UTC)
	row := sampleAuditRow("stable")
	row.CreatedAt = instant
	utcHash := ComputeAuditHash("prev", row)

	row.CreatedAt = instant.In(time.FixedZone("UTC+8", 8*3600))
	if got := ComputeAuditHash("prev", row); got != utcHash {
		t.Fatalf("hash depends on the timestamp location: %q vs %q", got, utcHash)
	}
	if other := ComputeAuditHash("other-prev", row); other == utcHash {
		t.Fatal("hash ignores prev_hash")
	}
}

// holdWriteLock takes SQLite's write lock on a connection of its own, as a
// concurrent writer does, until the returned function commits.
func holdWriteLock(t *testing.T, database *gorm.DB) func() {
	t.Helper()
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	holder, err := sqlDB.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := holder.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
		_ = holder.Close()
		t.Fatal(err)
	}
	return func() {
		t.Helper()
		if _, err := holder.ExecContext(context.Background(), "COMMIT"); err != nil {
			t.Fatal(err)
		}
		if err := holder.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

// awaitAfterHold checks that run is still waiting after another writer held
// the lock far longer than any retry would cover, then releases the lock and
// returns run's result.
func awaitAfterHold(t *testing.T, release func(), run func() error) error {
	t.Helper()
	done := make(chan error, 1)
	go func() { done <- run() }()
	select {
	case err := <-done:
		release()
		t.Fatalf("finished while another writer held the lock: %v", err)
	case <-time.After(300 * time.Millisecond):
	}
	release()
	return <-done
}

// An append reads the chain head before it inserts. It waits for a writer that
// holds the lock instead of failing, and the chain stays linear.
func TestAppendAuditRowsWaitsForAConcurrentWriter(t *testing.T) {
	database := newChainTestDB(t)
	if err := AppendAuditRows(context.Background(), database, []db.AuditLog{sampleAuditRow("first")}); err != nil {
		t.Fatal(err)
	}
	release := holdWriteLock(t, database)
	err := awaitAfterHold(t, release, func() error {
		return AppendAuditRows(context.Background(), database, []db.AuditLog{sampleAuditRow("second")})
	})
	if err != nil {
		t.Fatalf("append after the writer released the lock: %v", err)
	}
	report, err := VerifyChain(context.Background(), database, 100)
	if err != nil || !report.OK || report.ChainedRows != 2 {
		t.Fatalf("chain report = %+v, error = %v", report, err)
	}
}
