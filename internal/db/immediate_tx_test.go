package db

import (
	"context"
	"errors"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"gorm.io/gorm"
)

// openCounterDatabase opens a file database holding one counter row and
// returns its path, so a test can look at it through a second handle.
func openCounterDatabase(t *testing.T) (*gorm.DB, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "depsilo.db")
	database, err := Open("sqlite", path)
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
	return database, path
}

// addToCounter reads the counter and then writes it: the read-then-write shape
// that a deferred transaction cannot complete while another connection writes.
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

func TestImmediateTransactionWaitsForAnotherWriter(t *testing.T) {
	database, _ := openCounterDatabase(t)
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	holder, err := sqlDB.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Close()
	if _, err := holder.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
		t.Fatal(err)
	}
	if _, err := holder.ExecContext(context.Background(), "UPDATE control_plane_states SET value = '1' WHERE key = 'counter'"); err != nil {
		t.Fatal(err)
	}

	// The failure this helper exists for: a deferred transaction that has read
	// fails at once instead of waiting out busy_timeout.
	started := time.Now()
	err = database.Transaction(func(tx *gorm.DB) error { return addToCounter(tx, 100) })
	if !IsSQLiteBusy(err) || time.Since(started) > time.Second {
		t.Fatalf("deferred read-then-write while another connection writes = %v after %v, want SQLITE_BUSY at once", err, time.Since(started))
	}

	done := make(chan error, 1)
	go func() {
		done <- ImmediateTransaction(context.Background(), database, func(tx *gorm.DB) error { return addToCounter(tx, 10) })
	}()
	select {
	case err := <-done:
		t.Fatalf("immediate transaction finished while another connection held the lock: %v", err)
	case <-time.After(300 * time.Millisecond):
	}
	if _, err := holder.ExecContext(context.Background(), "COMMIT"); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatalf("immediate transaction after the lock was released: %v", err)
	}
	// It read the other writer's committed value, not an older snapshot.
	if got := counterValue(t, database); got != "11" {
		t.Fatalf("counter = %s, want 11", got)
	}
}

// A failed, panicking or cancelled transaction rolls back and hands its
// connection back to the pool outside any transaction: with one connection, a
// later write on the root handle still commits.
func TestImmediateTransactionRollsBackAndReleasesTheConnection(t *testing.T) {
	errStop := errors.New("stop")
	for name, run := range map[string]func(*gorm.DB) error{
		"error": func(database *gorm.DB) error {
			return ImmediateTransaction(context.Background(), database, func(tx *gorm.DB) error {
				if err := addToCounter(tx, 5); err != nil {
					return err
				}
				return errStop
			})
		},
		"panic": func(database *gorm.DB) (err error) {
			defer func() {
				if recover() != nil {
					err = errStop
				}
			}()
			return ImmediateTransaction(context.Background(), database, func(tx *gorm.DB) error {
				if err := addToCounter(tx, 5); err != nil {
					return err
				}
				panic("stop")
			})
		},
		"cancelled context": func(database *gorm.DB) error {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			err := ImmediateTransaction(ctx, database, func(tx *gorm.DB) error {
				err := addToCounter(tx, 5)
				cancel()
				return err
			})
			if errors.Is(err, context.Canceled) {
				return errStop
			}
			return err
		},
		"commit from inside": func(database *gorm.DB) error {
			err := ImmediateTransaction(context.Background(), database, func(tx *gorm.DB) error {
				if err := addToCounter(tx, 5); err != nil {
					return err
				}
				return tx.Commit().Error
			})
			if errors.Is(err, errImmediateTransactionOwned) {
				return errStop
			}
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			database, path := openCounterDatabase(t)
			sqlDB, err := database.DB()
			if err != nil {
				t.Fatal(err)
			}
			sqlDB.SetMaxOpenConns(1)
			if err := run(database); !errors.Is(err, errStop) {
				t.Fatalf("transaction error = %v, want it stopped", err)
			}
			if got := counterValue(t, database); got != "0" {
				t.Fatalf("counter after the rolled-back transaction = %s, want 0", got)
			}
			if err := database.Model(&ControlPlaneState{}).Where("key = ?", "counter").Update("value", "7").Error; err != nil {
				t.Fatal(err)
			}
			reader, err := Open("sqlite", path)
			if err != nil {
				t.Fatal(err)
			}
			readerDB, err := reader.DB()
			if err != nil {
				t.Fatal(err)
			}
			defer readerDB.Close()
			if got := counterValue(t, reader); got != "7" {
				t.Fatalf("a second handle sees counter = %s, want the committed 7", got)
			}
		})
	}
}

// Inside an existing transaction the work runs in a savepoint: its failure
// undoes only its own writes, and the outer transaction commits the rest.
func TestImmediateTransactionNestsInAnExistingTransaction(t *testing.T) {
	database, _ := openCounterDatabase(t)
	errInner := errors.New("inner")
	err := database.Transaction(func(tx *gorm.DB) error {
		if err := addToCounter(tx, 1); err != nil {
			return err
		}
		if err := ImmediateTransaction(context.Background(), tx, func(inner *gorm.DB) error {
			if err := addToCounter(inner, 10); err != nil {
				return err
			}
			return errInner
		}); !errors.Is(err, errInner) {
			t.Errorf("nested error = %v, want %v", err, errInner)
		}
		return ImmediateTransaction(context.Background(), tx, func(inner *gorm.DB) error {
			return addToCounter(inner, 100)
		})
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := counterValue(t, database); got != "101" {
		t.Fatalf("counter = %s, want 101", got)
	}
}
