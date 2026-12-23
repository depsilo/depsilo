package quarantine

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"depsilo/internal/db"
)

func newQuarantineDB(t *testing.T) *gorm.DB {
	t.Helper()
	d, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open in-memory sqlite: %v", err)
	}
	sqlDB, err := d.DB()
	if err != nil {
		t.Fatalf("get sql.DB: %v", err)
	}
	// :memory: SQLite gives each pool connection its own db — pin
	// to one so the migrated schema is visible across goroutines.
	sqlDB.SetMaxOpenConns(1)
	if err := d.AutoMigrate(&db.ApprovedVersion{}, &db.QuarantineEvent{}); err != nil {
		t.Fatalf("automigrate: %v", err)
	}
	return d
}

// publishedAt is source-bound release evidence with the given publish time.
func publishedAt(publishAt time.Time) Provenance {
	return Provenance{SourceID: "test-source", PublishAt: publishAt}
}

// newChecker builds a Checker wired to an in-memory DB. `now` is fixed so age
// calculations are deterministic.
func newChecker(t *testing.T, cfg Config, now time.Time) *Checker {
	t.Helper()
	ageGateEnabled := cfg.MinReleaseAgeEnabled
	// NewPolicy rejects a positive threshold for an ecosystem without bound
	// provenance. Checker tests bind every ecosystem, so the decision engine is
	// covered independently of what the composition root binds.
	cfg.MinReleaseAgeEnabled = false
	p, err := NewPolicy(cfg)
	if err != nil {
		t.Fatalf("NewPolicy: %v", err)
	}
	p.ageGateEnabled = ageGateEnabled
	p.sourceProvenanceBound = func(string) bool { return true }
	store := NewStore(newQuarantineDB(t))
	c, err := NewChecker(p, store)
	if err != nil {
		t.Fatalf("NewChecker: %v", err)
	}
	c.now = func() time.Time { return now }
	return c
}

func TestChecker_RejectsServeLastEligible(t *testing.T) {
	// Option B locked-in 2026-06-29: serve_last_eligible isn't
	// implemented; NewChecker must reject it at construction so the
	// operator hears about it at startup, not silently when a
	// quarantine fires.
	p, err := NewPolicy(Config{Mode: "serve_last_eligible"})
	if err != nil {
		t.Fatalf("NewPolicy: %v", err)
	}
	_, err = NewChecker(p, nil)
	if err == nil {
		t.Fatal("NewChecker accepted serve_last_eligible; should reject until implemented")
	}
	if !strings.Contains(err.Error(), "serve_last_eligible") {
		t.Errorf("error message should name the mode; got %v", err)
	}
}

func TestChecker_CheckWithProvenanceUsesAuthenticatedTimestamp(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"npm": "168h"},
	}, now)
	const sourceID = "c291cmNlLWJvdW5kLW5wbQ"

	t.Run("young version blocked", func(t *testing.T) {
		d := c.CheckWithProvenance(context.Background(), "npm", "fixture", "1.0.0", "", Provenance{
			SourceID:  sourceID,
			PublishAt: now.Add(-time.Hour),
		})
		if d.Allowed || d.Code != CodeQuarantined {
			t.Fatalf("decision = %#v, want blocked quarantine", d)
		}
		if !strings.Contains(d.Reason, "source "+sourceID[:12]) {
			t.Fatalf("reason = %q, want source-bound explanation", d.Reason)
		}
	})

	t.Run("old version allowed", func(t *testing.T) {
		d := c.CheckWithProvenance(context.Background(), "npm", "fixture", "2.0.0", "", Provenance{
			SourceID:  sourceID,
			PublishAt: now.Add(-30 * 24 * time.Hour),
		})
		if !d.Allowed || d.Threshold != 168*time.Hour {
			t.Fatalf("decision = %#v, want allowed with threshold", d)
		}
	})

	t.Run("missing publish time fails closed", func(t *testing.T) {
		d := c.CheckWithProvenance(context.Background(), "npm", "fixture", "3.0.0", "", Provenance{
			SourceID: sourceID,
		})
		if d.Allowed || !strings.Contains(d.Reason, "source-bound publish time") {
			t.Fatalf("decision = %#v, want fail-closed missing-provenance block", d)
		}
	})

	t.Run("missing source fails closed", func(t *testing.T) {
		d := c.CheckWithProvenance(context.Background(), "npm", "fixture", "4.0.0", "", Provenance{
			PublishAt: now.Add(-time.Hour),
		})
		if d.Allowed {
			t.Fatalf("decision = %#v, want fail-closed missing-source block", d)
		}
	})
}

func TestChecker_DependencySetSkipsReleaseAgeButNotBlocklist(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"pypi": "168h"},
	}, now)
	set := Provenance{SourceID: "distribution:python@v1", Kind: ProvenanceKindDependencySet}
	if d := c.CheckWithProvenance(context.Background(), "pypi", "fixture", "1.0.0", "", set); !d.Allowed {
		t.Fatalf("activated dependency set without a publish time was refused: %#v", d)
	}
	c.SetBlocklist(fakeBlocklist{match: &BlocklistMatch{SourceID: "MAL-2026-9999", Summary: "credential stealer"}})
	if d := c.CheckWithProvenance(context.Background(), "pypi", "fixture", "1.0.0", "", set); d.Allowed || d.Code != CodeMaliciousBlocked {
		t.Fatalf("known-malicious version in a dependency set = %#v, want blocked", d)
	}
}

func TestChecker_EcosystemDisabled(t *testing.T) {
	// Empty config defaults the entire age gate off.
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	c := newChecker(t, Config{}, now)
	d := c.Check(context.Background(), "go", "github.com/x/y", "v1.0.0", "127.0.0.1")
	if !d.Allowed {
		t.Errorf("go ecosystem (threshold 0) should always allow; got %+v", d)
	}
	if d.Threshold != 0 {
		t.Errorf("threshold = %v, want 0", d.Threshold)
	}
}

func TestChecker_ExplicitDisableSkipsPositiveThreshold(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: false,
		MinReleaseAge:        map[string]string{"npm": "7d"},
	}, now)

	d := c.CheckWithProvenance(context.Background(), "npm", "fresh-package", "1.0.0", "127.0.0.1", publishedAt(now))
	if !d.Allowed || d.Threshold != 0 {
		t.Fatalf("disabled gate decision = %+v, want allowed with zero threshold", d)
	}
}

func TestChecker_BlocksUnderThreshold(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	// Published 2 days ago, threshold 7d → block.
	published := now.Add(-2 * 24 * time.Hour)
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"npm": "7d"},
	}, now)
	var fired []db.QuarantineEvent
	c.SetOnBlock(func(ev db.QuarantineEvent) {
		fired = append(fired, ev)
	})

	d := c.CheckWithProvenance(context.Background(), "npm", "lodash", "4.17.21", "10.0.0.1", publishedAt(published))
	if d.Allowed {
		t.Fatalf("expected Block; got %+v", d)
	}
	if len(fired) != 1 {
		t.Fatalf("OnBlock fired %d times, want 1", len(fired))
	}
	if fired[0].Action != ActionBlocked {
		t.Errorf("hook saw action %q, want %q", fired[0].Action, ActionBlocked)
	}
	if fired[0].Package != "lodash" || fired[0].Version != "4.17.21" {
		t.Errorf("hook saw wrong triple: %+v", fired[0])
	}
	if d.AgeAtCall != 2*24*time.Hour {
		t.Errorf("AgeAtCall = %v, want 48h", d.AgeAtCall)
	}
	if d.Threshold != 7*24*time.Hour {
		t.Errorf("Threshold = %v, want 168h", d.Threshold)
	}
	if !strings.Contains(d.Reason, "lodash") || !strings.Contains(d.Reason, "4.17.21") {
		t.Errorf("Reason should name package and version; got %q", d.Reason)
	}
}

// An event's zero age means unknown, so a version seen this very moment, such
// as an image's first pull, is recorded as one second old.
func TestCheckerEventAgeTellsJustReleasedFromUnknown(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"docker": "7d"},
		FailClosed:           new(true),
	}, now)
	var ages []int64
	c.SetOnBlock(func(ev db.QuarantineEvent) { ages = append(ages, ev.AgeAtCall) })
	c.CheckWithProvenance(context.Background(), "docker", "library/alpine", "3.20", "", publishedAt(now))
	c.CheckWithProvenance(context.Background(), "docker", "library/alpine", "3.20", "", Provenance{})
	if !slices.Equal(ages, []int64{1, 0}) {
		t.Fatalf("event ages = %v, want 1 for a version seen now and 0 for an unknown age", ages)
	}
}

func TestChecker_AllowsOverThreshold(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	// Published 30 days ago, threshold 7d → allow.
	published := now.Add(-30 * 24 * time.Hour)
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"npm": "7d"},
	}, now)
	called := false
	c.SetOnBlock(func(_ db.QuarantineEvent) { called = true })

	d := c.CheckWithProvenance(context.Background(), "npm", "react", "18.0.0", "", publishedAt(published))
	if !d.Allowed {
		t.Fatalf("expected Allow; got %+v", d)
	}
	if called {
		t.Error("OnBlock should NOT fire on an Allow decision")
	}
}

func TestChecker_AllowlistBypass(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	// Published 1 minute ago — would normally be blocked.
	published := now.Add(-1 * time.Minute)
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"npm": "7d"},
		Allow:                []string{"npm:@scope/internal-*"},
	}, now)

	d := c.CheckWithProvenance(context.Background(), "npm", "@scope/internal-utils", "1.0.0", "", publishedAt(published))
	if !d.Allowed {
		t.Fatalf("allow-list should bypass; got %+v", d)
	}
	if !strings.Contains(d.Reason, "allow-list") {
		t.Errorf("Reason should mention allow-list; got %q", d.Reason)
	}
	// Allow-list bypass must record an ActionBypassed event so
	// security review can see what got past the wall.
	if !hasEvent(t, c.store, ActionBypassed) {
		t.Error("expected ActionBypassed event recorded")
	}
}

func TestChecker_AdminApprovalBypass(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	published := now.Add(-1 * time.Hour)
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"npm": "7d"},
	}, now)

	// Pre-approve via the store (simulating an admin action).
	if err := c.store.Approve(context.Background(), "npm", "lodash", "4.17.99", "operator approved for hotfix", 7); err != nil {
		t.Fatalf("Approve: %v", err)
	}

	d := c.CheckWithProvenance(context.Background(), "npm", "lodash", "4.17.99", "", publishedAt(published))
	if !d.Allowed {
		t.Fatalf("admin-approved version should pass; got %+v", d)
	}
	// IsApproved bypass must NOT record another event — the approval
	// itself was recorded when the admin created it (Store.Approve
	// records ActionApproved). A second event per fetch would flood
	// the audit table on every install.
	if hasEventForVersion(t, c.store, "lodash", "4.17.99", ActionBypassed) {
		t.Error("admin-approval bypass should NOT record ActionBypassed (Store.Approve already recorded ActionApproved)")
	}
}

func TestChecker_MissingProvenance_FailClosed_Blocks(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	failClosed := true
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"npm": "7d"},
		FailClosed:           &failClosed,
	}, now)

	const reason = "version 1.0 of ghostpkg has no source-bound publish time from its authenticated upstream; quarantine is configured to fail-closed"
	d := c.CheckWithProvenance(context.Background(), "npm", "ghostpkg", "1.0", "", Provenance{SourceID: "test-source"})
	if d.Allowed || d.Code != CodeQuarantined || d.Reason != reason {
		t.Fatalf("decision = %+v, want a refusal with reason %q", d, reason)
	}
	if !hasEvent(t, c.store, ActionBlocked) {
		t.Error("expected ActionBlocked event recorded")
	}

	// A check that presents no provenance at all is refused the same way.
	d = c.Check(context.Background(), "npm", "ghostpkg", "1.0", "")
	if d.Allowed || d.Code != CodeQuarantined || d.Reason != reason {
		t.Fatalf("decision without provenance = %+v, want a refusal with reason %q", d, reason)
	}
}

func TestChecker_MissingProvenance_FailOpen_Allows(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	failOpen := false
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"npm": "7d"},
		FailClosed:           &failOpen,
	}, now)

	d := c.CheckWithProvenance(context.Background(), "npm", "ghostpkg", "1.0", "", Provenance{SourceID: "test-source"})
	if !d.Allowed || d.Warned {
		t.Errorf("missing publish time + FailClosed=false should allow without a warning; got %+v", d)
	}
	if hasEvent(t, c.store, ActionBlocked) || hasEvent(t, c.store, ActionWarned) {
		t.Error("fail-open must not record an event")
	}
}

func TestChecker_UnsupportedEcosystemPositiveThresholdIsRejectedAtStartup(t *testing.T) {
	failClosed := true
	_, err := NewPolicy(Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"exotic": "1d"}, // no adapter binds its publish time
		FailClosed:           &failClosed,
	})
	if err == nil || !strings.Contains(err.Error(), "not supported safely") {
		t.Fatalf("NewPolicy unsupported positive threshold error = %v", err)
	}
}

func TestChecker_EmptyVersion_Allows(t *testing.T) {
	// Adapter handlers should only call Check on per-version fetches.
	// Defense-in-depth: if a caller passes an empty version, allow +
	// log rather than block, since blocking would be the user-hostile
	// default for a bug in our caller.
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"npm": "7d"},
	}, now)

	d := c.CheckWithProvenance(context.Background(), "npm", "lodash", "", "", publishedAt(now))
	if !d.Allowed {
		t.Errorf("empty version should not block; got %+v", d)
	}
}

func TestChecker_OnBlockHookPanicIsRecovered(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	published := now.Add(-2 * 24 * time.Hour)
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"npm": "7d"},
	}, now)

	c.SetOnBlock(func(_ db.QuarantineEvent) { panic("synthetic") })
	// Must NOT panic — recover inside checker keeps the gating
	// decision honest even when an OnBlock implementation misbehaves.
	d := c.CheckWithProvenance(context.Background(), "npm", "x", "1.0", "", publishedAt(published))
	if d.Allowed {
		t.Errorf("expected Block; got %+v", d)
	}
}

func TestChecker_FormatAge(t *testing.T) {
	cases := []struct {
		d    time.Duration
		want string
	}{
		{2 * 24 * time.Hour, "2d"},
		{2*24*time.Hour + 5*time.Hour, "2d 5h"},
		{3 * time.Hour, "3h"},
		{3*time.Hour + 15*time.Minute, "3h 15m"},
		{45 * time.Minute, "45m"},
		{30 * time.Second, "30s"},
		{-2 * 24 * time.Hour, "2d"}, // negative → absolute
	}
	for _, c := range cases {
		if got := formatAge(c.d); got != c.want {
			t.Errorf("formatAge(%v) = %q, want %q", c.d, got, c.want)
		}
	}
}

// ── helpers ────────────────────────────────────────────────────────

func hasEvent(t *testing.T, store *Store, action string) bool {
	t.Helper()
	var count int64
	if err := store.db.Model(&db.QuarantineEvent{}).Where("action = ?", action).Count(&count).Error; err != nil {
		t.Fatalf("count events: %v", err)
	}
	return count > 0
}

func hasEventForVersion(t *testing.T, store *Store, pkg, version, action string) bool {
	t.Helper()
	var count int64
	if err := store.db.Model(&db.QuarantineEvent{}).
		Where("package = ? AND version = ? AND action = ?", pkg, version, action).
		Count(&count).Error; err != nil {
		t.Fatalf("count events: %v", err)
	}
	return count > 0
}

// ── Step 0: known-malicious blocklist ─────────────────────────────

// fakeBlocklist is a canned Blocklist implementation.
type fakeBlocklist struct {
	match      *BlocklistMatch
	overridden bool
	err        error
}

func (f fakeBlocklist) Check(_ context.Context, _, _, _ string) (*BlocklistMatch, bool, error) {
	return f.match, f.overridden, f.err
}

func TestChecker_MalwareBlocksBeforeEverything(t *testing.T) {
	now := time.Date(2026, 7, 9, 12, 0, 0, 0, time.UTC)
	// Allow-list matches AND the ecosystem has threshold 0 — both
	// would normally allow. The malware match must win regardless.
	c := newChecker(t, Config{
		Allow: []string{"go:github.com/evil/*"},
	}, now)
	c.SetBlocklist(fakeBlocklist{match: &BlocklistMatch{SourceID: "MAL-2026-9999", Summary: "credential stealer"}})

	var hookFired *db.QuarantineEvent
	c.SetOnBlock(func(ev db.QuarantineEvent) { hookFired = &ev })

	d := c.Check(context.Background(), "go", "github.com/evil/mod", "v1.0.0", "10.0.0.1")
	if d.Allowed {
		t.Fatalf("known-malicious version served: %+v", d)
	}
	if d.Code != CodeMaliciousBlocked {
		t.Errorf("Code = %q, want %q", d.Code, CodeMaliciousBlocked)
	}
	if !strings.Contains(d.Reason, "MAL-2026-9999") {
		t.Errorf("reason should cite the advisory: %q", d.Reason)
	}
	if hookFired == nil || hookFired.Action != ActionMalwareBlocked {
		t.Errorf("OnBlock hook: %+v", hookFired)
	}
}

func TestChecker_MalwareWarnModeServesAndRecords(t *testing.T) {
	now := time.Date(2026, 7, 9, 12, 0, 0, 0, time.UTC)
	c := newChecker(t, Config{}, now)
	c.SetBlocklist(fakeBlocklist{match: &BlocklistMatch{SourceID: "MAL-2026-9999", Summary: "credential stealer"}})
	c.SetBlocklistMode(ModeWarn)

	var hookFired *db.QuarantineEvent
	c.SetOnBlock(func(ev db.QuarantineEvent) { hookFired = &ev })

	d := c.Check(context.Background(), "npm", "evil", "1.0.0", "10.0.0.1")
	if !d.Allowed || !d.Warned {
		t.Fatalf("warn mode should allow and mark warned: %+v", d)
	}
	if d.Code != CodeMaliciousBlocked {
		t.Errorf("Code = %q, want %q", d.Code, CodeMaliciousBlocked)
	}
	if !hasEvent(t, c.store, ActionMalwareWarned) {
		t.Error("expected ActionMalwareWarned event recorded")
	}
	if hookFired != nil {
		t.Errorf("warn mode must not fire OnBlock hook: %+v", hookFired)
	}
}

func TestChecker_AgeWarnModeServesAndRecords(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	published := now.Add(-24 * time.Hour)
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		Mode:                 "warn",
		MinReleaseAge:        map[string]string{"npm": "7d"},
	}, now)

	d := c.CheckWithProvenance(context.Background(), "npm", "lodash", "4.17.99", "10.0.0.1", publishedAt(published))
	if !d.Allowed || !d.Warned {
		t.Fatalf("warn mode should allow and mark warned: %+v", d)
	}
	if d.Code != CodeQuarantined {
		t.Errorf("Code = %q, want %q", d.Code, CodeQuarantined)
	}
	if !hasEvent(t, c.store, ActionWarned) {
		t.Error("expected ActionWarned event recorded")
	}
}

func TestChecker_AgeWarnModeFailClosedServes(t *testing.T) {
	now := time.Date(2026, 6, 29, 12, 0, 0, 0, time.UTC)
	failClosed := true
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		Mode:                 "warn",
		MinReleaseAge:        map[string]string{"npm": "7d"},
		FailClosed:           &failClosed,
	}, now)

	d := c.CheckWithProvenance(context.Background(), "npm", "ghostpkg", "1.0.0", "10.0.0.1", Provenance{SourceID: "test-source"})
	if !d.Allowed || !d.Warned {
		t.Fatalf("warn mode should allow a missing publish time and mark warned: %+v", d)
	}
	if !hasEvent(t, c.store, ActionWarned) {
		t.Error("expected ActionWarned event recorded for a missing publish time")
	}
}

func TestChecker_MalwareOverrideFallsThroughToQuarantine(t *testing.T) {
	now := time.Date(2026, 7, 9, 12, 0, 0, 0, time.UTC)
	// Override exempts from the malware block — but the version is
	// also 1 day old with a 7d threshold, so quarantine still blocks.
	published := now.Add(-24 * time.Hour)
	c := newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"npm": "7d"},
	}, now)
	c.SetBlocklist(fakeBlocklist{
		match:      &BlocklistMatch{SourceID: "MAL-2026-8888", Summary: "false positive"},
		overridden: true,
	})

	d := c.CheckWithProvenance(context.Background(), "npm", "disputed-pkg", "2.0.0", "10.0.0.1", publishedAt(published))
	if d.Allowed {
		t.Fatalf("override must not exempt from the age quarantine: %+v", d)
	}
	if d.Code != CodeQuarantined {
		t.Errorf("Code = %q, want %q (quarantine, not malware)", d.Code, CodeQuarantined)
	}
}

func TestChecker_MalwareOverrideLookupErrorBlocks(t *testing.T) {
	now := time.Date(2026, 7, 9, 12, 0, 0, 0, time.UTC)
	c := newChecker(t, Config{}, now)
	// Confirmed match + failed override lookup → block (the safe
	// direction for malware).
	c.SetBlocklist(fakeBlocklist{
		match:      &BlocklistMatch{SourceID: "MAL-2026-7777", Summary: "worm"},
		overridden: true, // claims overridden, but err says the lookup failed
		err:        errors.New("db locked"),
	})
	d := c.Check(context.Background(), "go", "github.com/x/y", "v1.0.0", "10.0.0.1")
	if d.Allowed || d.Code != CodeMaliciousBlocked {
		t.Errorf("match + override-lookup error must block: %+v", d)
	}
}

func TestChecker_BlocklistLookupErrorDegrades(t *testing.T) {
	now := time.Date(2026, 7, 9, 12, 0, 0, 0, time.UTC)
	c := newChecker(t, Config{}, now)
	// No match + lookup error → degrade: the request proceeds through
	// the rest of the chain (threshold 0 here → allow).
	c.SetBlocklist(fakeBlocklist{err: errors.New("db unavailable")})
	d := c.Check(context.Background(), "go", "github.com/x/y", "v1.0.0", "10.0.0.1")
	if !d.Allowed {
		t.Errorf("blocklist DB error must not take the proxy down: %+v", d)
	}
}
