package quarantine

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"depsilo/internal/db"
	"depsilo/internal/quarantine/resolvers"
)

// readingBlocklist matches the readings it lists, each with its override
// state.
type readingBlocklist struct {
	matches    map[Identity]BlocklistMatch
	overridden map[Identity]bool
	err        error
	asked      []Identity
}

func (b *readingBlocklist) Check(_ context.Context, _, pkg, version string) (*BlocklistMatch, bool, error) {
	reading := Identity{Package: pkg, Version: version}
	b.asked = append(b.asked, reading)
	match, ok := b.matches[reading]
	if !ok {
		return nil, false, b.err
	}
	return &match, b.overridden[reading], nil
}

// readingSnapshot pins the readings it lists in the snapshot "golden".
type readingSnapshot struct {
	pinned map[Identity]bool
	err    error
}

func (readingSnapshot) Active() (bool, string) { return true, "golden" }

func (s readingSnapshot) Check(_ context.Context, _, pkg, version string) (SnapshotMatch, error) {
	if s.err != nil {
		return SnapshotMatch{}, s.err
	}
	return SnapshotMatch{Allowed: s.pinned[Identity{Package: pkg, Version: version}], SnapshotID: 7, SnapshotName: "golden"}, nil
}

func eventsWithAction(t *testing.T, store *Store, action string) []db.QuarantineEvent {
	t.Helper()
	var events []db.QuarantineEvent
	if err := store.db.Where("action = ?", action).Order("id").Find(&events).Error; err != nil {
		t.Fatalf("list events: %v", err)
	}
	return events
}

// Two readings of acme-demo-1.0.0-2.zip, as the PyPI adapter would pass them.
var unprovableReadings = []Identity{
	{Package: "acme-demo", Version: "1.0.0.post2"},
	{Package: "acme-demo-1-0-0", Version: "2"},
}

func newUnprovableChecker(t *testing.T) *Checker {
	t.Helper()
	// A positive release age for pypi must not matter: CheckUnprovable runs
	// only when no release-age gate requires the identity.
	return newChecker(t, Config{
		MinReleaseAgeEnabled: true,
		MinReleaseAge:        map[string]string{"pypi": "7d"},
	}, resolvers.Registry{"pypi": canned{err: resolvers.ErrNotFound}}, time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC))
}

func TestCheckUnprovableServesWithoutData(t *testing.T) {
	c := newUnprovableChecker(t)
	blocklist := &readingBlocklist{}
	c.SetBlocklist(blocklist)

	d := c.CheckUnprovable(context.Background(), "pypi", unprovableReadings, "10.0.0.1")
	if !d.Allowed || d.Code != "" {
		t.Fatalf("decision = %+v, want served", d)
	}
	if len(blocklist.asked) != len(unprovableReadings) {
		t.Fatalf("blocklist lookups = %+v, want every reading", blocklist.asked)
	}

	// Without a blocklist or a snapshot nothing can refuse it, readings or not.
	bare := newUnprovableChecker(t)
	for _, readings := range [][]Identity{unprovableReadings, nil} {
		if d := bare.CheckUnprovable(context.Background(), "pypi", readings, "10.0.0.1"); !d.Allowed {
			t.Fatalf("bare decision for %v = %+v", readings, d)
		}
	}
}

func TestCheckUnprovableRefusesAKnownMaliciousReading(t *testing.T) {
	c := newUnprovableChecker(t)
	c.SetBlocklist(&readingBlocklist{matches: map[Identity]BlocklistMatch{
		unprovableReadings[1]: {SourceID: "MAL-2026-0042", Summary: "credential stealer"},
	}})
	var hooked *db.QuarantineEvent
	c.SetOnBlock(func(ev db.QuarantineEvent) { hooked = &ev })

	d := c.CheckUnprovable(context.Background(), "pypi", unprovableReadings, "10.0.0.1")
	if d.Allowed || d.Code != CodeMaliciousBlocked {
		t.Fatalf("decision = %+v, want MALICIOUS_BLOCKED", d)
	}
	if d.Package != "acme-demo-1-0-0" || d.Version != "2" {
		t.Fatalf("decision names %s@%s, want the malicious reading", d.Package, d.Version)
	}
	for _, want := range []string{"could not be proven", "acme-demo-1-0-0@2", "MAL-2026-0042", "refusing to serve"} {
		if !strings.Contains(d.Reason, want) {
			t.Fatalf("reason %q lacks %q", d.Reason, want)
		}
	}
	events := eventsWithAction(t, c.store, ActionMalwareBlocked)
	if len(events) != 1 || events[0].Package != "acme-demo-1-0-0" || events[0].Version != "2" {
		t.Fatalf("malware events = %+v", events)
	}
	if hooked == nil || hooked.Action != ActionMalwareBlocked {
		t.Fatalf("OnBlock hook = %+v, want the malware block", hooked)
	}
}

func TestCheckUnprovableWarnModeServesAKnownMaliciousReading(t *testing.T) {
	c := newUnprovableChecker(t)
	c.SetBlocklist(&readingBlocklist{matches: map[Identity]BlocklistMatch{
		unprovableReadings[0]: {SourceID: "MAL-2026-0042", Summary: "credential stealer"},
	}})
	c.SetBlocklistMode(ModeWarn)

	d := c.CheckUnprovable(context.Background(), "pypi", unprovableReadings, "10.0.0.1")
	if !d.Allowed || !d.Warned || d.Code != CodeMaliciousBlocked {
		t.Fatalf("decision = %+v, want served with a warning", d)
	}
	if events := eventsWithAction(t, c.store, ActionMalwareWarned); len(events) != 1 || events[0].Package != "acme-demo" {
		t.Fatalf("warned events = %+v", events)
	}
}

func TestCheckUnprovableOverrideServesAndRecordsTheBypass(t *testing.T) {
	c := newUnprovableChecker(t)
	c.SetBlocklist(&readingBlocklist{
		matches:    map[Identity]BlocklistMatch{unprovableReadings[0]: {SourceID: "MAL-2026-0042", Summary: "disputed"}},
		overridden: map[Identity]bool{unprovableReadings[0]: true},
	})

	d := c.CheckUnprovable(context.Background(), "pypi", unprovableReadings, "10.0.0.1")
	if !d.Allowed || d.Warned {
		t.Fatalf("decision = %+v, want served", d)
	}
	if events := eventsWithAction(t, c.store, ActionMalwareBypassed); len(events) != 1 {
		t.Fatalf("bypass events = %+v", events)
	}
	if events := eventsWithAction(t, c.store, ActionMalwareBlocked); len(events) != 0 {
		t.Fatalf("blocked events = %+v, want none", events)
	}
}

func TestCheckUnprovableBlocklistLookupErrorServes(t *testing.T) {
	c := newUnprovableChecker(t)
	c.SetBlocklist(&readingBlocklist{err: errors.New("database is locked")})

	if d := c.CheckUnprovable(context.Background(), "pypi", unprovableReadings, "10.0.0.1"); !d.Allowed {
		t.Fatalf("decision = %+v, want served despite the lookup failure", d)
	}
}

func TestCheckUnprovableSnapshotOnlyMode(t *testing.T) {
	for _, tc := range []struct {
		name       string
		readings   []Identity
		snapshot   readingSnapshot
		allowed    bool
		reasonPart string
	}{
		{
			name:     "a reading is in the snapshot",
			readings: unprovableReadings,
			snapshot: readingSnapshot{pinned: map[Identity]bool{unprovableReadings[1]: true}},
			allowed:  true,
		},
		{
			name:       "no reading is in the snapshot",
			readings:   unprovableReadings,
			snapshot:   readingSnapshot{pinned: map[Identity]bool{}},
			reasonPart: `active snapshot "golden"`,
		},
		{
			name:       "the filename has no reading",
			readings:   []Identity{{Package: "acme"}},
			snapshot:   readingSnapshot{pinned: map[Identity]bool{}},
			reasonPart: "names no package version",
		},
		{
			name:       "membership cannot be verified",
			readings:   unprovableReadings,
			snapshot:   readingSnapshot{err: errors.New("database is locked")},
			reasonPart: "could not be verified",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := newUnprovableChecker(t)
			c.SetBlocklist(&readingBlocklist{})
			c.SetSnapshotGate(tc.snapshot)

			d := c.CheckUnprovable(context.Background(), "pypi", tc.readings, "10.0.0.1")
			events := eventsWithAction(t, c.store, ActionSnapshotBlocked)
			if tc.allowed {
				if !d.Allowed || len(events) != 0 {
					t.Fatalf("decision = %+v events = %+v, want served without an event", d, events)
				}
				return
			}
			if d.Allowed || d.Code != CodeSnapshotBlocked || !strings.Contains(d.Reason, tc.reasonPart) {
				t.Fatalf("decision = %+v, want SNAPSHOT_BLOCKED mentioning %q", d, tc.reasonPart)
			}
			if len(events) != 1 {
				t.Fatalf("snapshot events = %+v, want one", events)
			}
		})
	}
}

// inactiveSnapshot is the gate of a store with no active snapshot, as
// production installs it whether or not snapshot-only mode is on: it allows
// every coordinate.
type inactiveSnapshot struct{}

func (inactiveSnapshot) Active() (bool, string) { return false, "" }

func (inactiveSnapshot) Check(context.Context, string, string, string) (SnapshotMatch, error) {
	return SnapshotMatch{Allowed: true}, nil
}

// Without an active snapshot, a filename with no reading is served: there is
// no explicit reason to refuse it, whether or not the blocklist is enabled.
func TestCheckUnprovableServesAFilenameWithoutReadingsWithoutASnapshot(t *testing.T) {
	c := newUnprovableChecker(t)
	c.SetBlocklist(&readingBlocklist{})
	c.SetSnapshotGate(inactiveSnapshot{})

	for _, readings := range [][]Identity{nil, {{Package: "numpy"}}, unprovableReadings} {
		if d := c.CheckUnprovable(context.Background(), "pypi", readings, "10.0.0.1"); !d.Allowed || d.Code != "" {
			t.Fatalf("decision for %v = %+v, want served", readings, d)
		}
	}
	if events := eventsWithAction(t, c.store, ActionSnapshotBlocked); len(events) != 0 {
		t.Fatalf("snapshot events = %+v, want none", events)
	}
}

// A known-malicious reading is refused before snapshot membership is asked,
// as step 0 precedes step 0.5 in Check.
func TestCheckUnprovableBlocklistPrecedesTheSnapshot(t *testing.T) {
	c := newUnprovableChecker(t)
	c.SetBlocklist(&readingBlocklist{matches: map[Identity]BlocklistMatch{
		unprovableReadings[0]: {SourceID: "MAL-2026-0042", Summary: "worm"},
	}})
	c.SetSnapshotGate(readingSnapshot{pinned: map[Identity]bool{unprovableReadings[0]: true}})

	if d := c.CheckUnprovable(context.Background(), "pypi", unprovableReadings, "10.0.0.1"); d.Allowed || d.Code != CodeMaliciousBlocked {
		t.Fatalf("decision = %+v, want MALICIOUS_BLOCKED", d)
	}
}
