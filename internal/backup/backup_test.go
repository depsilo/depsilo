package backup_test

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"depsilo/internal/backup"
	"depsilo/internal/db"
	"gorm.io/gorm"
)

const testAuthConfig = "[auth]\njwt_secret = \"legacy-test-signing-key\"\n"

func TestCreateCapturesCommittedWALDataAndRecordsChecksums(t *testing.T) {
	root := t.TempDir()
	if err := os.Chmod(root, 0o700); err != nil {
		t.Fatal(err)
	}
	configPath := filepath.Join(root, "config.toml")
	databasePath := filepath.Join(root, "depsilo.db")
	archivePath := filepath.Join(root, "backup.tar.gz")
	if err := os.WriteFile(configPath, []byte(testAuthConfig+"[database]\ndriver = \"sqlite\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	database, err := db.Open("sqlite", databasePath)
	if err != nil {
		t.Fatal(err)
	}
	sqlDatabase, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDatabase.Close() })
	if err := database.Exec("PRAGMA wal_autocheckpoint=0").Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec("CREATE TABLE backup_probe (value TEXT NOT NULL)").Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec("INSERT INTO backup_probe(value) VALUES (?)", "committed-in-wal").Error; err != nil {
		t.Fatal(err)
	}
	serverLease, err := backup.HoldDatabase(databasePath)
	if err != nil {
		t.Fatal(err)
	}
	defer serverLease.Close()

	if _, err := backup.Create(context.Background(), backup.Paths{
		Config:   configPath,
		Database: databasePath,
	}, archivePath); err != nil {
		t.Fatalf("Create() error = %v", err)
	}

	files := readArchive(t, archivePath)
	manifestData, ok := files["manifest.json"]
	if !ok {
		t.Fatal("archive has no manifest.json")
	}
	var manifest struct {
		Format  string `json:"format"`
		Version int    `json:"version"`
		Files   []struct {
			Name   string `json:"name"`
			Size   int64  `json:"size"`
			SHA256 string `json:"sha256"`
		} `json:"files"`
	}
	if err := json.Unmarshal(manifestData, &manifest); err != nil {
		t.Fatalf("decode manifest: %v", err)
	}
	if manifest.Format != "depsilo-backup" || manifest.Version != 2 {
		t.Fatalf("manifest identity = %q/v%d, want depsilo-backup/v2", manifest.Format, manifest.Version)
	}
	if len(manifest.Files) != 2 {
		t.Fatalf("manifest files = %d, want 2", len(manifest.Files))
	}
	for _, entry := range manifest.Files {
		body, ok := files[entry.Name]
		if !ok {
			t.Fatalf("manifest entry %q is absent from archive", entry.Name)
		}
		digest := sha256.Sum256(body)
		if entry.Size != int64(len(body)) || entry.SHA256 != hex.EncodeToString(digest[:]) {
			t.Fatalf("manifest metadata for %q does not match body", entry.Name)
		}
	}

	snapshotPath := filepath.Join(root, "snapshot.db")
	if err := os.WriteFile(snapshotPath, files["depsilo.db"], 0o600); err != nil {
		t.Fatal(err)
	}
	snapshot, err := db.Open("sqlite", snapshotPath)
	if err != nil {
		t.Fatalf("open archived snapshot: %v", err)
	}
	snapshotSQL, err := snapshot.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer snapshotSQL.Close()
	var value string
	if err := snapshot.Raw("SELECT value FROM backup_probe").Scan(&value).Error; err != nil {
		t.Fatalf("read archived snapshot: %v", err)
	}
	if value != "committed-in-wal" {
		t.Fatalf("archived value = %q, want committed WAL transaction", value)
	}
}

// "depsilo backup --out <state>/backups/depsilo-backup.tar.gz" is what the
// container documentation tells operators to run; the directory does not
// exist on a new instance.
func TestCreateMakesAMissingOutputDirectoryPrivate(t *testing.T) {
	root := t.TempDir()
	if err := os.Chmod(root, 0o700); err != nil {
		t.Fatal(err)
	}
	configPath := filepath.Join(root, "config.toml")
	databasePath := filepath.Join(root, "depsilo.db")
	writeTestState(t, configPath, databasePath)

	directory := filepath.Join(root, "backups", "nightly")
	archivePath := filepath.Join(directory, "depsilo-backup.tar.gz")
	archive, err := backup.Create(context.Background(), backup.Paths{Config: configPath, Database: databasePath}, archivePath)
	if err != nil {
		t.Fatalf("Create() into a missing directory: %v", err)
	}
	if archive.Path != archivePath || archive.Size == 0 {
		t.Fatalf("Create() = %+v, want a non-empty archive at %s", archive, archivePath)
	}
	if _, ok := readArchive(t, archivePath)["depsilo.db"]; !ok {
		t.Fatal("archive in the created directory has no database snapshot")
	}
	if runtime.GOOS != "windows" {
		for _, created := range []string{filepath.Dir(directory), directory} {
			info, err := os.Stat(created)
			if err != nil {
				t.Fatal(err)
			}
			if permissions := info.Mode().Perm(); permissions != 0o700 {
				t.Errorf("created directory %s has mode %#o, want 0700", created, permissions)
			}
		}
	}
	entries, err := os.ReadDir(directory)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("output directory holds %d entries after the backup, want only the archive", len(entries))
	}
}

func TestCreateNamesTheOutputDirectoryItCannotWrite(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("needs POSIX file permissions and a non-root user")
	}
	root := t.TempDir()
	if err := os.Chmod(root, 0o700); err != nil {
		t.Fatal(err)
	}
	configPath := filepath.Join(root, "config.toml")
	databasePath := filepath.Join(root, "depsilo.db")
	writeTestState(t, configPath, databasePath)
	readOnly := filepath.Join(root, "read-only")
	if err := os.Mkdir(readOnly, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Chdir(readOnly)
	workingDirectory, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}

	for _, test := range []struct {
		name, output, wantDirectory string
	}{
		{name: "relative output in the working directory", output: "depsilo-backup.tar.gz", wantDirectory: workingDirectory},
		{name: "existing directory", output: filepath.Join(readOnly, "depsilo-backup.tar.gz"), wantDirectory: readOnly},
		{name: "directory that cannot be created", output: filepath.Join(readOnly, "backups", "depsilo-backup.tar.gz"), wantDirectory: filepath.Join(readOnly, "backups")},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, err := backup.Create(context.Background(), backup.Paths{Config: configPath, Database: databasePath}, test.output)
			var directoryErr *backup.OutputDirectoryError
			if !errors.As(err, &directoryErr) {
				t.Fatalf("Create() error = %v, want an OutputDirectoryError", err)
			}
			if directoryErr.Directory != test.wantDirectory || !errors.Is(err, os.ErrPermission) {
				t.Fatalf("error names %q (%v), want %q with a permission cause", directoryErr.Directory, err, test.wantDirectory)
			}
			if want := "cannot write the backup into " + test.wantDirectory + ": permission denied"; err.Error() != want {
				t.Fatalf("error text = %q, want %q", err.Error(), want)
			}
		})
	}
}

func TestCreateRefusesToOverwriteItsSourceState(t *testing.T) {
	root := t.TempDir()
	configPath := filepath.Join(root, "config.toml")
	databasePath := filepath.Join(root, "depsilo.db")
	writeTestState(t, configPath, databasePath)
	wantConfig := mustReadFile(t, configPath)

	if _, err := backup.Create(context.Background(), backup.Paths{
		Config: configPath, Database: databasePath,
	}, configPath); err == nil {
		t.Fatal("Create() replaced its source config")
	}
	assertFileContent(t, configPath, wantConfig)
}

func TestRestoreRejectsChecksumMismatchBeforeChangingTargets(t *testing.T) {
	root := t.TempDir()
	sourceConfig := filepath.Join(root, "source.toml")
	sourceDatabase := filepath.Join(root, "source.db")
	archivePath := filepath.Join(root, "backup.tar.gz")
	writeTestState(t, sourceConfig, sourceDatabase)
	if _, err := backup.Create(context.Background(), backup.Paths{
		Config: sourceConfig, Database: "file:" + filepath.ToSlash(sourceDatabase) + "?mode=rwc",
	}, archivePath); err != nil {
		t.Fatal(err)
	}

	files := readArchive(t, archivePath)
	files["config.toml"][0] ^= 0xff
	writeArchive(t, archivePath, []string{"manifest.json", "config.toml", "depsilo.db"}, files)

	targetConfig := filepath.Join(root, "target.toml")
	targetDatabase := filepath.Join(root, "target.db")
	wantConfig := []byte("original config")
	wantDatabase := []byte("original database")
	if err := os.WriteFile(targetConfig, wantConfig, 0o640); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(targetDatabase, wantDatabase, 0o640); err != nil {
		t.Fatal(err)
	}

	_, err := backup.Restore(context.Background(), archivePath, backup.Paths{
		Config: targetConfig, Database: targetDatabase,
	})
	if err == nil || !strings.Contains(err.Error(), "checksum") {
		t.Fatalf("Restore() error = %v, want checksum rejection", err)
	}
	assertFileContent(t, targetConfig, wantConfig)
	assertFileContent(t, targetDatabase, wantDatabase)
}

// Restore once checked only the archived config and the SQLite integrity, so
// a database the binary cannot start with replaced the live one and only the
// next start failed. Each such database is now refused before anything is
// replaced, and the message says what to do.
func TestRestoreRefusesADatabaseThisBinaryCannotStartWith(t *testing.T) {
	for name, test := range map[string]struct {
		seed func(*gorm.DB) error
		want []string
	}{
		"created before the schema baseline": {
			seed: func(database *gorm.DB) error {
				return database.Exec("CREATE TABLE cache_entries (id INTEGER PRIMARY KEY)").Error
			},
			want: []string{"made by a Depsilo release or development build before the current schema baseline (0.15.0 or earlier, or a build before 0.16.0)",
				"restore it with that release", "docs/deployment.md#upgrade", "Nothing was replaced"},
		},
		"with a ledger from before the baseline": {
			seed: func(database *gorm.DB) error {
				return database.Exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at DATETIME NOT NULL); " +
					"INSERT INTO schema_migrations VALUES (19, 'free self-hosted product', CURRENT_TIMESTAMP)").Error
			},
			want: []string{"before the current schema baseline (0.15.0 or earlier, or a build before 0.16.0)", "Nothing was replaced"},
		},
		"migrated by a newer binary": {
			seed: func(database *gorm.DB) error {
				if err := db.AutoMigrate(database); err != nil {
					return err
				}
				return database.Exec("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'future', CURRENT_TIMESTAMP)",
					db.CurrentSchemaVersion+1).Error
			},
			want: []string{fmt.Sprintf("schema version %d, newer than this Depsilo binary supports (%d)", db.CurrentSchemaVersion+1, db.CurrentSchemaVersion),
				"restore it with the Depsilo version that made the backup", "Nothing was replaced"},
		},
		"without any Depsilo schema": {
			seed: func(*gorm.DB) error { return nil },
			want: []string{"holds no Depsilo schema", "Nothing was replaced"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			sourceConfig := filepath.Join(root, "source.toml")
			sourceDatabase := filepath.Join(root, "source.db")
			archivePath := filepath.Join(root, "backup.tar.gz")
			if err := os.WriteFile(sourceConfig, []byte(testAuthConfig+"[database]\ndriver = \"sqlite\"\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			database, err := db.Open("sqlite", sourceDatabase)
			if err != nil {
				t.Fatal(err)
			}
			if err := test.seed(database); err != nil {
				t.Fatal(err)
			}
			if sqlDatabase, err := database.DB(); err != nil || sqlDatabase.Close() != nil {
				t.Fatalf("close the source database: %v", err)
			}
			if _, err := backup.Create(context.Background(), backup.Paths{Config: sourceConfig, Database: sourceDatabase}, archivePath); err != nil {
				t.Fatal(err)
			}

			targetConfig := filepath.Join(root, "state", "config.toml")
			targetDatabase := filepath.Join(root, "state", "data", "depsilo.db")
			writeTestState(t, mustMkdirParent(t, targetConfig), mustMkdirParent(t, targetDatabase))
			wantConfig, wantDatabase := mustReadFile(t, targetConfig), mustReadFile(t, targetDatabase)

			_, err = backup.Restore(context.Background(), archivePath, backup.Paths{Config: targetConfig, Database: targetDatabase})
			if err == nil {
				t.Fatal("Restore() accepted the database")
			}
			for _, want := range test.want {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("Restore() error %q does not contain %q", err, want)
				}
			}
			assertFileContent(t, targetConfig, wantConfig)
			assertFileContent(t, targetDatabase, wantDatabase)
			if entries, err := os.ReadDir(filepath.Dir(targetDatabase)); err != nil {
				t.Fatal(err)
			} else {
				for _, entry := range entries {
					if strings.Contains(entry.Name(), "pre-restore") {
						t.Fatalf("a refused restore left %s", entry.Name())
					}
				}
			}
		})
	}
}

func mustMkdirParent(t *testing.T, path string) string {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestRestorePublishesValidatedStateWithPrivatePermissions(t *testing.T) {
	root := t.TempDir()
	sourceConfig := filepath.Join(root, "source.toml")
	sourceDatabase := filepath.Join(root, "source.db")
	archivePath := filepath.Join(root, "backup.tar.gz")
	writeTestState(t, sourceConfig, sourceDatabase)
	if _, err := backup.Create(context.Background(), backup.Paths{
		Config: sourceConfig, Database: sourceDatabase,
	}, archivePath); err != nil {
		t.Fatal(err)
	}

	targetConfig := filepath.Join(root, "state", "config.toml")
	targetDatabase := filepath.Join(root, "state", "data", "depsilo.db")
	if err := os.MkdirAll(filepath.Dir(targetConfig), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(targetDatabase), 0o755); err != nil {
		t.Fatal(err)
	}
	oldConfig := []byte("old config")
	oldDatabase := []byte("old database")
	if err := os.WriteFile(targetConfig, oldConfig, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(targetDatabase, oldDatabase, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(targetDatabase+"-wal", []byte("stale wal"), 0o600); err != nil {
		t.Fatal(err)
	}

	result, err := backup.Restore(context.Background(), archivePath, backup.Paths{
		Config: targetConfig, Database: "file:" + filepath.ToSlash(targetDatabase) + "?mode=rwc",
	})
	if err != nil {
		t.Fatalf("Restore() error = %v", err)
	}
	if len(result.Restored) != 2 || len(result.Previous) != 3 {
		t.Fatalf("Restore() result = %#v, want two files and three preserved predecessors", result)
	}
	restoredConfig := string(mustReadFile(t, targetConfig))
	wantDatabaseDSN := "dsn = \"" + filepath.ToSlash(canonicalTestPath(t, targetDatabase)) + "\""
	if !strings.Contains(restoredConfig, wantDatabaseDSN) {
		t.Fatalf("restored config = %q, want canonical custom database target %q", restoredConfig, wantDatabaseDSN)
	}
	if strings.Contains(restoredConfig, "mode=rwc") {
		t.Fatalf("restored config retained source/CLI SQLite URI options: %q", restoredConfig)
	}
	for _, path := range []string{targetConfig, targetDatabase} {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm() != 0o600 {
			t.Fatalf("restored %s mode = %o, want 600", path, info.Mode().Perm())
		}
	}
	if _, err := os.Stat(targetDatabase + "-wal"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale WAL still exists after restore: %v", err)
	}

	restored, err := db.Open("sqlite", targetDatabase)
	if err != nil {
		t.Fatalf("open restored database: %v", err)
	}
	var value string
	if err := restored.Raw("SELECT value FROM restore_probe").Scan(&value).Error; err != nil {
		t.Fatalf("read restored database: %v", err)
	}
	if value != "restored" {
		t.Fatalf("restored database value = %q", value)
	}
	restoredSQL, err := restored.DB()
	if err != nil {
		t.Fatal(err)
	}
	if err := restoredSQL.Close(); err != nil {
		t.Fatal(err)
	}

	preserved := make(map[string]bool)
	for _, path := range result.Previous {
		preserved[string(mustReadFile(t, path))] = true
	}
	for _, want := range []string{string(oldConfig), string(oldDatabase), "stale wal"} {
		if !preserved[want] {
			t.Fatalf("previous state does not retain %q: %#v", want, result.Previous)
		}
	}
}

func TestRestoreRefusesDatabaseHeldByRunningServer(t *testing.T) {
	root := t.TempDir()
	if err := os.Chmod(root, 0o700); err != nil {
		t.Fatal(err)
	}
	sourceConfig := filepath.Join(root, "source.toml")
	sourceDatabase := filepath.Join(root, "source.db")
	archivePath := filepath.Join(root, "backup.tar.gz")
	writeTestState(t, sourceConfig, sourceDatabase)
	if _, err := backup.Create(context.Background(), backup.Paths{
		Config: sourceConfig, Database: sourceDatabase,
	}, archivePath); err != nil {
		t.Fatal(err)
	}

	targetConfig := filepath.Join(root, "target.toml")
	targetDatabase := filepath.Join(root, "target.db")
	wantConfig := []byte("operator is still running")
	wantDatabase := []byte("database is still running")
	if err := os.WriteFile(targetConfig, wantConfig, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(targetDatabase, wantDatabase, 0o600); err != nil {
		t.Fatal(err)
	}
	lease, err := backup.HoldDatabase(targetDatabase)
	if err != nil {
		t.Fatal(err)
	}
	defer lease.Close()

	_, err = backup.Restore(context.Background(), archivePath, backup.Paths{
		Config: targetConfig, Database: targetDatabase,
	})
	if !errors.Is(err, backup.ErrDatabaseInUse) {
		t.Fatalf("Restore() error = %v, want ErrDatabaseInUse", err)
	}
	assertFileContent(t, targetConfig, wantConfig)
	assertFileContent(t, targetDatabase, wantDatabase)
}

func TestRestoreValidatesAllStagedStateBeforeChangingTargets(t *testing.T) {
	tests := []struct {
		name        string
		entry       string
		body        []byte
		wantMessage string
	}{
		{name: "invalid config", entry: "config.toml", body: []byte("[broken\n"), wantMessage: "backup config is invalid"},
		{name: "invalid database", entry: "depsilo.db", body: []byte("not a sqlite database"), wantMessage: "backup database is invalid"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			root := t.TempDir()
			sourceConfig := filepath.Join(root, "source.toml")
			sourceDatabase := filepath.Join(root, "source.db")
			archivePath := filepath.Join(root, "backup.tar.gz")
			writeTestState(t, sourceConfig, sourceDatabase)
			if _, err := backup.Create(context.Background(), backup.Paths{
				Config: sourceConfig, Database: sourceDatabase,
			}, archivePath); err != nil {
				t.Fatal(err)
			}
			files := readArchive(t, archivePath)
			files[tt.entry] = tt.body
			refreshManifestEntry(t, files, tt.entry)
			writeArchive(t, archivePath, []string{"manifest.json", "config.toml", "depsilo.db"}, files)

			targetConfig := filepath.Join(root, "target.toml")
			targetDatabase := filepath.Join(root, "target.db")
			wantConfig := []byte("original config")
			wantDatabase := []byte("original database")
			if err := os.WriteFile(targetConfig, wantConfig, 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(targetDatabase, wantDatabase, 0o600); err != nil {
				t.Fatal(err)
			}

			_, err := backup.Restore(context.Background(), archivePath, backup.Paths{
				Config: targetConfig, Database: targetDatabase,
			})
			if err == nil || !strings.Contains(err.Error(), tt.wantMessage) {
				t.Fatalf("Restore() error = %v, want %q", err, tt.wantMessage)
			}
			assertFileContent(t, targetConfig, wantConfig)
			assertFileContent(t, targetDatabase, wantDatabase)
		})
	}
}

func readArchive(t *testing.T, path string) map[string][]byte {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	gr, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	defer gr.Close()

	files := make(map[string][]byte)
	tr := tar.NewReader(gr)
	for {
		header, err := tr.Next()
		if err == io.EOF {
			return files
		}
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(tr)
		if err != nil {
			t.Fatal(err)
		}
		files[header.Name] = body
	}
}

// canonicalTestPath mirrors Restore's own canonicalization (existing parent
// symlinks are resolved, the leaf is kept) so an expectation derived from
// t.TempDir() matches on hosts where the temporary root is reached through a
// symlink — macOS resolves /var to /private/var.
func canonicalTestPath(t *testing.T, path string) string {
	t.Helper()
	resolved, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		t.Fatalf("resolve parent of %q: %v", path, err)
	}
	return filepath.Join(resolved, filepath.Base(path))
}

func writeTestState(t *testing.T, configPath, databasePath string) {
	t.Helper()
	if err := os.WriteFile(configPath, []byte(testAuthConfig+"[database]\ndriver = \"sqlite\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	database, err := db.Open("sqlite", databasePath)
	if err != nil {
		t.Fatal(err)
	}
	// Restore accepts only a database this binary can start with.
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	if err := database.Exec("CREATE TABLE restore_probe (value TEXT NOT NULL)").Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec("INSERT INTO restore_probe(value) VALUES (?)", "restored").Error; err != nil {
		t.Fatal(err)
	}
	sqlDatabase, err := database.DB()
	if err != nil {
		t.Fatal(err)
	}
	if err := sqlDatabase.Close(); err != nil {
		t.Fatal(err)
	}
}

func writeArchive(t *testing.T, path string, order []string, files map[string][]byte) {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	gw := gzip.NewWriter(f)
	tw := tar.NewWriter(gw)
	for _, name := range order {
		body := files[name]
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o600, Size: int64(len(body))}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write(body); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func refreshManifestEntry(t *testing.T, files map[string][]byte, name string) {
	t.Helper()
	var document struct {
		Format    string `json:"format"`
		Version   int    `json:"version"`
		CreatedAt string `json:"created_at"`
		Files     []struct {
			Name   string `json:"name"`
			Size   int64  `json:"size"`
			SHA256 string `json:"sha256"`
		} `json:"files"`
	}
	if err := json.Unmarshal(files["manifest.json"], &document); err != nil {
		t.Fatal(err)
	}
	for i := range document.Files {
		if document.Files[i].Name != name {
			continue
		}
		digest := sha256.Sum256(files[name])
		document.Files[i].Size = int64(len(files[name]))
		document.Files[i].SHA256 = hex.EncodeToString(digest[:])
	}
	data, err := json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}
	files["manifest.json"] = data
}

func assertFileContent(t *testing.T, path string, want []byte) {
	t.Helper()
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(want) {
		t.Fatalf("%s = %q, want %q", path, got, want)
	}
}

func mustReadFile(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}
