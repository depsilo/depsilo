package db

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"strings"

	"gorm.io/gorm"
)

// errImmediateTransactionOwned refuses a Commit or Rollback issued from inside
// fn: ImmediateTransaction ends the transaction itself.
var errImmediateTransactionOwned = errors.New("an immediate transaction is committed or rolled back by ImmediateTransaction")

// ImmediateTransaction runs fn in a transaction that takes SQLite's write lock
// when it begins. Use it for work that reads and then writes.
//
// A deferred transaction, which GORM's Transaction begins, cannot wait for the
// write lock once it has read: SQLite does not call the busy handler when it
// upgrades a read transaction, so while another connection is writing, the
// first write fails at once with SQLITE_BUSY, and after another connection
// committed it fails with SQLITE_BUSY_SNAPSHOT. BEGIN IMMEDIATE takes the lock
// before the first read, so busy_timeout waits for other writers, and no other
// writer can commit between this transaction's reads and its writes.
//
// The transaction holds the write lock until it ends, so fn should not do slow
// work that needs no lock. Inside an existing transaction, fn runs in a
// savepoint of it, and that transaction decides the locking. A cancelled ctx
// rolls the transaction back, as it does for a database/sql transaction.
func ImmediateTransaction(ctx context.Context, database *gorm.DB, fn func(tx *gorm.DB) error) (err error) {
	if database == nil {
		return errors.New("database is nil")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if committer, ok := database.Statement.ConnPool.(gorm.TxCommitter); ok && committer != nil {
		return database.WithContext(ctx).Transaction(fn)
	}
	sqlDatabase, err := database.DB()
	if err != nil {
		return fmt.Errorf("access database pool: %w", err)
	}
	connection, err := sqlDatabase.Conn(ctx)
	if err != nil {
		return fmt.Errorf("pin database connection: %w", err)
	}
	if _, err := connection.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		_ = connection.Close()
		return fmt.Errorf("begin immediate transaction: %w", err)
	}
	committed := false
	defer func() {
		// fn failed or panicked, ctx ended, or COMMIT failed.
		if !committed {
			if releaseErr := rollbackImmediate(connection); releaseErr != nil {
				err = errors.Join(err, releaseErr)
			}
		}
	}()

	session := database.Session(&gorm.Session{Context: ctx, NewDB: true})
	session.Statement.ConnPool = &immediateConn{conn: connection}
	if err = fn(session); err != nil {
		return err
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	if _, err = connection.ExecContext(context.Background(), "COMMIT"); err != nil {
		return fmt.Errorf("commit immediate transaction: %w", err)
	}
	committed = true
	return connection.Close()
}

// rollbackImmediate ends the transaction and returns the connection to the
// pool. SQLite may already have rolled the transaction back itself after an
// error. When ROLLBACK fails otherwise, the connection may still hold the
// write lock, so it is discarded rather than returned to the pool.
func rollbackImmediate(connection *sql.Conn) error {
	_, err := connection.ExecContext(context.Background(), "ROLLBACK")
	if err != nil && !strings.Contains(err.Error(), "no transaction is active") {
		_ = connection.Raw(func(any) error { return driver.ErrBadConn })
		return fmt.Errorf("roll back immediate transaction: %w", err)
	}
	return connection.Close()
}

// immediateConn is the pinned connection of an ImmediateTransaction. To GORM
// it is an open transaction: it can commit but not begin, like *sql.Tx. So
// Create and Delete run in it instead of beginning their own transaction, and
// a nested Transaction uses a savepoint. It is a pointer type because GORM's
// Commit and Rollback check the committer with reflect's IsNil.
type immediateConn struct{ conn *sql.Conn }

func (c *immediateConn) PrepareContext(ctx context.Context, query string) (*sql.Stmt, error) {
	return c.conn.PrepareContext(ctx, query)
}

func (c *immediateConn) ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error) {
	return c.conn.ExecContext(ctx, query, args...)
}

func (c *immediateConn) QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error) {
	return c.conn.QueryContext(ctx, query, args...)
}

func (c *immediateConn) QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row {
	return c.conn.QueryRowContext(ctx, query, args...)
}

func (*immediateConn) Commit() error { return errImmediateTransactionOwned }

func (*immediateConn) Rollback() error { return errImmediateTransactionOwned }
