package db

import (
	"context"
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

// sqliteConnectionDSN carries connection-scoped pragmas in the DSN so the
// driver applies them to every database/sql connection, not only the first
// connection used by an explicit PRAGMA statement.
func sqliteConnectionDSN(dsn string) string {
	pragmas := []string{
		"busy_timeout(5000)",
		"synchronous(NORMAL)",
	}
	separator := "?"
	if strings.HasSuffix(dsn, "?") || strings.HasSuffix(dsn, "&") {
		separator = ""
	} else if strings.Contains(dsn, "?") {
		separator = "&"
	}
	encoded := make([]string, 0, len(pragmas))
	for _, pragma := range pragmas {
		encoded = append(encoded, "_pragma="+url.QueryEscape(pragma))
	}
	return dsn + separator + strings.Join(encoded, "&")
}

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
const CurrentSchemaVersion = 19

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
	{version: 1, name: "baseline", apply: migrateBaselineSchema},
	{version: 2, name: "user credential version", apply: migrateUserCredentialVersion},
	{version: 3, name: "package policy and identity dialects", apply: migratePackageRuleDialects},
	{version: 4, name: "request diagnostics", apply: migrateRequestDiagnostics},
	{version: 5, name: "measured origin traffic", apply: migrateOriginTraffic},
	{version: 6, name: "freeze snapshots", apply: migrateSnapshots},
	{version: 7, name: "siem audit exporters", apply: migrateAuditExporters},
	{version: 8, name: "tamper-evident audit chain", apply: migrateAuditChain},
	{version: 9, name: "docker image observations", apply: migrateDockerObservations},
	{version: 10, name: "cascade upstream egress", apply: migrateCascadeUpstreamEgress},
	{version: 11, name: "lifetime dependency usage", apply: migrateDependencyUsage},
	{version: 12, name: "external login identities and sessions", apply: migrateExternalIdentities},
	{version: 13, name: "durable dependency distribution catalog", apply: migrateDistributionCatalog},
	{version: 14, name: "signed dependency transfer provenance", apply: migrateDistributionProvenance},
	{version: 15, name: "vulnerability detail revision", apply: migrateVulnerabilityDetailRevision},
	{version: 16, name: "distribution export usage ledger", apply: migrateDistributionExportUsage},
	{version: 17, name: "access log archive", apply: migrateAccessLogArchive},
	{version: 18, name: "distribution serving view", apply: migrateDistributionServing},
	{version: 19, name: "retire license, trial and export allowance", apply: migrateRetireEntitlement},
}

// AutoMigrate applies each numbered schema migration exactly once. Databases
// created before the migration ledger are treated as version zero, so the
// baseline migration remains an idempotent upgrade path for existing installs.
// A database written by a newer binary is rejected to prevent a downgrade from
// silently mutating a schema it does not understand.
func AutoMigrate(database *gorm.DB) error {
	// Only a truly empty SQLite database has complete lifetime coverage. A
	// pre-ledger legacy database or interrupted migration is historical unknown.
	var existingTables int64
	if err := database.Raw("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").Scan(&existingTables).Error; err != nil {
		return fmt.Errorf("inspect initial database: %w", err)
	}
	if err := database.AutoMigrate(&schemaMigrationRecord{}); err != nil {
		return fmt.Errorf("create schema migration ledger: %w", err)
	}

	var current int
	if err := database.Model(&schemaMigrationRecord{}).
		Select("COALESCE(MAX(version), 0)").
		Scan(&current).Error; err != nil {
		return fmt.Errorf("read database schema version: %w", err)
	}
	if current > CurrentSchemaVersion {
		return fmt.Errorf(
			"database schema version %d is newer than this binary supports (%d); upgrade Depsilo instead of downgrading the database",
			current,
			CurrentSchemaVersion,
		)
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

	// These checks are deliberately repeatable. Besides upgrading old schemas,
	// they repair interrupted index swaps and rows left partially backfilled by
	// older binaries. Keeping them outside the one-shot ledger means a later
	// startup can heal that drift without pretending a new schema version exists.
	if err := ensureCurrentSchemaInvariants(database); err != nil {
		return err
	}
	if existingTables == 0 {
		return writeDependencyUsageRecord(database, dependencyUsageRecord{DependencyUsage: DependencyUsage{State: DependencyNeverUsed}})
	}
	return nil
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

func ensureCurrentSchemaInvariants(database *gorm.DB) error {
	if err := ensureSchemaV1Invariants(database); err != nil {
		return err
	}
	if err := ensureSchemaV2Invariants(database); err != nil {
		return err
	}
	if err := ensureSchemaV3Invariants(database); err != nil {
		return err
	}
	if err := ensureSchemaV4Invariants(database); err != nil {
		return err
	}
	return ensureSchemaV5Invariants(database)
}
