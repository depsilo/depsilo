package config

import (
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestRetargetSQLiteDatabasePreservesUnrelatedDocumentBytes(t *testing.T) {
	oldPath := filepath.Join(t.TempDir(), "old", "depsilo.db")
	newPath := filepath.Join(t.TempDir(), "new", "depsilo.db")
	document := []byte("# operator note\r\nconfig_version = 1\r\n\r\n[database]\r\ndriver = 'sqlite'\r\ndsn = " + quoteTOML(oldPath) + " # keep\r\n\r\n[custom]\r\nkeep = { enabled = true }\r\n")

	updated, changed, err := RetargetSQLiteDatabase(document, filepath.Join(t.TempDir(), "config.toml"), newPath)
	if err != nil {
		t.Fatal(err)
	}
	if !changed {
		t.Fatal("RetargetSQLiteDatabase reported no change")
	}
	// The target lies outside the restored state directory: it stays absolute.
	want := strings.Replace(string(document), quoteTOML(oldPath), quoteTOML(newPath), 1)
	if string(updated) != want {
		t.Fatalf("retargeted document:\n%s\nwant:\n%s", updated, want)
	}
}

func TestRetargetSQLiteDatabaseLeavesEquivalentTargetByteForByte(t *testing.T) {
	path := filepath.Join(t.TempDir(), "data", "depsilo.db")
	document := []byte("[database]\ndriver = \"sqlite\"\ndsn = " + quoteTOML(path) + "\n")

	updated, changed, err := RetargetSQLiteDatabase(document, filepath.Join(t.TempDir(), "config.toml"), "file:"+filepath.ToSlash(path)+"?cache=shared")
	if err != nil {
		t.Fatal(err)
	}
	if changed || string(updated) != string(document) {
		t.Fatalf("equivalent target changed document:\n%s", updated)
	}
}

// A backup of a state directory that keeps its database in data/ beside
// config.toml, as setup writes it, restores into any other state directory
// unchanged: the relative path, or the default when the document leaves it
// out, already names the database restored beside the new config.toml.
func TestRetargetSQLiteDatabaseKeepsAPathRelativeToTheRestoredStateDirectory(t *testing.T) {
	state := filepath.Join(t.TempDir(), "restored")
	configTarget := filepath.Join(state, "config.toml")
	target := filepath.Join(state, "data", "depsilo.db")
	for name, document := range map[string]string{
		"relative path":      "config_version = 1\n[database]\ndriver = \"sqlite\"\ndsn = \"data/depsilo.db\"\n",
		"relative file: URI": "config_version = 1\n[database]\ndriver = \"sqlite\"\ndsn = \"file:data/depsilo.db?_pragma=foreign_keys(1)\"\n",
		"left out":           "config_version = 1\n[database]\ndriver = \"sqlite\"\n",
	} {
		t.Run(name, func(t *testing.T) {
			updated, changed, err := RetargetSQLiteDatabase([]byte(document), configTarget, target)
			if err != nil {
				t.Fatal(err)
			}
			if changed || string(updated) != document {
				t.Fatalf("a database already beside the restored config.toml changed the document:\n%s", updated)
			}
		})
	}
}

// An archive that names its database by an absolute path, outside the state
// directory it is restored into, is pointed at the restored database by a
// path relative to the new config.toml.
func TestRetargetSQLiteDatabaseWritesATargetInsideTheStateDirectoryRelativeToIt(t *testing.T) {
	archived := filepath.Join(t.TempDir(), "source", "data", "depsilo.db")
	state := filepath.Join(t.TempDir(), "restored")
	document := []byte("config_version = 1\n[database]\ndriver = \"sqlite\"\ndsn = " + quoteTOML(archived) + "\n")

	updated, changed, err := RetargetSQLiteDatabase(document, filepath.Join(state, "config.toml"), filepath.Join(state, "data", "depsilo.db"))
	if err != nil {
		t.Fatal(err)
	}
	if !changed || !strings.Contains(string(updated), "dsn = \"data/depsilo.db\"\n") {
		t.Fatalf("retargeted document:\n%s\nwant dsn = \"data/depsilo.db\"", updated)
	}
}

func TestRetargetSQLiteDatabaseAddsMissingDSNToDatabaseTable(t *testing.T) {
	target := filepath.Join(t.TempDir(), "recovered.db")
	document := []byte("config_version = 1\n[database]\ndriver = \"sqlite\"\n[custom]\nkeep = true\n")

	updated, changed, err := RetargetSQLiteDatabase(document, filepath.Join(t.TempDir(), "config.toml"), target)
	if err != nil {
		t.Fatal(err)
	}
	if !changed || !strings.Contains(string(updated), "driver = \"sqlite\"\ndsn = "+quoteTOML(target)+"\n[custom]") {
		t.Fatalf("missing database.dsn was not inserted in its table:\n%s", updated)
	}
}

func TestRetargetSQLiteDatabaseRejectsInlineTableWithoutDSN(t *testing.T) {
	document := []byte("database = { driver = \"sqlite\" }\n")
	_, _, err := RetargetSQLiteDatabase(document, filepath.Join(t.TempDir(), "config.toml"), filepath.Join(t.TempDir(), "recovered.db"))
	if err == nil || !strings.Contains(err.Error(), "inline table") {
		t.Fatalf("error = %v, want actionable inline-table refusal", err)
	}
}

func quoteTOML(value string) string {
	return strconv.Quote(value)
}
