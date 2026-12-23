// Package db owns the SQLite schema: the models, the migrations, and how the
// database is opened. A write transaction begins IMMEDIATE, so keep each to
// database work; a transaction that only reads begins with ReadOnlyTx.
package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/glebarez/sqlite"
	"go.uber.org/zap"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

const sqliteMaxOpenConnections = 4

// sqliteConnectionDSN carries connection-scoped options in the DSN so the
// driver applies them to every database/sql connection, not only the first
// connection used by an explicit PRAGMA statement.
//
// _txlock=immediate begins every transaction that is not read-only with BEGIN
// IMMEDIATE, which takes the write lock before the transaction's first read.
// A deferred transaction that has read cannot wait for that lock: SQLite does
// not call the busy handler when it upgrades a read transaction, so its first
// write fails at once with SQLITE_BUSY while another connection writes, or
// with SQLITE_BUSY_SNAPSHOT after another connection committed. Beginning
// IMMEDIATE lets busy_timeout queue writers, and nothing can commit between a
// transaction's reads and its writes. A read-only transaction (ReadOnlyTx)
// still begins deferred and takes no write lock.
func sqliteConnectionDSN(dsn string) string {
	options := []string{"_txlock=immediate"}
	for _, pragma := range []string{"busy_timeout(5000)", "synchronous(NORMAL)"} {
		options = append(options, "_pragma="+url.QueryEscape(pragma))
	}
	separator := "?"
	if strings.HasSuffix(dsn, "?") || strings.HasSuffix(dsn, "&") {
		separator = ""
	} else if strings.Contains(dsn, "?") {
		separator = "&"
	}
	return dsn + separator + strings.Join(options, "&")
}

// validateSQLiteTransactionLock refuses a DSN that keeps write transactions
// from beginning IMMEDIATE, which the database layer relies on: one that
// chooses another lock mode (the driver uses the first _txlock), or one with
// _time_format, after which the driver reads no further option, _txlock
// included, wherever it stands. The driver's only _time_format, sqlite, is
// its default, so removing the option changes nothing else.
func validateSQLiteTransactionLock(dsn string) error {
	queryStart := strings.IndexByte(dsn, '?')
	if queryStart < 0 {
		return nil
	}
	query, err := url.ParseQuery(dsn[queryStart+1:])
	if err != nil {
		return nil
	}
	for _, mode := range query["_txlock"] {
		if !strings.EqualFold(mode, "immediate") {
			return fmt.Errorf("database DSN sets _txlock=%s; Depsilo begins every write transaction IMMEDIATE, so remove the option", mode)
		}
	}
	if query.Has("_time_format") {
		return errors.New("database DSN sets _time_format, which makes the SQLite driver ignore _txlock; Depsilo begins every write transaction IMMEDIATE, so remove the option (its sqlite format is the default)")
	}
	return nil
}

// ReadOnlyTx is the option for a transaction that only reads, such as a
// consistent snapshot across several queries. It begins deferred and takes no
// write lock; any other transaction begins IMMEDIATE and would hold back every
// writer for as long as the reads take.
func ReadOnlyTx() *sql.TxOptions { return &sql.TxOptions{ReadOnly: true} }

func sqliteConnectionLimit(dsn string) int {
	normalized := strings.ToLower(dsn)
	if strings.HasPrefix(normalized, ":memory:") ||
		strings.HasPrefix(normalized, "file::memory:") {
		return 1
	}
	if queryStart := strings.IndexByte(dsn, '?'); queryStart >= 0 {
		query, err := url.ParseQuery(dsn[queryStart+1:])
		if err == nil && strings.EqualFold(query.Get("mode"), "memory") {
			return 1
		}
	}
	return sqliteMaxOpenConnections
}

// sqliteDatabaseDirectory returns the directory that holds the database file
// a DSN names, or "" when the DSN names no local file. Options are not part of
// the path: a plain path ends at the first "?", and a "file:" URI carries its
// path in front of the query. These are the forms internal/backup's
// sqliteFilePath reads, so the directory created here is the one a backup or
// restore later looks in.
func sqliteDatabaseDirectory(dsn string) string {
	dsn = strings.TrimSpace(dsn)
	// The connection limit is 1 exactly for the in-memory forms.
	if dsn == "" || sqliteConnectionLimit(dsn) == 1 {
		return ""
	}
	path := dsn
	if strings.HasPrefix(dsn, "file:") {
		parsed, err := url.Parse(dsn)
		if err != nil || parsed.Host != "" && parsed.Host != "localhost" {
			return ""
		}
		switch {
		case parsed.Path != "":
			path = parsed.Path
		case parsed.Opaque != "":
			path = parsed.Opaque
		default:
			return ""
		}
	} else if index := strings.IndexByte(path, '?'); index >= 0 {
		path = path[:index]
	}
	return filepath.Dir(filepath.FromSlash(path))
}

// newQueryLogger reports failed and slow statements, like GORM's default
// logger at warn level, with two differences. A lookup that finds no row is an
// ordinary outcome that callers handle (a first start performs a dozen of
// them), so ErrRecordNotFound is not logged. Output carries no ANSI colour
// codes, because it usually lands in a file or a log collector. A logged
// statement shows placeholders instead of its values, because values include
// password hashes, token digests and other credentials.
func newQueryLogger() logger.Interface {
	return warnCappedLogger{logger.New(log.New(os.Stdout, "\r\n", log.LstdFlags), logger.Config{
		SlowThreshold:             200 * time.Millisecond,
		LogLevel:                  logger.Warn,
		IgnoreRecordNotFoundError: true,
		ParameterizedQueries:      true,
		Colorful:                  false,
	})}
}

// warnCappedLogger refuses to be raised above warn level. The SQLite driver's
// migrator calls DB.Debug() while it reads index lists, which would otherwise
// print an info-level SQL trace for those statements on every start.
type warnCappedLogger struct {
	logger.Interface
}

func (l warnCappedLogger) LogMode(level logger.LogLevel) logger.Interface {
	if level > logger.Warn {
		level = logger.Warn
	}
	return warnCappedLogger{l.Interface.LogMode(level)}
}

// ParamsFilter forwards to the wrapped logger, which drops statement values.
// GORM finds the filter by type assertion on the logger it holds, so the
// wrapper must carry the method itself.
func (l warnCappedLogger) ParamsFilter(ctx context.Context, sql string, params ...interface{}) (string, []interface{}) {
	if filter, ok := l.Interface.(gorm.ParamsFilter); ok {
		return filter.ParamsFilter(ctx, sql, params...)
	}
	return sql, nil
}

func Open(driver, dsn string) (*gorm.DB, error) {
	var dialector gorm.Dialector

	switch driver {
	case "sqlite":
		// Ensure parent directory exists
		if err := validateSQLiteTransactionLock(dsn); err != nil {
			return nil, err
		}
		if dir := sqliteDatabaseDirectory(dsn); dir != "" && dir != "." {
			if err := os.MkdirAll(dir, 0755); err != nil {
				return nil, fmt.Errorf("create database directory: %w", err)
			}
		}
		dialector = sqlite.Open(sqliteConnectionDSN(dsn))
	default:
		return nil, fmt.Errorf("unsupported database driver: %s", driver)
	}

	// All timestamps go into the DB in UTC. The display layer (frontend
	// formatTime) converts to local time on render. This avoids SQLite's
	// lexicographic string comparison silently mis-ranking rows whose
	// stored zone-suffix differs from the query parameter's zone — the
	// root cause of the audit-log filter returning empty.
	db, err := gorm.Open(dialector, &gorm.Config{
		Logger:  newQueryLogger(),
		NowFunc: func() time.Time { return time.Now().UTC() },
	})
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}

	// SQLite tuning for write throughput.
	//
	//   journal_mode=WAL  → readers don't block writers; writers don't block readers
	//   synchronous=NORMAL → don't fsync on every commit (the WAL itself is durable
	//                        across crashes; only os-level crash within ~1s can lose
	//                        the most recent transactions). The default FULL adds a
	//                        5-50ms fsync to every UPDATE and shows up as massive
	//                        latency under concurrent cache-hit fanout (e.g. pip
	//                        installing a tree of 10+ packages in parallel hitting
	//                        the cache_entries hit_count UPDATE).
	//   busy_timeout=5000 → if a write still locks, wait up to 5s before failing
	//                        rather than instant ERR_BUSY (matters when AccessLog
	//                        goroutines and admin queries compete for the writer).
	if driver == "sqlite" {
		sqlDatabase, err := db.DB()
		if err != nil {
			return nil, fmt.Errorf("access sqlite connection pool: %w", err)
		}
		// Four connections preserve WAL read concurrency while bounding the
		// number of writers entering SQLite's busy handler. Separate SQLite
		// connections otherwise receive separate in-memory databases, so keep
		// tests and ephemeral callers on one shared view.
		maxConnections := sqliteConnectionLimit(dsn)
		sqlDatabase.SetMaxOpenConns(maxConnections)
		sqlDatabase.SetMaxIdleConns(maxConnections)

		if err := db.Exec("PRAGMA journal_mode=WAL").Error; err != nil {
			return nil, fmt.Errorf("set WAL mode: %w", err)
		}
		if err := db.Exec("PRAGMA synchronous=NORMAL").Error; err != nil {
			return nil, fmt.Errorf("set synchronous mode: %w", err)
		}
		if err := db.Exec("PRAGMA busy_timeout=5000").Error; err != nil {
			return nil, fmt.Errorf("set busy_timeout: %w", err)
		}
	}

	return db, nil
}

// CurrentSchemaVersion is the newest database schema understood by this
// binary. Every schema-changing release must add a numbered migration rather
// than relying on GORM to infer an upgrade from the latest model definitions.
const CurrentSchemaVersion = 20

type schemaMigrationRecord struct {
	Version   int       `gorm:"primaryKey;autoIncrement:false"`
	Name      string    `gorm:"size:128;not null"`
	AppliedAt time.Time `gorm:"not null"`
}

func (schemaMigrationRecord) TableName() string { return "schema_migrations" }

type schemaMigration struct {
	version int
	name    string
	apply   func(*gorm.DB) error
}

var schemaMigrations = []schemaMigration{
	{version: baselineVersion, name: baselineName, apply: migrateBaseline},
}

// ErrPreBaselineDatabase marks a database created before the schema baseline:
// the earlier migrations were squashed into it while Depsilo had no users to
// migrate, so no release from the baseline on can upgrade it.
var ErrPreBaselineDatabase = errors.New("database created before the current schema baseline")

// preBaselineDatabaseError names the refused file and the guide section that
// explains the way forward.
type preBaselineDatabaseError struct{ path string }

func (e preBaselineDatabaseError) Error() string {
	database := "this database"
	if e.path != "" {
		database = "the database at " + e.path
	}
	return database + " was created by a Depsilo release or development build before the current schema baseline, and its upgrade path was removed; " +
		"start from an empty state directory, as the Upgrade section of the deployment guide describes: docs/deployment.md#upgrade"
}

func (e preBaselineDatabaseError) Unwrap() error { return ErrPreBaselineDatabase }

// NewerSchemaError refuses a database that a newer binary migrated.
type NewerSchemaError struct {
	Recorded int
}

func (e *NewerSchemaError) Error() string {
	return fmt.Sprintf("database schema version %d is newer than this binary supports (%d); upgrade Depsilo instead of downgrading the database",
		e.Recorded, CurrentSchemaVersion)
}

// databaseFile names the file behind database, or returns "" for an
// in-memory database and when SQLite cannot say.
func databaseFile(database *gorm.DB) string {
	var attached []struct {
		Name string
		File string
	}
	if err := database.Raw("PRAGMA database_list").Scan(&attached).Error; err != nil {
		return ""
	}
	for _, entry := range attached {
		if entry.Name == "main" {
			return entry.File
		}
	}
	return ""
}

// AutoMigrate applies each numbered schema migration exactly once, starting
// with the baseline on a new database. A database created before the baseline,
// or written by a newer binary, is refused instead of being changed.
func AutoMigrate(database *gorm.DB) error {
	current, err := CheckSchemaVersion(database)
	if err != nil {
		return err
	}
	if err := database.AutoMigrate(&schemaMigrationRecord{}); err != nil {
		return fmt.Errorf("create schema migration ledger: %w", err)
	}

	for _, migration := range schemaMigrations {
		if migration.version <= current {
			continue
		}
		zap.L().Info("running database migration",
			zap.Int("from_version", current),
			zap.Int("to_version", migration.version),
			zap.String("name", migration.name),
		)
		if err := applySchemaMigration(database, migration, time.Now().UTC()); err != nil {
			return fmt.Errorf("apply database migration %d (%s): %w", migration.version, migration.name, err)
		}
		current = migration.version
	}
	return nil
}

// CheckSchemaVersion reports the schema version recorded in database without
// creating or changing anything, and refuses a database this binary cannot
// migrate: one created before the schema baseline (ErrPreBaselineDatabase)
// and one a newer binary migrated (*NewerSchemaError). A database without any
// table reports zero, the version of a new database; an older version from
// the baseline on is what the next AutoMigrate upgrades.
func CheckSchemaVersion(database *gorm.DB) (int, error) {
	current, err := RecordedSchemaVersion(database)
	if err != nil {
		return 0, err
	}
	if current == 0 {
		var existingTables int64
		if err := database.Raw("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> ?", schemaMigrationRecord{}.TableName()).Scan(&existingTables).Error; err != nil {
			return 0, fmt.Errorf("inspect initial database: %w", err)
		}
		if existingTables > 0 {
			return 0, preBaselineDatabaseError{path: databaseFile(database)}
		}
	}
	if current > CurrentSchemaVersion {
		return current, &NewerSchemaError{Recorded: current}
	}
	return current, nil
}

// RecordedSchemaVersion reports the newest migration recorded in the
// database's ledger without creating or changing anything. A database that has
// no ledger yet reports zero, the version AutoMigrate assigns to it. Offline
// commands use it to refuse a database this binary would first have to
// migrate, or one written by a newer binary.
func RecordedSchemaVersion(database *gorm.DB) (int, error) {
	var ledgers int64
	if err := database.Raw("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?", schemaMigrationRecord{}.TableName()).Scan(&ledgers).Error; err != nil {
		return 0, fmt.Errorf("inspect schema migration ledger: %w", err)
	}
	if ledgers == 0 {
		return 0, nil
	}
	var current int
	if err := database.Model(&schemaMigrationRecord{}).
		Select("COALESCE(MAX(version), 0)").
		Scan(&current).Error; err != nil {
		return 0, fmt.Errorf("read database schema version: %w", err)
	}
	if current == 0 {
		return 0, nil
	}
	var baseline schemaMigrationRecord
	if err := database.Where("version = ?", baselineVersion).Limit(1).Find(&baseline).Error; err != nil {
		return 0, fmt.Errorf("read database schema baseline: %w", err)
	}
	if baseline.Version != baselineVersion || baseline.Name != baselineName {
		return 0, preBaselineDatabaseError{path: databaseFile(database)}
	}
	return current, nil
}

func applySchemaMigration(database *gorm.DB, migration schemaMigration, appliedAt time.Time) error {
	return database.Transaction(func(tx *gorm.DB) error {
		if err := migration.apply(tx); err != nil {
			return err
		}
		record := schemaMigrationRecord{
			Version:   migration.version,
			Name:      migration.name,
			AppliedAt: appliedAt,
		}
		if err := tx.Create(&record).Error; err != nil {
			return fmt.Errorf("record database migration %d: %w", migration.version, err)
		}
		return nil
	})
}
