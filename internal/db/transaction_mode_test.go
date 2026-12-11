package db

import (
	"context"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
)

// openCounterDatabase opens a file database holding one counter row.
func openCounterDatabase(t *testing.T) *gorm.DB {
	t.Helper()
	database, err := Open("sqlite", filepath.Join(t.TempDir(), "depsilo.db"))
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := database.AutoMigrate(&ControlPlaneState{}); err != nil {
		t.Fatal(err)
	}
	if err := database.Create(&ControlPlaneState{Key: "counter", Value: "0"}).Error; err != nil {
		t.Fatal(err)
	}
	return database
}

// addToCounter reads the counter and then writes it.
func addToCounter(tx *gorm.DB, amount int) error {
	var state ControlPlaneState
	if err := tx.First(&state, "key = ?", "counter").Error; err != nil {
		return err
	}
	value, err := strconv.Atoi(state.Value)
	if err != nil {
		return err
	}
	return tx.Model(&ControlPlaneState{}).Where("key = ?", "counter").
		Update("value", strconv.Itoa(value+amount)).Error
}

func counterValue(t *testing.T, database *gorm.DB) string {
	t.Helper()
	var state ControlPlaneState
	if err := database.First(&state, "key = ?", "counter").Error; err != nil {
		t.Fatal(err)
	}
	return state.Value
}

// holdWriteLock takes the write lock on a connection of its own, as a
// concurrent writer does, and sets the counter to 1. The returned function
// commits.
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
	if _, err := holder.ExecContext(context.Background(), "UPDATE control_plane_states SET value = '1' WHERE key = 'counter'"); err != nil {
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

// A transaction that reads and then writes waits for another writer's lock
// instead of failing, and reads what that writer committed. It holds the lock
// from BEGIN, the reason it must not be read-only: as a read-only (deferred)
// transaction it fails at once.
func TestWriteTransactionsWaitForAnotherWriter(t *testing.T) {
	for name, run := range map[string]func(*gorm.DB) error{
		"transaction": func(database *gorm.DB) error {
			return database.Transaction(func(tx *gorm.DB) error { return addToCounter(tx, 10) })
		},
		"durable transaction": func(database *gorm.DB) (err error) {
			tx, release, err := BeginDurableTransaction(context.Background(), database)
			if err != nil {
				return err
			}
			defer func() {
				if releaseErr := release(); err == nil {
					err = releaseErr
				}
			}()
			if err := addToCounter(tx, 10); err != nil {
				_ = tx.Rollback()
				return err
			}
			return tx.Commit().Error
		},
	} {
		t.Run(name, func(t *testing.T) {
			database := openCounterDatabase(t)
			release := holdWriteLock(t, database)

			started := time.Now()
			err := database.Transaction(func(tx *gorm.DB) error { return addToCounter(tx, 100) }, ReadOnlyTx())
			if !IsSQLiteBusy(err) || time.Since(started) > time.Second {
				release()
				t.Fatalf("read-only read-then-write while another connection writes = %v after %v, want SQLITE_BUSY at once", err, time.Since(started))
			}

			done := make(chan error, 1)
			go func() { done <- run(database) }()
			select {
			case err := <-done:
				release()
				t.Fatalf("finished while another connection held the lock: %v", err)
			case <-time.After(300 * time.Millisecond):
			}
			release()
			if err := <-done; err != nil {
				t.Fatalf("after the lock was released: %v", err)
			}
			if got := counterValue(t, database); got != "11" {
				t.Fatalf("counter = %s, want 11", got)
			}
		})
	}
}

// A read-only transaction takes no write lock: another connection writes and
// commits while it is open, and it keeps reading its own snapshot.
func TestReadOnlyTransactionsDoNotHoldBackWriters(t *testing.T) {
	database := openCounterDatabase(t)
	writerDone := make(chan error, 1)
	err := database.Transaction(func(tx *gorm.DB) error {
		if got := counterValue(t, tx); got != "0" {
			t.Fatalf("snapshot counter = %s, want 0", got)
		}
		go func() {
			writerDone <- database.Model(&ControlPlaneState{}).Where("key = ?", "counter").Update("value", "5").Error
		}()
		select {
		case err := <-writerDone:
			if err != nil {
				return err
			}
		case <-time.After(2 * time.Second):
			t.Fatal("a write waited for a read-only transaction")
		}
		if got := counterValue(t, tx); got != "0" {
			t.Fatalf("snapshot counter after a concurrent commit = %s, want 0", got)
		}
		return nil
	}, ReadOnlyTx())
	if err != nil {
		t.Fatal(err)
	}
	if got := counterValue(t, database); got != "5" {
		t.Fatalf("counter = %s, want 5", got)
	}
}

func TestOpenRefusesAnotherTransactionLockMode(t *testing.T) {
	for _, mode := range []string{"deferred", "exclusive"} {
		path := filepath.Join(t.TempDir(), "depsilo.db") + "?_txlock=" + mode
		if _, err := Open("sqlite", path); err == nil || !strings.Contains(err.Error(), "_txlock") {
			t.Errorf("Open with _txlock=%s error = %v, want a refusal naming _txlock", mode, err)
		}
	}
	database, err := Open("sqlite", filepath.Join(t.TempDir(), "depsilo.db")+"?_txlock=IMMEDIATE")
	if err != nil {
		t.Fatalf("Open with _txlock=IMMEDIATE: %v", err)
	}
	if sqlDB, err := database.DB(); err == nil {
		_ = sqlDB.Close()
	}
}

// The driver stops reading options at _time_format, before _txlock, so with
// it every write transaction would begin deferred again, wherever
// _txlock=immediate stands.
func TestOpenRefusesAnOptionThatTurnsOffImmediateTransactions(t *testing.T) {
	for _, query := range []string{
		"?_time_format=sqlite",
		"?_txlock=immediate&_time_format=sqlite",
		"?_pragma=foreign_keys(1)&_time_format=sqlite",
	} {
		path := filepath.Join(t.TempDir(), "depsilo.db") + query
		if _, err := Open("sqlite", path); err == nil || !strings.Contains(err.Error(), "_time_format") {
			t.Errorf("Open with %s error = %v, want a refusal naming _time_format", query, err)
		}
	}
}
