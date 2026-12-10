package db

import (
	"errors"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
)

func openTestDatabase(t *testing.T) *gorm.DB {
	t.Helper()
	database, err := Open("sqlite", filepath.Join(t.TempDir(), "depsilo.db"))
	if err != nil {
		t.Fatalf("open SQLite database: %v", err)
	}
	sqlDB, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	return database
}

func TestApplySchemaMigrationRollsBackSchemaAndLedgerTogether(t *testing.T) {
	database := openTestDatabase(t)
	if err := database.AutoMigrate(&schemaMigrationRecord{}); err != nil {
		t.Fatalf("create migration ledger: %v", err)
	}
	wantErr := errors.New("forced migration failure")
	migration := schemaMigration{
		version: 99,
		name:    "rollback-probe",
		apply: func(tx *gorm.DB) error {
			if err := tx.Exec("CREATE TABLE migration_rollback_probe (id INTEGER PRIMARY KEY)").Error; err != nil {
				return err
			}
			return wantErr
		},
	}

	err := applySchemaMigration(database, migration, time.Now().UTC())
	if !errors.Is(err, wantErr) {
		t.Fatalf("applySchemaMigration error = %v, want %v", err, wantErr)
	}
	if database.Migrator().HasTable("migration_rollback_probe") {
		t.Fatal("failed migration left its probe table behind")
	}
	var records int64
	if err := database.Model(&schemaMigrationRecord{}).Where("version = ?", migration.version).Count(&records).Error; err != nil {
		t.Fatalf("count migration records: %v", err)
	}
	if records != 0 {
		t.Fatalf("failed migration recorded %d ledger rows, want 0", records)
	}
}

func TestAutoMigrateCreatesTheBaselineOnceWithItsInitialRecords(t *testing.T) {
	database := openTestDatabase(t)
	for range 2 {
		if err := AutoMigrate(database); err != nil {
			t.Fatalf("AutoMigrate: %v", err)
		}
	}
	var records []schemaMigrationRecord
	if err := database.Order("version ASC").Find(&records).Error; err != nil {
		t.Fatalf("read schema migration records: %v", err)
	}
	if len(records) != 1 || records[0].Version != baselineVersion || records[0].Name != baselineName {
		t.Fatalf("schema migration records = %#v", records)
	}
	var coverage ControlPlaneState
	if err := database.First(&coverage, "key = ?", OriginTrafficCoverageKey).Error; err != nil {
		t.Fatalf("origin traffic coverage: %v", err)
	}
	if _, err := time.Parse(time.RFC3339, coverage.Value); err != nil {
		t.Fatalf("origin traffic coverage = %q: %v", coverage.Value, err)
	}
}

func TestAutoMigrateRefusesDatabasesFromBeforeTheBaseline(t *testing.T) {
	for name, seed := range map[string]func(*gorm.DB) error{
		"pre-ledger tables": func(database *gorm.DB) error {
			return database.Exec("CREATE TABLE cache_entries (id INTEGER PRIMARY KEY)").Error
		},
		"earlier numbered ledger": func(database *gorm.DB) error {
			if err := database.AutoMigrate(&schemaMigrationRecord{}); err != nil {
				return err
			}
			// The last release before the baseline recorded migrations 1-19.
			for version, name := range map[int]string{1: "baseline", 2: "user credential version", 19: "free self-hosted product"} {
				if err := database.Create(&schemaMigrationRecord{Version: version, Name: name, AppliedAt: time.Now().UTC()}).Error; err != nil {
					return err
				}
			}
			return nil
		},
		"development build before 0.16.0": func(database *gorm.DB) error {
			if err := database.AutoMigrate(&schemaMigrationRecord{}); err != nil {
				return err
			}
			// Unreleased builds recorded the baseline's number under an
			// earlier name, with tables that differ from this baseline.
			return database.Create(&schemaMigrationRecord{Version: baselineVersion, Name: "baseline 2026-12", AppliedAt: time.Now().UTC()}).Error
		},
	} {
		t.Run(name, func(t *testing.T) {
			database := openTestDatabase(t)
			if err := seed(database); err != nil {
				t.Fatal(err)
			}
			hadLedger := database.Migrator().HasTable(&schemaMigrationRecord{})
			err := AutoMigrate(database)
			if !errors.Is(err, ErrPreBaselineDatabase) {
				t.Fatalf("AutoMigrate error = %v, want the pre-baseline refusal", err)
			}
			// The operator learns which file to move aside and where the
			// way forward is described.
			for _, want := range []string{"the database at ", string(filepath.Separator) + "depsilo.db was created by a Depsilo release or development build before the current schema baseline",
				"start from an empty state directory", "docs/deployment.md#upgrade"} {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("error %q does not contain %q", err, want)
				}
			}
			if database.Migrator().HasTable("users") {
				t.Fatal("a refused database received the baseline schema")
			}
			if !hadLedger && database.Migrator().HasTable(&schemaMigrationRecord{}) {
				t.Fatal("a refused database received a migration ledger")
			}
			if _, checkErr := CheckSchemaVersion(database); !errors.Is(checkErr, ErrPreBaselineDatabase) {
				t.Fatalf("CheckSchemaVersion error = %v, want the pre-baseline refusal", checkErr)
			}
		})
	}
}

func TestCheckSchemaVersionAcceptsNewAndBaselineDatabases(t *testing.T) {
	database := openTestDatabase(t)
	if version, err := CheckSchemaVersion(database); err != nil || version != 0 {
		t.Fatalf("CheckSchemaVersion on an empty database = %d, %v; want 0, nil", version, err)
	}
	if database.Migrator().HasTable(&schemaMigrationRecord{}) {
		t.Fatal("checking the schema version created the migration ledger")
	}
	if err := AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	if version, err := CheckSchemaVersion(database); err != nil || version != CurrentSchemaVersion {
		t.Fatalf("CheckSchemaVersion after AutoMigrate = %d, %v; want %d, nil", version, err, CurrentSchemaVersion)
	}
}

func TestAutoMigrateRejectsDatabaseFromNewerBinary(t *testing.T) {
	database := openTestDatabase(t)
	if err := AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	newer := schemaMigrationRecord{Version: CurrentSchemaVersion + 1, Name: "future", AppliedAt: time.Now().UTC()}
	if err := database.Create(&newer).Error; err != nil {
		t.Fatalf("seed future schema version: %v", err)
	}
	err := AutoMigrate(database)
	if err == nil || !strings.Contains(err.Error(), "newer than this binary supports") {
		t.Fatalf("AutoMigrate error = %v, want actionable downgrade refusal", err)
	}
	var newerErr *NewerSchemaError
	if !errors.As(err, &newerErr) || newerErr.Recorded != CurrentSchemaVersion+1 {
		t.Fatalf("AutoMigrate error = %#v, want a NewerSchemaError for version %d", err, CurrentSchemaVersion+1)
	}
}

func TestRecordedSchemaVersionReadsTheLedgerWithoutCreatingIt(t *testing.T) {
	database := openTestDatabase(t)

	version, err := RecordedSchemaVersion(database)
	if err != nil || version != 0 {
		t.Fatalf("RecordedSchemaVersion on an empty database = %d, %v; want 0, nil", version, err)
	}
	if database.Migrator().HasTable(&schemaMigrationRecord{}) {
		t.Fatal("reading the schema version created the migration ledger")
	}
	if err := AutoMigrate(database); err != nil {
		t.Fatalf("AutoMigrate: %v", err)
	}
	version, err = RecordedSchemaVersion(database)
	if err != nil || version != CurrentSchemaVersion {
		t.Fatalf("RecordedSchemaVersion after AutoMigrate = %d, %v; want %d, nil", version, err, CurrentSchemaVersion)
	}
}

// The frozen baseline must describe exactly what the domain models declare, so
// a model field without a numbered migration fails here.
func TestBaselineMatchesDomainModels(t *testing.T) {
	migrated := openTestDatabase(t)
	if err := AutoMigrate(migrated); err != nil {
		t.Fatalf("apply migrations: %v", err)
	}
	domain := openTestDatabase(t)
	if err := domain.AutoMigrate(currentSchemaModelsForTest()...); err != nil {
		t.Fatalf("create schema from domain models: %v", err)
	}
	if got, want := schemaSnapshot(t, migrated), schemaSnapshot(t, domain); got != want {
		t.Fatalf("migrations differ from the domain models\nmigrated:\n%s\ndomain:\n%s", got, want)
	}
}

func TestSchemaMigrationSequenceIsContiguous(t *testing.T) {
	if len(schemaMigrations) != CurrentSchemaVersion-baselineVersion+1 {
		t.Fatalf("migration count = %d, baseline %d, current version = %d", len(schemaMigrations), baselineVersion, CurrentSchemaVersion)
	}
	for index, migration := range schemaMigrations {
		if migration.version != baselineVersion+index || migration.name == "" || migration.apply == nil {
			t.Fatalf("migration %d is incomplete or out of order: %+v", index, migration)
		}
	}
}

// The releases before the baseline recorded migrations up to 19 and refuse
// only a version above their own; numbering the baseline below 20 would let
// one of them apply its migrations to a baseline database.
func TestBaselineVersionFollowsTheReplacedMigrations(t *testing.T) {
	if baselineVersion <= 19 {
		t.Fatalf("baseline version = %d, want above 19", baselineVersion)
	}
}

// schemaSnapshot lists every table and index outside the ledger, ignoring the
// identifier quoting style SQLite may serialize differently.
func schemaSnapshot(t *testing.T, database *gorm.DB) string {
	t.Helper()
	type schemaObject struct {
		Type      string
		Name      string
		TableName string `gorm:"column:tbl_name"`
		SQL       string
	}
	var objects []schemaObject
	if err := database.Raw(`
		SELECT type, name, tbl_name, COALESCE(sql, '') AS sql
		FROM sqlite_master
		WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%' AND tbl_name <> 'schema_migrations'`).Scan(&objects).Error; err != nil {
		t.Fatalf("read SQLite schema: %v", err)
	}
	unquote := strings.NewReplacer("`", "", `"`, "")
	lines := make([]string, 0, len(objects))
	for _, object := range objects {
		sql := strings.ReplaceAll(unquote.Replace(strings.Join(strings.Fields(object.SQL), " ")), ", ", ",")
		lines = append(lines, strings.Join([]string{object.Type, object.Name, object.TableName, sql}, "|"))
	}
	sort.Strings(lines)
	return strings.Join(lines, "\n")
}

// currentSchemaModelsForTest is the live domain-model schema.
func currentSchemaModelsForTest() []any {
	return []any{
		&CacheEntry{},
		&HuggingFaceRefPin{},
		&HuggingFaceRepositoryRevocation{},
		&CompileCacheEntry{},
		&CompileCacheCredential{},
		&CompileCacheDeletion{},
		&UpstreamUpdateEvent{},
		&AccessLog{},
		&AccessLogFiveMinutely{},
		&AccessLogHourly{},
		&AccessLogDaily{},
		&AccessLogPackageDaily{},
		&AccessLogArchive{},
		&AccessLogPackageArchive{},
		&UpstreamRecord{},
		&ControlPlaneState{},
		&User{},
		&ExternalIdentity{},
		&IdentitySession{},
		&APIToken{},
		&UpstreamLatencyLog{},
		&AuditLog{},
		&PackageRule{},
		&Vulnerability{},
		&VulnerabilityCheck{},
		&DismissedVuln{},
		&Project{},
		&ProjectPackage{},
		&WebhookConfig{},
		&PackageTimestamp{},
		&ApprovedVersion{},
		&QuarantineEvent{},
		&MaliciousPackage{},
		&MalwareOverride{},
		&BlocklistFeed{},
		&BlocklistAdvisory{},
		&TamperRecord{},
		&Snapshot{},
		&SnapshotItem{},
		&DistributionSet{},
		&DistributionObject{},
		&DistributionSetObject{},
		&DistributionActiveSet{},
		&DistributionSetProvenance{},
		&DistributionSetFile{},
		&AuditExporter{},
		&DockerImageObservation{},
	}
}
