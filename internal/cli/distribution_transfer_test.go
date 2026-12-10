package cli

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"

	"depsilo/internal/api/admin"
	"depsilo/internal/cache"
	"depsilo/internal/db"
	"depsilo/internal/distribution"
	"github.com/gin-gonic/gin"
)

func transferCLIStore(t *testing.T) *distribution.Store {
	t.Helper()
	root := t.TempDir()
	database, err := db.Open("sqlite", filepath.Join(root, "catalog.db"))
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := database.DB()
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(database); err != nil {
		t.Fatal(err)
	}
	storage, err := cache.NewPrivateLocalStorage(filepath.Join(root, "objects"))
	if err != nil {
		t.Fatal(err)
	}
	store, err := distribution.NewStore(database, storage, distribution.Limits{MaxObjectBytes: 1024, MaxStorageBytes: 4096})
	if err != nil {
		t.Fatal(err)
	}
	return store
}

func transferCLIServer(t *testing.T, store *distribution.Store) *httptest.Server {
	t.Helper()
	gin.SetMode(gin.TestMode)
	h := admin.NewDistributionHandler(store, nil)
	router := gin.New()
	router.GET("/api/v1/admin/distribution/sets/:id/bundle", h.Export)
	router.POST("/api/v1/admin/distribution/import", h.Import)
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	return server
}

func TestDistributionCLITransfersBundleBetweenInstances(t *testing.T) {
	t.Setenv("DEPSILO_TOKEN", "token")
	dir := t.TempDir()
	keyPath := filepath.Join(dir, "transfer.pem")
	out, code := captureCLIStdout(t, func() int { return Run("distribution", []string{"keygen", "--out", keyPath, "--json"}) })
	var generated map[string]string
	if code != 0 || json.Unmarshal([]byte(out), &generated) != nil || !strings.HasPrefix(generated["public_key"], "ed25519:") {
		t.Fatalf("keygen code=%d output=%s", code, out)
	}
	if info, err := os.Stat(keyPath); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("key file mode: %v %v", info, err)
	}
	if _, code := captureCLIStdout(t, func() int { return Run("distribution", []string{"keygen", "--out", keyPath, "--json"}) }); code == 0 {
		t.Fatal("keygen replaced an existing key file")
	}
	signer, err := distribution.LoadSigningKey(keyPath)
	if err != nil {
		t.Fatal(err)
	}

	_, _, id, digest, raw := distributionCLIFixture(t)
	source := transferCLIStore(t)
	source.ConfigureTransfer(distribution.TransferKeys{Signer: signer})
	if _, err := source.Stage(context.Background(), raw, "operator"); err != nil {
		t.Fatal(err)
	}
	if _, err := source.Put(context.Background(), id, digest, strings.NewReader("wheel")); err != nil {
		t.Fatal(err)
	}
	if _, err := source.Verify(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	sourceServer := transferCLIServer(t, source)

	bundlePath := filepath.Join(dir, "set.tar")
	out, code = captureCLIStdout(t, func() int {
		return Run("distribution", []string{"export", id, "--out", bundlePath, "--url", sourceServer.URL, "--json"})
	})
	if code != 0 || !strings.Contains(out, `"content_verified": true`) || !strings.Contains(out, generated["key_id"]) {
		t.Fatalf("export code=%d output=%s", code, out)
	}
	saved, err := os.ReadFile(bundlePath)
	if err != nil {
		t.Fatal(err)
	}
	if _, code := captureCLIStdout(t, func() int {
		return Run("distribution", []string{"export", id, "--out", bundlePath, "--url", sourceServer.URL, "--json"})
	}); code == 0 {
		t.Fatal("export replaced an existing bundle")
	}
	if again, _ := os.ReadFile(bundlePath); !bytes.Equal(again, saved) {
		t.Fatal("failed export modified the existing bundle")
	}

	target := transferCLIStore(t)
	targetServer := transferCLIServer(t, target)
	out, code = captureCLIStdout(t, func() int {
		return Run("distribution", []string{"import", "--bundle", bundlePath, "--url", targetServer.URL, "--json"})
	})
	if code == 0 || !strings.Contains(out, "trusted transfer key") {
		t.Fatalf("untrusted import code=%d output=%s", code, out)
	}
	trusted, err := distribution.ParseTrustedKeys([]string{generated["public_key"]})
	if err != nil {
		t.Fatal(err)
	}
	target.ConfigureTransfer(distribution.TransferKeys{Trusted: trusted})
	out, code = captureCLIStdout(t, func() int {
		return Run("distribution", []string{"import", "--bundle", bundlePath, "--url", targetServer.URL, "--json"})
	})
	if code != 0 || !strings.Contains(out, `"provenance_status": "preparer_attested"`) {
		t.Fatalf("import code=%d output=%s", code, out)
	}
	if set, err := target.Get(context.Background(), id); err != nil || set.ContentStatus != "content_verified" {
		t.Fatalf("imported set: %+v %v", set, err)
	}
	// The fixture's content-only object is no wheel, so activation is refused
	// after the import and the command fails with the import state.
	out, code = captureCLIStdout(t, func() int {
		return Run("distribution", []string{"import", "--bundle", bundlePath, "--activate", "--url", targetServer.URL, "--json"})
	})
	if code == 0 || !strings.Contains(out, "imported, but") || !strings.Contains(out, id) {
		t.Fatalf("import --activate of an unservable set code=%d output=%s", code, out)
	}
}

// keygen creates only the file, never a directory, and never replaces a key.
// Each refusal names its own cause instead of one message for all of them.
func TestDistributionKeygenReportsWhyTheKeyFileCannotBeCreated(t *testing.T) {
	dir := t.TempDir()
	existing := filepath.Join(dir, "existing.pem")
	if err := os.WriteFile(existing, []byte("kept"), 0o600); err != nil {
		t.Fatal(err)
	}
	cases := map[string]struct{ path, want string }{
		"existing file":     {existing, existing + ": it already exists, and keygen never replaces a key"},
		"missing directory": {filepath.Join(dir, "missing", "key.pem"), "the directory " + filepath.Join(dir, "missing") + " does not exist"},
		"parent is a file":  {filepath.Join(existing, "key.pem"), "cannot create the key file " + filepath.Join(existing, "key.pem") + ": "},
	}
	if runtime.GOOS != "windows" && os.Geteuid() != 0 {
		locked := filepath.Join(dir, "locked")
		if err := os.Mkdir(locked, 0o500); err != nil {
			t.Fatal(err)
		}
		cases["unwritable directory"] = struct{ path, want string }{filepath.Join(locked, "key.pem"),
			"permission denied; this user cannot create files in " + locked}
	}
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			output, code := captureCLIStdout(t, func() int {
				return Run("distribution", []string{"keygen", "--out", test.path, "--json"})
			})
			var report struct {
				Error string `json:"error"`
			}
			if code != 1 || json.Unmarshal([]byte(output), &report) != nil || !strings.Contains(report.Error, test.want) {
				t.Fatalf("keygen --out %s: code=%d output=%s, want an error containing %q", test.path, code, output, test.want)
			}
			if strings.Contains(report.Error, "must not already exist") && name != "existing file" {
				t.Fatalf("keygen blamed an existing file: %s", report.Error)
			}
		})
	}
	if kept, err := os.ReadFile(existing); err != nil || string(kept) != "kept" {
		t.Fatalf("keygen changed the existing file: %q %v", kept, err)
	}

	// --out is relative to the working directory, and the server resolves a
	// relative transfer_signing_key_file against its state directory, so
	// keygen reports the absolute path.
	t.Chdir(dir)
	output, code := captureCLIStdout(t, func() int {
		return Run("distribution", []string{"keygen", "--out", "transfer.pem", "--json"})
	})
	var generated map[string]string
	if code != 0 || json.Unmarshal([]byte(output), &generated) != nil {
		t.Fatalf("keygen with a relative path: code=%d output=%s", code, output)
	}
	if path := generated["private_key_file"]; !filepath.IsAbs(path) || filepath.Base(path) != "transfer.pem" {
		t.Fatalf("private_key_file = %q, want the absolute path of transfer.pem", path)
	} else if _, err := os.Stat(path); err != nil {
		t.Fatalf("the reported key file does not exist: %v", err)
	}
}

func TestDistributionCLIExportDiscardsShortDownloads(t *testing.T) {
	t.Setenv("DEPSILO_TOKEN", "token")
	_, signer, _ := ed25519.GenerateKey(nil)
	_, _, id, digest, raw := distributionCLIFixture(t)
	source := transferCLIStore(t)
	source.ConfigureTransfer(distribution.TransferKeys{Signer: signer})
	_, _ = source.Stage(context.Background(), raw, "operator")
	_, _ = source.Put(context.Background(), id, digest, strings.NewReader("wheel"))
	_, _ = source.Verify(context.Background(), id)
	export, err := source.PrepareExport(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	var full bytes.Buffer
	if err := export.Write(context.Background(), &full); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Declare the full length but stop after the object: the client must see a short body.
		w.Header().Set("Content-Length", strconv.Itoa(full.Len()))
		w.WriteHeader(200)
		_, _ = w.Write(full.Bytes()[:full.Len()-1024])
	}))
	defer server.Close()
	dir := t.TempDir()
	out, code := captureCLIStdout(t, func() int {
		return Run("distribution", []string{"export", id, "--out", filepath.Join(dir, "set.tar"), "--url", server.URL, "--json"})
	})
	if code == 0 || !strings.Contains(out, "nothing was saved") {
		t.Fatalf("short export code=%d output=%s", code, out)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("short export left files: %v", entries)
	}
}

func transferCLIBundle(t *testing.T) (bundle []byte, id string, trusted []ed25519.PublicKey) {
	t.Helper()
	public, signer, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	_, _, id, digest, raw := distributionCLIFixture(t)
	source := transferCLIStore(t)
	source.ConfigureTransfer(distribution.TransferKeys{Signer: signer})
	if _, err := source.Stage(context.Background(), raw, "operator"); err != nil {
		t.Fatal(err)
	}
	if _, err := source.Put(context.Background(), id, digest, strings.NewReader("wheel")); err != nil {
		t.Fatal(err)
	}
	if _, err := source.Verify(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	export, err := source.PrepareExport(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := export.Write(context.Background(), &out); err != nil {
		t.Fatal(err)
	}
	return out.Bytes(), id, []ed25519.PublicKey{public}
}

func TestDistributionCLIExportFallsBackWithoutHardLinks(t *testing.T) {
	t.Setenv("DEPSILO_TOKEN", "token")
	bundle, id, _ := transferCLIBundle(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(bundle)))
		_, _ = w.Write(bundle)
	}))
	defer server.Close()
	original := linkFile
	t.Cleanup(func() { linkFile = original })
	// exFAT, FAT32 and many network shares report an unsupported operation.
	linkFile = func(string, string) error { return &os.LinkError{Op: "link", Err: errors.ErrUnsupported} }
	dir := t.TempDir()
	out := filepath.Join(dir, "set.tar")
	if output, code := captureCLIStdout(t, func() int {
		return Run("distribution", []string{"export", id, "--out", out, "--url", server.URL, "--json"})
	}); code != 0 {
		t.Fatalf("export without hard links code=%d output=%s", code, output)
	}
	if saved, err := os.ReadFile(out); err != nil || !bytes.Equal(saved, bundle) {
		t.Fatalf("fallback did not publish the verified bundle: %v", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Fatalf("fallback left temporary files: %v", entries)
	}
	// The fallback still refuses to replace a destination.
	if err := publishBundle(filepath.Join(dir, "missing-temp"), out); err == nil || !strings.Contains(err.Error(), "nothing was replaced") {
		t.Fatalf("fallback replaced an existing destination: %v", err)
	}
}

// A bundle is one uncompressed tar file, and the usual targets are removable
// media. A FAT32 disk cannot hold a file of 4 GiB, and a full disk fails only
// after most of the stream; both are refused from the declared length before
// anything is written.
func TestDistributionCLIExportRefusesADestinationThatCannotHoldTheBundle(t *testing.T) {
	t.Setenv("DEPSILO_TOKEN", "token")
	id := strings.Repeat("a", 64)
	declared := func(size int64) *httptest.Server {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// Only the headers matter: the refusal comes before the body is read.
			w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
			w.WriteHeader(http.StatusOK)
		}))
		t.Cleanup(server.Close)
		return server
	}
	export := func(t *testing.T, server *httptest.Server) (string, string) {
		t.Helper()
		dir := t.TempDir()
		output, code := captureCLIStdout(t, func() int {
			return Run("distribution", []string{"export", id, "--out", filepath.Join(dir, "set.tar"), "--url", server.URL, "--json"})
		})
		var report struct {
			Error string `json:"error"`
		}
		if code != 1 || json.Unmarshal([]byte(output), &report) != nil {
			t.Fatalf("export code=%d output=%s, want a refusal", code, output)
		}
		if entries, _ := os.ReadDir(dir); len(entries) != 0 {
			t.Fatalf("a refused export left %s", entries[0].Name())
		}
		return report.Error, dir
	}

	t.Run("FAT32 media and a bundle of 4 GiB or more", func(t *testing.T) {
		original := inspectExportVolume
		t.Cleanup(func() { inspectExportVolume = original })
		inspectExportVolume = func(string) (exportVolume, error) {
			return exportVolume{available: 1 << 40, knownSpace: true, fileSystem: "msdos", maxFileBytes: fatMaxFileBytes}, nil
		}
		message, dir := export(t, declared(5<<30))
		for _, want := range []string{"the bundle is 5.0 GB", dir + " is on a msdos (FAT) file system", "cannot hold a file of 4 GiB or more",
			"exFAT, NTFS or ext4", "Nothing was saved"} {
			if !strings.Contains(message, want) {
				t.Errorf("error %q does not contain %q", message, want)
			}
		}
	})
	t.Run("too little free space", func(t *testing.T) {
		original := inspectExportVolume
		t.Cleanup(func() { inspectExportVolume = original })
		inspectExportVolume = func(string) (exportVolume, error) {
			return exportVolume{available: 1 << 20, knownSpace: true}, nil
		}
		message, dir := export(t, declared(3<<20))
		if want := "the bundle is 3 MB, but only 1 MB is free at " + dir; !strings.Contains(message, want) {
			t.Errorf("error %q does not contain %q", message, want)
		}
	})
	t.Run("free space read from the real file system", func(t *testing.T) {
		if volume, err := exportVolumeOf(t.TempDir()); err != nil || !volume.knownSpace {
			t.Skipf("this platform does not report free space: %+v %v", volume, err)
		}
		message, _ := export(t, declared(1<<62))
		if !strings.Contains(message, "is free at") || !strings.Contains(message, "Nothing was saved") {
			t.Errorf("error %q is not the free-space refusal", message)
		}
	})
}

// Where the platform cannot tell a FAT file system or the free space, the
// write fails partway; the error names that cause, not the download, and the
// partial file goes away.
func TestDistributionCLIExportReportsAFailedWrite(t *testing.T) {
	t.Setenv("DEPSILO_TOKEN", "token")
	bundle, id, _ := transferCLIBundle(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(bundle)))
		_, _ = w.Write(bundle)
	}))
	defer server.Close()
	original := createBundleTemp
	t.Cleanup(func() { createBundleTemp = original })
	// A file opened only for reading refuses every write, as a full disk or
	// a file-size limit would.
	createBundleTemp = func(directory string) (*os.File, error) {
		path := filepath.Join(directory, ".depsilo-bundle-readonly")
		if err := os.WriteFile(path, nil, 0o600); err != nil {
			return nil, err
		}
		return os.Open(path)
	}
	dir := t.TempDir()
	output, code := captureCLIStdout(t, func() int {
		return Run("distribution", []string{"export", id, "--out", filepath.Join(dir, "set.tar"), "--url", server.URL, "--json"})
	})
	var report struct {
		Error string `json:"error"`
	}
	if code != 1 || json.Unmarshal([]byte(output), &report) != nil ||
		!strings.HasPrefix(report.Error, "cannot write the bundle beside the output path: ") || !strings.HasSuffix(report.Error, "; nothing was saved") {
		t.Fatalf("export with a failing write: code=%d output=%s", code, output)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("a failed write left %s", entries[0].Name())
	}
}

func TestExportDestinationLimits(t *testing.T) {
	original := inspectExportVolume
	t.Cleanup(func() { inspectExportVolume = original })
	fat := exportVolume{available: 1 << 40, knownSpace: true, fileSystem: "vfat", maxFileBytes: fatMaxFileBytes}
	for _, test := range []struct {
		name   string
		volume exportVolume
		size   int64
		ok     bool
	}{
		{"largest file FAT holds", fat, fatMaxFileBytes, true},
		{"one byte more than FAT holds", fat, fatMaxFileBytes + 1, false},
		{"exactly the free space", exportVolume{available: 4096, knownSpace: true}, 4096, true},
		{"one byte more than the free space", exportVolume{available: 4096, knownSpace: true}, 4097, false},
		{"unknown length", exportVolume{available: 1, knownSpace: true}, -1, true},
		{"nothing known about the volume", exportVolume{}, 1 << 50, true},
	} {
		inspectExportVolume = func(string) (exportVolume, error) { return test.volume, nil }
		if err := checkExportDestination("/media/usb", test.size); (err == nil) != test.ok {
			t.Errorf("%s: checkExportDestination(%d) = %v, want ok=%v", test.name, test.size, err, test.ok)
		}
	}
	inspectExportVolume = func(string) (exportVolume, error) { return exportVolume{}, errors.New("statfs failed") }
	if err := checkExportDestination("/media/usb", 1<<50); err != nil {
		t.Errorf("an unreadable volume refused the export instead of letting the write decide: %v", err)
	}
}

func TestDistributionCLIImportFailureKeepsServerDiagnostics(t *testing.T) {
	t.Setenv("DEPSILO_TOKEN", "token")
	bundle, id, trusted := transferCLIBundle(t)
	target := transferCLIStore(t)
	target.ConfigureTransfer(distribution.TransferKeys{Trusted: trusted})
	server := transferCLIServer(t, target)
	path := filepath.Join(t.TempDir(), "truncated.tar")
	if err := os.WriteFile(path, bundle[:len(bundle)-1024], 0o600); err != nil {
		t.Fatal(err)
	}
	output, code := captureCLIStdout(t, func() int {
		return Run("distribution", []string{"import", "--bundle", path, "--url", server.URL, "--json"})
	})
	var report struct {
		Error  string `json:"error"`
		Import struct {
			SetID          string `json:"set_id"`
			WrittenObjects int    `json:"written_objects"`
		} `json:"import"`
	}
	if code == 0 || json.Unmarshal([]byte(output), &report) != nil || !strings.Contains(report.Error, "HTTP 400") ||
		report.Import.SetID != id || report.Import.WrittenObjects != 1 {
		t.Fatalf("failed import diagnostics code=%d output=%s", code, output)
	}
}
