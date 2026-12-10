package blocklist

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/gorm"

	"depsilo/internal/db"
)

func legacyRow(sourceID, pkg, versions string, _ time.Time) db.MaliciousPackage {
	return db.MaliciousPackage{
		SourceID: sourceID, Ecosystem: "npm", Package: pkg, Versions: versions,
		Summary: "malicious " + pkg,
	}
}

func TestReplaceEcosystemWritesOnlyTheDifference(t *testing.T) {
	ctx := context.Background()
	s := fileStore(t)
	first := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	if _, err := s.ReplaceEcosystem(ctx, "npm", []db.MaliciousPackage{
		legacyRow("MAL-1", "alpha", "", first),
		legacyRow("MAL-2", "beta", `["1.0.0"]`, first),
		legacyRow("MAL-3", "gamma", "", first),
	}); err != nil {
		t.Fatal(err)
	}
	before := storedRows(t, s)

	second := first.Add(6 * time.Hour)
	stored, err := s.ReplaceEcosystem(ctx, "npm", []db.MaliciousPackage{
		legacyRow("MAL-1", "alpha", "", second),
		legacyRow("MAL-2", "beta", `["1.0.0","2.0.0"]`, second),
		legacyRow("MAL-4", "delta", "", second),
	})
	if err != nil || stored != 3 {
		t.Fatalf("replace = %d, %v; want 3 rows", stored, err)
	}
	after := storedRows(t, s)
	if alpha := after["alpha"]; alpha.ID != before["alpha"].ID {
		t.Errorf("unchanged row was rewritten: %+v", alpha)
	}
	if beta := after["beta"]; beta.ID != before["beta"].ID || beta.Versions != `["1.0.0","2.0.0"]` {
		t.Errorf("changed row = %+v, want it updated in place", beta)
	}
	if _, kept := after["gamma"]; kept {
		t.Error("retracted advisory is still stored")
	}
	if _, added := after["delta"]; !added {
		t.Error("new advisory was not stored")
	}
	if m, _, _ := s.Check(ctx, "npm", "beta", "2.0.0"); m == nil {
		t.Error("the widened version list does not block 2.0.0")
	}
	if m, _, _ := s.Check(ctx, "npm", "gamma", "1.0.0"); m != nil {
		t.Errorf("retracted advisory still blocks: %+v", m)
	}

	writes := countWrites(t, s.db)
	if _, err := s.ReplaceEcosystem(ctx, "npm", []db.MaliciousPackage{
		legacyRow("MAL-1", "alpha", "", second.Add(time.Hour)),
		legacyRow("MAL-2", "beta", `["1.0.0","2.0.0"]`, second.Add(time.Hour)),
		legacyRow("MAL-4", "delta", "", second.Add(time.Hour)),
	}); err != nil {
		t.Fatal(err)
	}
	if n := writes.Load(); n != 0 {
		t.Fatalf("an unchanged dataset made %d writes, want none", n)
	}
}

// One advisory can list a package twice; both version lists stay blocked
// instead of the duplicate key failing the whole ecosystem.
func TestReplaceEcosystemMergesRowsOfOneAdvisoryAndPackage(t *testing.T) {
	ctx := context.Background()
	s := fileStore(t)
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	dataset := []db.MaliciousPackage{
		legacyRow("MAL-1", "twice", `["1.0.0"]`, now),
		legacyRow("MAL-1", "twice", `["2.0.0","1.0.0"]`, now),
		legacyRow("MAL-2", "partly", `["1.0.0"]`, now),
		legacyRow("MAL-2", "partly", "", now),
	}
	stored, err := s.ReplaceEcosystem(ctx, "npm", dataset)
	if err != nil || stored != 2 {
		t.Fatalf("replace = %d, %v; want 2 rows", stored, err)
	}
	if dataset[0].Versions != `["1.0.0"]` || dataset[0].ID != 0 {
		t.Errorf("merging changed the caller's rows: %+v", dataset[0])
	}
	rows := storedRows(t, s)
	if got := rows["twice"].Versions; got != `["1.0.0","2.0.0"]` {
		t.Errorf("merged versions = %s", got)
	}
	if got := rows["partly"].Versions; got != "" {
		t.Errorf("an all-versions entry merged into %q, want every version", got)
	}
	for _, version := range []string{"1.0.0", "2.0.0"} {
		if m, _, _ := s.Check(ctx, "npm", "twice", version); m == nil {
			t.Errorf("twice@%s is not blocked", version)
		}
	}
}

func TestNextBatchEndNeverSplitsAPackage(t *testing.T) {
	changes := make([]packageChanges, 0, 5)
	for index, size := range []int{3, 1, 2, 5, 1} {
		changes = append(changes, packageChanges{pkg: fmt.Sprint(index), deletes: make([]uint, size)})
	}
	var ends []int
	for start := 0; start < len(changes); start = ends[len(ends)-1] {
		ends = append(ends, nextBatchEnd(changes, start, 4))
	}
	if fmt.Sprint(ends) != "[2 3 4 5]" {
		t.Fatalf("batch ends = %v, want [2 3 4 5]", ends)
	}
}

// Every package moves from an old advisory to a new one, one package per
// transaction. A lookup during the sync sees each package either before or
// after its change, so a package both datasets block is never let through.
func TestReplaceEcosystemKeepsEveryPackageBlockedWhileItsAdvisoriesChange(t *testing.T) {
	ctx := context.Background()
	s := fileStore(t)
	s.replaceBatch, s.replacePause = 1, time.Millisecond
	const packages = 150
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	var old, current []db.MaliciousPackage
	for index := range packages {
		pkg := fmt.Sprintf("pkg-%03d", index)
		old = append(old, legacyRow("MAL-OLD-"+pkg, pkg, "", now))
		current = append(current, legacyRow("MAL-NEW-"+pkg, pkg, "", now))
	}
	if _, err := s.ReplaceEcosystem(ctx, "npm", old); err != nil {
		t.Fatal(err)
	}

	done := make(chan error, 1)
	go func() {
		_, err := s.ReplaceEcosystem(ctx, "npm", current)
		done <- err
	}()
	var lookups, unblocked int
	for finished := false; !finished; {
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
			finished = true
		default:
		}
		for index := range packages {
			match, _, err := s.Check(ctx, "npm", fmt.Sprintf("pkg-%03d", index), "1.0.0")
			if err != nil {
				t.Fatal(err)
			}
			lookups++
			if match == nil {
				unblocked++
			}
		}
	}
	if unblocked != 0 {
		t.Fatalf("%d of %d lookups during the sync let a blocked package through", unblocked, lookups)
	}
	for _, row := range storedRows(t, s) {
		if row.SourceID != "MAL-NEW-"+row.Package {
			t.Fatalf("row after the sync = %+v", row)
		}
	}
}

// A large import commits batch after batch, so another writer gets the lock
// while it runs instead of waiting for the whole ecosystem.
func TestReplaceEcosystemLetsOtherWritersInBetweenBatches(t *testing.T) {
	ctx := context.Background()
	s := fileStore(t)
	s.replaceBatch = 100
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	rows := make([]db.MaliciousPackage, 0, 5000)
	for index := range cap(rows) {
		pkg := fmt.Sprintf("pkg-%04d", index)
		rows = append(rows, legacyRow("MAL-"+pkg, pkg, "", now))
	}
	var finished atomic.Bool
	done := make(chan error, 1)
	go func() {
		_, err := s.ReplaceEcosystem(ctx, "npm", rows)
		finished.Store(true)
		done <- err
	}()
	deadline := time.Now().Add(10 * time.Second)
	for {
		counts, _, err := s.EntryCounts(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if n := counts["npm"]; n > 0 {
			if n == int64(len(rows)) {
				t.Fatal("the import committed every row at once")
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the import committed nothing")
		}
		time.Sleep(time.Millisecond)
	}
	if _, err := s.CreateOverride(ctx, "npm", "pkg-0000", "", "false positive", 1); err != nil {
		t.Fatalf("write during the import: %v", err)
	}
	if finished.Load() {
		t.Fatal("another write waited for the whole import")
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if counts, _, _ := s.EntryCounts(ctx); counts["npm"] != int64(len(rows)) {
		t.Fatalf("stored %d rows, want %d", counts["npm"], len(rows))
	}
}

// A batch that fails leaves the packages before it updated and the rest as
// they were; the next sync finishes the change.
func TestReplaceEcosystemFinishesAfterAFailedBatch(t *testing.T) {
	ctx := context.Background()
	s := fileStore(t)
	s.replaceBatch, s.replacePause = 1, 0
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	rows := []db.MaliciousPackage{
		legacyRow("MAL-A", "a", "", now), legacyRow("MAL-B", "b", "", now), legacyRow("MAL-C", "c", "", now),
	}
	errInjected := errors.New("injected insert failure")
	failing := true
	if err := s.db.Callback().Create().Before("gorm:create").Register("test:fail_package_b", func(tx *gorm.DB) {
		inserted, ok := tx.Statement.Dest.([]db.MaliciousPackage)
		if !ok || !failing {
			return
		}
		for _, row := range inserted {
			if row.Package == "b" {
				tx.AddError(errInjected)
			}
		}
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReplaceEcosystem(ctx, "npm", rows); !errors.Is(err, errInjected) {
		t.Fatalf("replace error = %v, want the injected failure", err)
	}
	if partial := storedRows(t, s); len(partial) != 1 || partial["a"].ID == 0 {
		t.Fatalf("rows after the failed batch = %+v, want only the package before it", partial)
	}
	failing = false
	if stored, err := s.ReplaceEcosystem(ctx, "npm", rows); err != nil || stored != 3 {
		t.Fatalf("next replace = %d, %v", stored, err)
	}
	if final := storedRows(t, s); len(final) != 3 {
		t.Fatalf("rows after the next sync = %+v", final)
	}
}
