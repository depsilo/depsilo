package tamper

import (
	"context"
	"strings"
	"testing"

	"depsilo/internal/adapter/packagekey"
	"depsilo/internal/cache"
	"depsilo/internal/db"
	"depsilo/internal/digest"
	"depsilo/internal/quarantine"
)

func newTestRecorder(t *testing.T) *Recorder {
	t.Helper()
	d, err := db.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(d); err != nil {
		t.Fatal(err)
	}
	return NewRecorder(d, Options{Baselines: true})
}

func observation(key, sha string, mode packagekey.Baseline) cache.Observation {
	return cache.Observation{
		Key: key, Ecosystem: "npm", Package: "left-pad", Version: "1.3.0",
		SHA256: sha, Size: 42, Mode: mode,
	}
}

func events(t *testing.T, r *Recorder, action string) []db.QuarantineEvent {
	t.Helper()
	var rows []db.QuarantineEvent
	if err := r.db.Where("action = ?", action).Order("id ASC").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	return rows
}

func record(t *testing.T, r *Recorder, key string) db.TamperRecord {
	t.Helper()
	var rec db.TamperRecord
	if err := r.db.First(&rec, "key = ?", key).Error; err != nil {
		t.Fatal(err)
	}
	return rec
}

func TestRecorderFirstSeenThenConfirmed(t *testing.T) {
	r := newTestRecorder(t)
	ctx := context.Background()
	const key = "pypi/files/requests-2.32.3.tar.gz"
	r.Observe(ctx, observation(key, "hashA", packagekey.BaselineAlert))
	if got := events(t, r, quarantine.ActionTamperDetected); len(got) != 0 {
		t.Fatalf("a first baseline wrote events: %+v", got)
	}
	r.Observe(ctx, observation(key, "hashA", packagekey.BaselineAlert))
	rec := record(t, r, key)
	if rec.SHA256 != "hashA" || rec.VerifyCount != 1 || rec.LastVerifiedAt.Before(rec.FirstSeenAt) {
		t.Fatalf("confirmed record = %+v", rec)
	}
}

// An alerting artifact refetched with different bytes raises one alert per
// new hash; the first-seen hash stays the baseline and the bytes are not
// refused.
func TestRecorderAlertsOncePerNewHash(t *testing.T) {
	r := newTestRecorder(t)
	ctx := context.Background()
	const key = "npm-exact-v1/left-pad/-/left-pad-1.3.0.tgz"
	var fired []db.QuarantineEvent
	r.SetOnTamper(func(ev db.QuarantineEvent) { fired = append(fired, ev) })

	r.Observe(ctx, observation(key, "goodhash", packagekey.BaselineAlert))
	changed := observation(key, "EVILHASH", packagekey.BaselineAlert)
	changed.DeclaredMatch = true
	r.Observe(ctx, changed)
	r.Observe(ctx, changed) // a purge and refill with the same bytes
	if len(fired) != 1 || len(events(t, r, quarantine.ActionTamperDetected)) != 1 {
		t.Fatalf("alerts = %d hooks, %d events; want one", len(fired), len(events(t, r, quarantine.ActionTamperDetected)))
	}
	reason := fired[0].Reason
	for _, want := range []string{"refetched after eviction or purge", "goodhash", "EVILHASH", "served and cached", "match the digest current metadata declares", "package rule"} {
		if !strings.Contains(reason, want) {
			t.Errorf("reason %q lacks %q", reason, want)
		}
	}
	rec := record(t, r, key)
	if rec.SHA256 != "goodhash" || rec.DivergedSHA256 != "EVILHASH" || rec.DivergedAt == nil {
		t.Fatalf("record after divergence = %+v", rec)
	}

	r.Observe(ctx, observation(key, "THIRDHASH", packagekey.BaselineAlert))
	if len(fired) != 2 {
		t.Fatalf("a third hash raised %d alerts in total, want 2", len(fired))
	}
	if !strings.Contains(fired[1].Reason, "have no declared digest") {
		t.Fatalf("second reason = %q", fired[1].Reason)
	}
}

// A rebuildable artifact's record follows its bytes without an alert.
func TestRecorderTracksRebuiltArtifactsSilently(t *testing.T) {
	r := newTestRecorder(t)
	ctx := context.Background()
	const key = "cran/bin/windows/contrib/4.5/ABCoptim_0.15.0.zip"
	r.SetOnTamper(func(db.QuarantineEvent) { t.Fatal("a tracked artifact raised an alert") })
	r.Observe(ctx, observation(key, "build-1", packagekey.BaselineTrack))
	r.Observe(ctx, observation(key, "build-2", packagekey.BaselineTrack))
	if rec := record(t, r, key); rec.SHA256 != "build-2" {
		t.Fatalf("tracked record = %+v, want the rebuilt hash", rec)
	}
}

func TestRecorderWritesNothingWithoutABaselineOrWhenDisabled(t *testing.T) {
	r := newTestRecorder(t)
	ctx := context.Background()
	r.Observe(ctx, observation("go/sumdb/sum.golang.org/tile/8/0/000", "tile", packagekey.BaselineNone))
	disabled := NewRecorder(r.db, Options{})
	disabled.Observe(ctx, observation("pypi/files/a-1.0.tar.gz", "hash", packagekey.BaselineAlert))
	var count int64
	if err := r.db.Model(&db.TamperRecord{}).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("%d baselines written, want none", count)
	}
}

func TestRecorderOnTamperPanicRecovered(t *testing.T) {
	r := newTestRecorder(t)
	ctx := context.Background()
	const key = "npm-exact-v1/dep/-/dep-2.0.0.tgz"
	r.SetOnTamper(func(db.QuarantineEvent) { panic("webhook exploded") })
	r.Observe(ctx, observation(key, "good", packagekey.BaselineAlert))
	r.Observe(ctx, observation(key, "evil", packagekey.BaselineAlert))
	if got := events(t, r, quarantine.ActionTamperDetected); len(got) != 1 {
		t.Fatalf("event not recorded before the panicking hook: %+v", got)
	}
}

// Integrity mismatches are reported once per key, Upstream and source
// within the window, whatever the baseline setting.
func TestRecorderReportsIntegrityMismatchesOncePerWindow(t *testing.T) {
	r := NewRecorder(newTestRecorder(t).db, Options{})
	ctx := context.Background()
	var hooks []cache.IntegrityMismatch
	r.SetOnIntegrity(func(_ db.QuarantineEvent, mismatch cache.IntegrityMismatch) { hooks = append(hooks, mismatch) })
	mismatch := cache.IntegrityMismatch{
		Key: "docker/hub/blobs/sha256__" + strings.Repeat("a", 64), AdapterType: "docker", Upstream: "mirror",
		Source: digest.SourceAddress, Algorithm: digest.SHA256, Want: strings.Repeat("a", 64), Got: strings.Repeat("b", 64),
	}
	r.RecordIntegrityMismatch(ctx, mismatch)
	r.RecordIntegrityMismatch(ctx, mismatch)
	otherUpstream := mismatch
	otherUpstream.Upstream = "origin"
	r.RecordIntegrityMismatch(ctx, otherUpstream)
	recorded := events(t, r, quarantine.ActionIntegrityMismatch)
	if len(hooks) != 2 || len(recorded) != 2 {
		t.Fatalf("integrity reports = %d hooks, %d events; want 2", len(hooks), len(recorded))
	}
	for _, want := range []string{mismatch.Key, "mirror", "address sha256", "not cached"} {
		if !strings.Contains(recorded[0].Reason, want) {
			t.Errorf("reason %q lacks %q", recorded[0].Reason, want)
		}
	}
}

// A baseline first recorded under another reading of the file name takes the
// identity known when the file is fetched again; the SBOM matches packages by it.
func TestRecorderConfirmationRefreshesTheIdentity(t *testing.T) {
	r := newTestRecorder(t)
	ctx := context.Background()
	const key = "conda/conda-forge/noarch/scikit-learn-1.3.0-py_0.conda"
	first := observation(key, "hashA", packagekey.BaselineAlert)
	first.Package, first.Version = "scikit", "learn"
	r.Observe(ctx, first)
	again := observation(key, "hashA", packagekey.BaselineAlert)
	again.Package, again.Version = "scikit-learn", "1.3.0"
	r.Observe(ctx, again)
	unknown := observation(key, "hashA", packagekey.BaselineAlert)
	unknown.Package, unknown.Version = "", "scikit-learn-1.3.0-py_0.conda"
	r.Observe(ctx, unknown)
	if rec := record(t, r, key); rec.Package != "scikit-learn" || rec.Version != "1.3.0" || rec.SHA256 != "hashA" {
		t.Fatalf("record = %+v", rec)
	}
}
