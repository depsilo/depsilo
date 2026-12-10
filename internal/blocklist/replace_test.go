package blocklist

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/gorm"

	"depsilo/internal/db"
)

// fileStore opens a store on a database file, so concurrent readers and
// writers use separate connections as they do in the service.
func fileStore(t *testing.T) *Store {
	t.Helper()
	database, err := db.Open("sqlite", filepath.Join(t.TempDir(), "blocklist.db"))
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	return NewStore(database)
}

var advisoryEpoch = time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)

// npmAdvisory is an imported npm advisory at version minute, with one row per
// package; versions applies to every package.
func npmAdvisory(id string, minute int, versions string, packages ...string) advisory {
	adv := advisory{ID: id, Modified: advisoryEpoch.Add(time.Duration(minute) * time.Minute), Outcome: outcomeImported}
	for _, pkg := range packages {
		adv.Rows = append(adv.Rows, db.MaliciousPackage{
			SourceID: id, Ecosystem: "npm", Package: pkg, Versions: versions, Summary: "malicious " + pkg,
		})
	}
	if len(packages) == 0 {
		adv.Outcome = outcomeWithdrawn
	}
	return adv
}

func storedRows(t *testing.T, s *Store) map[string]db.MaliciousPackage {
	t.Helper()
	var rows []db.MaliciousPackage
	if err := s.db.Where("ecosystem = ?", "npm").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	byPackage := make(map[string]db.MaliciousPackage, len(rows))
	for _, row := range rows {
		byPackage[row.Package] = row
	}
	return byPackage
}

func ledgerOf(t *testing.T, s *Store, ecosystem string) map[string]db.BlocklistAdvisory {
	t.Helper()
	var entries []db.BlocklistAdvisory
	if err := s.db.Where("ecosystem = ?", ecosystem).Find(&entries).Error; err != nil {
		t.Fatal(err)
	}
	out := make(map[string]db.BlocklistAdvisory, len(entries))
	for _, entry := range entries {
		out[entry.SourceID] = entry
	}
	return out
}

// countWrites counts the statements that change the blocklist table.
func countWrites(t *testing.T, database *gorm.DB) *atomic.Int64 {
	t.Helper()
	var writes atomic.Int64
	count := func(tx *gorm.DB) {
		if tx.Statement.Table == "malicious_package" {
			writes.Add(1)
		}
	}
	for name, register := range map[string]func(string, func(*gorm.DB)) error{
		"test:count_create": func(n string, f func(*gorm.DB)) error {
			return database.Callback().Create().Before("gorm:create").Register(n, f)
		},
		"test:count_update": func(n string, f func(*gorm.DB)) error {
			return database.Callback().Update().Before("gorm:update").Register(n, f)
		},
		"test:count_delete": func(n string, f func(*gorm.DB)) error {
			return database.Callback().Delete().Before("gorm:delete").Register(n, f)
		},
	} {
		if err := register(name, count); err != nil {
			t.Fatal(err)
		}
	}
	return &writes
}

func TestApplyAdvisoriesTouchesOnlyTheGivenAdvisories(t *testing.T) {
	ctx := context.Background()
	s := fileStore(t)
	if _, err := s.ApplyAdvisories(ctx, "npm", []advisory{
		npmAdvisory("MAL-1", 0, "", "alpha"),
		npmAdvisory("MAL-2", 0, `["1.0.0"]`, "beta", "beta-two"),
		npmAdvisory("MAL-3", 0, "", "gamma"),
	}, applyOptions{}); err != nil {
		t.Fatal(err)
	}
	before := storedRows(t, s)

	// MAL-2 drops a package and widens the other; MAL-1 and MAL-3 are not
	// part of this run and keep their rows.
	applied, err := s.ApplyAdvisories(ctx, "npm", []advisory{npmAdvisory("MAL-2", 5, `["1.0.0","2.0.0"]`, "beta")}, applyOptions{})
	if err != nil || applied != 1 {
		t.Fatalf("apply = %d, %v", applied, err)
	}
	after := storedRows(t, s)
	if len(after) != 3 || after["alpha"].ID != before["alpha"].ID || after["gamma"].ID != before["gamma"].ID {
		t.Fatalf("rows after = %+v, want alpha and gamma untouched", after)
	}
	if beta := after["beta"]; beta.ID != before["beta"].ID || beta.Versions != `["1.0.0","2.0.0"]` {
		t.Fatalf("beta = %+v, want it updated in place", beta)
	}
	if m, _, _ := s.Check(ctx, "npm", "beta-two", "1.0.0"); m != nil {
		t.Fatalf("a package the advisory no longer lists still blocks: %+v", m)
	}
	ledger := ledgerOf(t, s, "npm")
	if entry := ledger["MAL-2"]; entry.Modified != advisoryEpoch.Add(5*time.Minute).UnixNano() || entry.RowCount != 1 || entry.Outcome != outcomeImported {
		t.Fatalf("MAL-2 ledger = %+v", entry)
	}
	if entry := ledger["MAL-1"]; entry.Modified != advisoryEpoch.UnixNano() || entry.RowCount != 1 {
		t.Fatalf("MAL-1 ledger = %+v", entry)
	}

	// A withdrawn version removes the advisory's rows and keeps its version.
	if _, err := s.ApplyAdvisories(ctx, "npm", []advisory{npmAdvisory("MAL-3", 9, "")}, applyOptions{}); err != nil {
		t.Fatal(err)
	}
	if m, _, _ := s.Check(ctx, "npm", "gamma", "1.0.0"); m != nil {
		t.Fatalf("withdrawn advisory still blocks: %+v", m)
	}
	if entry := ledgerOf(t, s, "npm")["MAL-3"]; entry.Outcome != outcomeWithdrawn || entry.RowCount != 0 {
		t.Fatalf("withdrawn ledger = %+v", entry)
	}
}

func TestApplyAdvisoriesNeverMovesVersionsBackwards(t *testing.T) {
	ctx := context.Background()
	s := fileStore(t)
	if _, err := s.ApplyAdvisories(ctx, "npm", []advisory{npmAdvisory("MAL-1", 10, "", "alpha")}, applyOptions{}); err != nil {
		t.Fatal(err)
	}
	writes := countWrites(t, s.db)
	// An older copy (a stale edge cache) and the same version change nothing.
	for _, stale := range []advisory{npmAdvisory("MAL-1", 9, ""), npmAdvisory("MAL-1", 10, `["1.0.0"]`, "other")} {
		if applied, err := s.ApplyAdvisories(ctx, "npm", []advisory{stale}, applyOptions{}); err != nil || applied != 0 {
			t.Fatalf("stale apply = %d, %v", applied, err)
		}
	}
	if n := writes.Load(); n != 0 {
		t.Fatalf("stale versions made %d row writes", n)
	}
	if m, _, _ := s.Check(ctx, "npm", "alpha", "1.0.0"); m == nil {
		t.Fatal("a stale withdrawn copy unblocked the package")
	}
	// Force re-applies the equal version (a parser change), but never an
	// older one.
	if applied, err := s.ApplyAdvisories(ctx, "npm", []advisory{npmAdvisory("MAL-1", 10, `["1.0.0"]`, "alpha")}, applyOptions{Force: true}); err != nil || applied != 1 {
		t.Fatalf("forced apply = %d, %v", applied, err)
	}
	if got := storedRows(t, s)["alpha"].Versions; got != `["1.0.0"]` {
		t.Fatalf("forced versions = %q", got)
	}
	if applied, _ := s.ApplyAdvisories(ctx, "npm", []advisory{npmAdvisory("MAL-1", 9, "")}, applyOptions{Force: true}); applied != 0 {
		t.Fatal("force applied an older version")
	}
}

// A re-stamp changes only the advisory's modified time, which the ledger
// owns, so no malicious_package row is written.
func TestApplyAdvisoriesRestampWritesNoRows(t *testing.T) {
	ctx := context.Background()
	s := fileStore(t)
	if _, err := s.ApplyAdvisories(ctx, "npm", []advisory{npmAdvisory("MAL-1", 0, "", "alpha", "beta")}, applyOptions{}); err != nil {
		t.Fatal(err)
	}
	writes := countWrites(t, s.db)
	if applied, err := s.ApplyAdvisories(ctx, "npm", []advisory{npmAdvisory("MAL-1", 60, "", "beta", "alpha")}, applyOptions{}); err != nil || applied != 1 {
		t.Fatalf("re-stamp = %d, %v", applied, err)
	}
	if n := writes.Load(); n != 0 {
		t.Fatalf("a re-stamp made %d row writes", n)
	}
	if entry := ledgerOf(t, s, "npm")["MAL-1"]; entry.Modified != advisoryEpoch.Add(time.Hour).UnixNano() {
		t.Fatalf("ledger = %+v, want the new version", entry)
	}
}

func TestAdvisoryChunksNeverSplitAnAdvisory(t *testing.T) {
	var advisories []advisory
	for index, rows := range []int{3, 1, 2, 7, 0} {
		adv := advisory{ID: fmt.Sprint(index)}
		adv.Rows = make([]db.MaliciousPackage, rows)
		advisories = append(advisories, adv)
	}
	var sizes []int
	for _, chunk := range advisoryChunks(advisories, 5) {
		sizes = append(sizes, len(chunk))
	}
	// Each advisory counts its rows plus its ledger entry: 4 | 2+3 | 8 | 1.
	if fmt.Sprint(sizes) != "[1 2 1 1]" {
		t.Fatalf("chunk sizes = %v, want [1 2 1 1]", sizes)
	}
	if chunks := advisoryChunks(nil, 5); len(chunks) != 0 {
		t.Fatalf("chunks of nothing = %v", chunks)
	}
}

// The rows, the ledger and the resume point commit together: a failure in the
// transaction leaves none of them.
func TestApplyAdvisoriesCommitsRowsLedgerAndStateTogether(t *testing.T) {
	ctx := context.Background()
	s := fileStore(t)
	errInjected := errors.New("injected ledger failure")
	if err := s.db.Callback().Create().Before("gorm:create").Register("test:fail_ledger", func(tx *gorm.DB) {
		if tx.Statement.Table == "blocklist_advisory" {
			tx.AddError(errInjected)
		}
	}); err != nil {
		t.Fatal(err)
	}
	state := db.BlocklistFeed{Ecosystem: "npm", BulkOffset: 4096, BulkLastName: "MAL-1.json"}
	if _, err := s.ApplyAdvisories(ctx, "npm", []advisory{npmAdvisory("MAL-1", 0, "", "alpha")}, applyOptions{State: &state}); !errors.Is(err, errInjected) {
		t.Fatalf("apply error = %v, want the injected failure", err)
	}
	if rows := storedRows(t, s); len(rows) != 0 {
		t.Fatalf("rows after the failed transaction = %+v", rows)
	}
	if states, _ := s.FeedStates(ctx); len(states) != 0 {
		t.Fatalf("state after the failed transaction = %+v", states)
	}
	if err := s.db.Callback().Create().Remove("test:fail_ledger"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ApplyAdvisories(ctx, "npm", []advisory{npmAdvisory("MAL-1", 0, "", "alpha")}, applyOptions{State: &state}); err != nil {
		t.Fatal(err)
	}
	if states, _ := s.FeedStates(ctx); states["npm"].BulkOffset != 4096 || len(storedRows(t, s)) != 1 || len(ledgerOf(t, s, "npm")) != 1 {
		t.Fatalf("state = %+v after a successful retry", states)
	}
	// Nothing to apply still saves the resume point.
	state.BulkOffset = 8192
	if applied, err := s.ApplyAdvisories(ctx, "npm", nil, applyOptions{State: &state}); err != nil || applied != 0 {
		t.Fatalf("state-only apply = %d, %v", applied, err)
	}
	if states, _ := s.FeedStates(ctx); states["npm"].BulkOffset != 8192 {
		t.Fatalf("state-only commit = %+v", states["npm"])
	}
}

// A large import commits transaction after transaction, so another writer
// gets the lock while it runs instead of waiting for all of it.
func TestApplyAdvisoriesLetsOtherWritersInBetween(t *testing.T) {
	ctx := context.Background()
	s := fileStore(t)
	s.replaceBatch = 100
	advisories := make([]advisory, 0, 3000)
	for index := range cap(advisories) {
		advisories = append(advisories, npmAdvisory(fmt.Sprintf("MAL-%04d", index), 0, "", fmt.Sprintf("pkg-%04d", index)))
	}
	var finished atomic.Bool
	done := make(chan error, 1)
	go func() {
		_, err := s.ApplyAdvisories(ctx, "npm", advisories, applyOptions{})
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
			if n == int64(len(advisories)) {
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
	if counts, _, _ := s.EntryCounts(ctx); counts["npm"] != int64(len(advisories)) {
		t.Fatalf("stored %d rows, want %d", counts["npm"], len(advisories))
	}
}

func TestDeleteAdvisoriesRemovesRowsAndLedgerTogether(t *testing.T) {
	ctx := context.Background()
	s := fileStore(t)
	s.replacePause = 0
	advisories := make([]advisory, 0, ledgerBatch+20)
	ids := make([]string, 0, cap(advisories))
	for index := range cap(advisories) {
		id := fmt.Sprintf("MAL-%04d", index)
		advisories = append(advisories, npmAdvisory(id, 0, "", fmt.Sprintf("pkg-%04d", index)))
		ids = append(ids, id)
	}
	advisories = append(advisories, npmAdvisory("MAL-KEEP", 0, "", "kept"))
	if _, err := s.ApplyAdvisories(ctx, "npm", advisories, applyOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteAdvisories(ctx, "npm", ids); err != nil {
		t.Fatal(err)
	}
	if rows := storedRows(t, s); len(rows) != 1 || rows["kept"].SourceID != "MAL-KEEP" {
		t.Fatalf("rows after deletion = %d", len(rows))
	}
	if ledger := ledgerOf(t, s, "npm"); len(ledger) != 1 || ledger["MAL-KEEP"].RowCount != 1 {
		t.Fatalf("ledger after deletion = %+v", ledger)
	}
}

// One advisory can list a package twice; both version lists stay blocked
// instead of the duplicate key failing the whole transaction.
func TestApplyAdvisoriesMergesRowsOfOneAdvisoryAndPackage(t *testing.T) {
	ctx := context.Background()
	s := fileStore(t)
	twice := npmAdvisory("MAL-1", 0, `["1.0.0"]`, "twice")
	twice.Rows = append(twice.Rows, npmAdvisory("MAL-1", 0, `["2.0.0","1.0.0"]`, "twice").Rows...)
	partly := npmAdvisory("MAL-2", 0, `["1.0.0"]`, "partly")
	partly.Rows = append(partly.Rows, npmAdvisory("MAL-2", 0, "", "partly").Rows...)
	if _, err := s.ApplyAdvisories(ctx, "npm", []advisory{twice, partly}, applyOptions{}); err != nil {
		t.Fatal(err)
	}
	if twice.Rows[0].Versions != `["1.0.0"]` || twice.Rows[0].ID != 0 {
		t.Errorf("merging changed the caller's rows: %+v", twice.Rows[0])
	}
	rows := storedRows(t, s)
	if got := rows["twice"].Versions; got != `["1.0.0","2.0.0"]` {
		t.Errorf("merged versions = %s", got)
	}
	if got := rows["partly"].Versions; got != "" {
		t.Errorf("an all-versions entry merged into %q, want every version", got)
	}
	if entry := ledgerOf(t, s, "npm")["MAL-1"]; entry.RowCount != 1 {
		t.Errorf("merged advisory row count = %d, want 1", entry.RowCount)
	}
}
