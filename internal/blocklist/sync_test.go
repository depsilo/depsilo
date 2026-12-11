package blocklist

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/http"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
	"gorm.io/gorm"

	"depsilo/internal/db"
)

const malAllVersions = `{
	"id": "MAL-2026-1111",
	"summary": "evil-pkg is a credential stealer",
	"aliases": ["GHSA-aaaa-bbbb-cccc"],
	"modified": "2026-07-01T00:00:00Z",
	"affected": [{
		"package": {"ecosystem": "npm", "name": "Evil-Pkg"},
		"ranges": [{"type": "SEMVER", "events": [{"introduced": "0"}]}]
	}]
}`

const malWithdrawn = `{
	"id": "MAL-2026-4444",
	"summary": "retracted false positive against a legit package",
	"modified": "2026-07-01T00:00:00Z",
	"withdrawn": "2026-07-02T00:00:00Z",
	"affected": [{
		"package": {"ecosystem": "npm", "name": "vindicated-pkg"},
		"ranges": [{"type": "SEMVER", "events": [{"introduced": "0"}]}]
	}]
}`

// The fsevents shape: compromised window bounded by a fixed event, no
// explicit version enumeration. Importing this as all-versions would
// 451 every clean release.
const malBoundedFixed = `{
	"id": "MAL-2026-5555",
	"summary": "fsevents-shaped advisory: compromised then fixed",
	"modified": "2026-07-01T00:00:00Z",
	"affected": [{
		"package": {"ecosystem": "npm", "name": "was-compromised"},
		"ranges": [{"type": "SEMVER", "events": [{"introduced": "1.0.0"}, {"fixed": "1.2.11"}]}]
	}]
}`

// testClock is a settable clock for the Syncer's schedule.
type testClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *testClock) advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

// newTestSyncer builds a Syncer over the fake bucket with small sizes and a
// test clock.
func newTestSyncer(t *testing.T, store *Store, fake *fakeOSV, served ...string) (*Syncer, *testClock) {
	t.Helper()
	clock := &testClock{now: time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)}
	s, err := NewSyncer(store, Options{Source: fake.server.URL, Client: fake.server.Client(), Served: served, Now: clock.Now})
	if err != nil {
		t.Fatal(err)
	}
	s.cfg = testTuning()
	return s, clock
}

// drain runs passes until no work is due now.
func drain(t *testing.T, s *Syncer, startup bool) {
	t.Helper()
	ctx := context.Background()
	for range 50 {
		next := s.pass(ctx, startup)
		startup = false
		if next.After(s.now()) {
			return
		}
	}
	t.Fatal("work stayed due after 50 passes")
}

func feedState(t *testing.T, store *Store, ecosystem string) db.BlocklistFeed {
	t.Helper()
	states, err := store.FeedStates(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return states[ecosystem]
}

func blocked(t *testing.T, store *Store, ecosystem, pkg string) bool {
	t.Helper()
	match, _, err := store.Check(context.Background(), ecosystem, pkg, "1.0.0")
	if err != nil {
		t.Fatal(err)
	}
	return match != nil
}

// importNPM imports the fake bucket's npm data through first use.
func importNPM(t *testing.T, store *Store, fake *fakeOSV, served ...string) (*Syncer, *testClock) {
	t.Helper()
	if len(served) == 0 {
		served = []string{"npm"}
	}
	s, clock := newTestSyncer(t, store, fake, served...)
	s.NoteUse("npm")
	drain(t, s, true)
	if st := feedState(t, store, "npm"); st.ImportedAt == nil || st.LastError != "" {
		t.Fatalf("npm state after the import = %+v", st)
	}
	return s, clock
}

func TestFirstUseActivatesOnlyThatEcosystem(t *testing.T) {
	fake := newFakeOSV(t)
	for _, osv := range []string{"npm", "PyPI", "Maven"} {
		fake.putMAL(osv, "MAL-"+osv, "evil", time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC))
		fake.publish(osv)
	}
	store := testStore(t)
	s, _ := newTestSyncer(t, store, fake, "npm", "pypi", "maven")
	// Nothing is used yet: nothing is requested.
	drain(t, s, true)
	if requests := fake.requestLog(); len(requests) != 0 {
		t.Fatalf("an unused instance sent %v", requests)
	}
	s.NoteUse("cargo")       // not served
	s.NoteUse("huggingface") // no dataset
	s.NoteUse("npm")
	drain(t, s, false)
	for _, request := range fake.requestLog() {
		if !strings.Contains(request, " npm/") {
			t.Fatalf("an unused ecosystem was requested: %s", request)
		}
	}
	npm, pypi := feedState(t, store, "npm"), feedState(t, store, "pypi")
	if npm.ActivatedAt == nil || npm.ImportedAt == nil || pypi.ActivatedAt != nil {
		t.Fatalf("states = npm %+v, pypi %+v", npm, pypi)
	}
	if !blocked(t, store, "npm", "evil") || blocked(t, store, "pypi", "evil") {
		t.Fatal("only npm's data should be imported")
	}
	// Activation survives a restart.
	fake.resetCounters()
	restarted, _ := newTestSyncer(t, store, fake, "npm", "pypi", "maven")
	drain(t, restarted, true)
	if fake.requestCount("npm/modified_id.csv") != 1 || fake.requestCount("PyPI/modified_id.csv") != 0 {
		t.Fatalf("after a restart: %v", fake.requestLog())
	}
}

func TestTriggerActivatesEveryServedEcosystem(t *testing.T) {
	fake := newFakeOSV(t)
	for _, osv := range []string{"npm", "PyPI"} {
		fake.putMAL(osv, "MAL-"+osv, "evil", time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC))
		fake.publish(osv)
	}
	store := testStore(t)
	s, _ := newTestSyncer(t, store, fake, "npm", "pypi")
	if err := s.Trigger("huggingface", false); !errors.Is(err, ErrUnknownEcosystem) {
		t.Fatalf("Trigger(huggingface) = %v", err)
	}
	if err := s.Trigger("cargo", false); !errors.Is(err, ErrNotServed) {
		t.Fatalf("Trigger(cargo) = %v", err)
	}
	if err := s.Trigger("", false); err != nil {
		t.Fatal(err)
	}
	drain(t, s, false)
	if !blocked(t, store, "npm", "evil") || !blocked(t, store, "pypi", "evil") {
		t.Fatal("Sync now did not import every served ecosystem")
	}
	status, err := s.Status(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	states := make(map[string]string)
	for _, ecosystem := range status.Ecosystems {
		states[ecosystem.Ecosystem] = ecosystem.State
	}
	if states["npm"] != StateCurrent || states["pypi"] != StateCurrent || states["cargo"] != StateNotServed || len(status.Ecosystems) != len(SyncedEcosystems()) {
		t.Fatalf("status states = %v", states)
	}
}

// The setup re-exec and every restart send only conditional requests once
// an ecosystem is imported: nothing is downloaded twice.
func TestRestartSendsOnlyConditionalRequests(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 20, 30)
	store := testStore(t)
	importNPM(t, store, fake)
	fake.resetCounters()
	restarted, _ := newTestSyncer(t, store, fake, "npm")
	drain(t, restarted, true)
	log := fake.requestLog()
	if len(log) != 1 || !strings.HasPrefix(log[0], "GET npm/modified_id.csv") || fake.totalBytes() != 0 {
		t.Fatalf("restart sent %v (%d bytes), want one conditional feed request answered 304", log, fake.totalBytes())
	}
}

func TestHeadCheckFetchesOnlyNewerMALRecords(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 20, 30)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	later := time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC)
	fake.putMAL("npm", "MAL-2026-9001", "fresh-evil", later)
	fake.put("npm", "GHSA-9001", `{"id":"GHSA-9001","modified":"2026-12-09T00:00:00Z"}`, later)
	fake.publish("npm")
	fake.resetCounters()
	clock.advance(time.Hour)
	drain(t, s, false)
	if !blocked(t, store, "npm", "fresh-evil") {
		t.Fatal("the new advisory was not applied")
	}
	if fake.requestCount("npm/MAL-2026-9001.json") != 1 || fake.requestCount("npm/GHSA-9001.json") != 0 || fake.requestCount("npm/all.zip") != 0 {
		t.Fatalf("requests = %v", fake.requestLog())
	}
	if feed := int64(len(fake.version("npm").feed)); fake.bytesOf("npm/modified_id.csv") >= feed {
		t.Fatalf("the head check read the whole %d-byte feed", feed)
	}
	// Nothing changed since: the next check costs one 304.
	fake.resetCounters()
	clock.advance(time.Hour)
	drain(t, s, false)
	if log := fake.requestLog(); len(log) != 1 || fake.totalBytes() != 0 {
		t.Fatalf("an unchanged check sent %v", log)
	}
}

func TestWithdrawalUnblocksAndARestampWritesNoRow(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	writes := countWrites(t, store.db)
	// A re-stamp only moves the version.
	restamped := time.Date(2026, 12, 9, 1, 0, 0, 0, time.UTC)
	fake.putMAL("npm", "MAL-2026-0003", "evil-0003", restamped)
	fake.publish("npm")
	clock.advance(time.Hour)
	drain(t, s, false)
	if n := writes.Load(); n != 0 {
		t.Fatalf("a re-stamp made %d row writes", n)
	}
	if entry := ledgerOf(t, store, "npm")["MAL-2026-0003"]; entry.Modified != restamped.UnixNano() {
		t.Fatalf("ledger = %+v, want the re-stamped version", entry)
	}
	// A withdrawal unblocks the package.
	withdrawn := restamped.Add(time.Hour)
	fake.put("npm", "MAL-2026-0004", withdrawnJSON("MAL-2026-0004", "npm", "evil-0004", withdrawn), withdrawn)
	fake.publish("npm")
	clock.advance(time.Hour)
	drain(t, s, false)
	if blocked(t, store, "npm", "evil-0004") {
		t.Fatal("a withdrawn advisory still blocks")
	}
}

// An edge cache can answer an older feed and older records after newer ones.
// Versions only move forward, so a stale copy never undoes a change.
func TestVersionsNeverRegress(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	withdrawn := time.Date(2026, 12, 9, 2, 0, 0, 0, time.UTC)
	fake.put("npm", "MAL-2026-0005", withdrawnJSON("MAL-2026-0005", "npm", "evil-0005", withdrawn), withdrawn)
	fake.publish("npm")
	clock.advance(time.Hour)
	drain(t, s, false)
	if blocked(t, store, "npm", "evil-0005") {
		t.Fatal("the withdrawal was not applied")
	}
	// Every other request now answers the previous version.
	fake.mu.Lock()
	fake.flap["npm"] = true
	fake.mu.Unlock()
	for range 6 {
		fake.mu.Lock()
		// Make sure the stale version is the one answered.
		fake.current["npm"], fake.previous["npm"] = fake.previous["npm"], fake.current["npm"]
		fake.mu.Unlock()
		clock.advance(time.Hour)
		drain(t, s, false)
		if blocked(t, store, "npm", "evil-0005") {
			t.Fatal("a stale copy re-applied a withdrawn advisory")
		}
	}
	if entry := ledgerOf(t, store, "npm")["MAL-2026-0005"]; entry.Outcome != outcomeWithdrawn || entry.Modified != withdrawn.UnixNano() {
		t.Fatalf("ledger = %+v", entry)
	}
	// A full check of a stale copy deletes nothing either.
	fake.remove("npm", "MAL-2026-0006")
	fake.publish("npm")
	fake.mu.Lock()
	fake.flap["npm"] = false
	fake.current["npm"], fake.previous["npm"] = fake.previous["npm"], fake.current["npm"]
	fake.mu.Unlock()
	clock.advance(8 * 24 * time.Hour)
	drain(t, s, false)
	if !blocked(t, store, "npm", "evil-0006") {
		t.Fatal("a full check of a stale feed deleted an advisory")
	}
}

func TestUnresolvedRecordHoldsTheCursorThenTheFullCheckRetriesIt(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	line := time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC)
	fake.putMAL("npm", "MAL-2026-7777", "late-evil", line)
	fake.publish("npm")
	fake.mu.Lock()
	fake.status["npm/MAL-2026-7777.json"] = 404
	fake.mu.Unlock()
	for run := 1; run <= unresolvedRuns; run++ {
		clock.advance(time.Hour)
		drain(t, s, false)
		st := feedState(t, store, "npm")
		if run < unresolvedRuns && (st.DataAsOf == nil || !st.DataAsOf.Before(line) || st.FeedETag != "") {
			t.Fatalf("run %d: cursor %v, etag %q; want the cursor held before the line and no validators", run, st.DataAsOf, st.FeedETag)
		}
		if run == unresolvedRuns && (st.DataAsOf.Before(line) || st.FeedETag == "") {
			t.Fatalf("run %d: cursor %v, etag %q; want the record released", run, st.DataAsOf, st.FeedETag)
		}
	}
	if _, recorded := ledgerOf(t, store, "npm")["MAL-2026-7777"]; recorded {
		t.Fatal("a record that never arrived was recorded")
	}
	fake.mu.Lock()
	delete(fake.status, "npm/MAL-2026-7777.json")
	fake.mu.Unlock()
	clock.advance(8 * 24 * time.Hour)
	drain(t, s, false)
	if !blocked(t, store, "npm", "late-evil") || feedState(t, store, "npm").LastFullAt == nil {
		t.Fatal("the full check did not retry the released record")
	}
}

func TestFullCheckDeletesOnlyWithA404Proof(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	fake.remove("npm", "MAL-2026-0001")
	fake.publish("npm")
	// MAL-0002 leaves the feed but its record still answers.
	fake.mu.Lock()
	version := fake.current["npm"]
	var kept bytes.Buffer
	for _, line := range strings.SplitAfter(string(version.feed), "\n") {
		if !strings.HasSuffix(strings.TrimSpace(line), "MAL-2026-0002") {
			kept.WriteString(line)
		}
	}
	version.feed = kept.Bytes()
	fake.mu.Unlock()
	clock.advance(time.Hour)
	drain(t, s, false)
	if !blocked(t, store, "npm", "evil-0001") {
		t.Fatal("a head check deleted an advisory")
	}
	clock.advance(8 * 24 * time.Hour)
	drain(t, s, false)
	if blocked(t, store, "npm", "evil-0001") {
		t.Fatal("the full check kept an advisory whose record is gone")
	}
	if !blocked(t, store, "npm", "evil-0002") {
		t.Fatal("the full check deleted an advisory whose record still answers")
	}
}

func TestDeletionCapHoldsUntilAnOperatorFullCheck(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 0, 250)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	for index := range 150 {
		fake.remove("npm", fmt.Sprintf("MAL-2026-%04d", index))
	}
	fake.publish("npm")
	clock.advance(8 * 24 * time.Hour)
	drain(t, s, false)
	st := feedState(t, store, "npm")
	if got := len(ledgerOf(t, store, "npm")); got != 150 || st.HeldDeletions != 50 {
		t.Fatalf("after a capped full check: %d advisories, %d held; want 150 and 50", got, st.HeldDeletions)
	}
	if err := s.Trigger("npm", true); err != nil {
		t.Fatal(err)
	}
	drain(t, s, false)
	if got, held := len(ledgerOf(t, store, "npm")), feedState(t, store, "npm").HeldDeletions; got != 100 || held != 0 {
		t.Fatalf("after an operator full check: %d advisories, %d held; want 100 and 0", got, held)
	}
}

func TestAFeedWithoutMALLinesIsInvalid(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	fake.mu.Lock()
	fake.current["npm"].feed = []byte("2026-12-09T00:00:00Z,GHSA-0001\n")
	fake.mu.Unlock()
	clock.advance(8 * 24 * time.Hour)
	drain(t, s, false)
	st := feedState(t, store, "npm")
	if st.ErrorKind != kindInvalidData || len(ledgerOf(t, store, "npm")) != 10 || !blocked(t, store, "npm", "evil-0000") {
		t.Fatalf("state = %+v, want invalid_data and every advisory kept", st)
	}
}

// When OSV re-stamps a whole ecosystem, streaming the block is cheaper than
// fetching every record.
func TestMassRestampStreamsTheBlockAgain(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 200)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	restamped := time.Date(2026, 12, 9, 3, 0, 0, 0, time.UTC)
	for index := range 200 {
		fake.putMAL("npm", fmt.Sprintf("MAL-2026-%04d", index), fmt.Sprintf("evil-%04d", index), restamped)
	}
	fake.publish("npm")
	fake.resetCounters()
	clock.advance(time.Hour)
	drain(t, s, false)
	records := 0
	for _, line := range fake.requestLog() {
		if strings.Contains(line, ".json") {
			records++
		}
	}
	if records != 0 || fake.requestCount("npm/all.zip") == 0 {
		t.Fatalf("a mass re-stamp fetched %d records and %d archive ranges", records, fake.requestCount("npm/all.zip"))
	}
	if entry := ledgerOf(t, store, "npm")["MAL-2026-0199"]; entry.Modified != restamped.UnixNano() {
		t.Fatalf("ledger = %+v, want the re-stamped version", entry)
	}
}

func TestAMissingArchiveImportsFromRecords(t *testing.T) {
	fake := newFakeOSV(t)
	packages := fillArchive(fake, "npm", 5, 12)
	fake.mu.Lock()
	fake.status["npm/all.zip"] = 404
	fake.mu.Unlock()
	store := testStore(t)
	importNPM(t, store, fake)
	if st := feedState(t, store, "npm"); st.Layout != layoutRecordsOnly {
		t.Fatalf("layout = %q", st.Layout)
	}
	for _, pkg := range packages {
		if !blocked(t, store, "npm", pkg) {
			t.Fatalf("%s is not blocked", pkg)
		}
	}
}

// missFeed makes the fake bucket answer 404 for osv's change feed while
// missing is set, as a mirror without the feed or an outage does.
func missFeed(fake *fakeOSV, osv string, missing bool) {
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if missing {
		fake.status[osv+"/modified_id.csv"] = http.StatusNotFound
		return
	}
	delete(fake.status, osv+"/modified_id.csv")
}

// checkHourlyUntilArchiveOnly runs npm's due work every hour until npm is
// archive_only, and returns how long that took.
func checkHourlyUntilArchiveOnly(t *testing.T, s *Syncer, clock *testClock, store *Store) time.Duration {
	t.Helper()
	start := clock.Now()
	for feedState(t, store, "npm").Layout != layoutArchiveOnly {
		if clock.Now().Sub(start) > 3*feedMissingFor {
			t.Fatalf("npm never switched to archive_only; state %+v", feedState(t, store, "npm"))
		}
		clock.advance(time.Hour)
		drain(t, s, false)
	}
	return clock.Now().Sub(start)
}

// A change feed that answers 404 for less than a day, as one behind a mirror
// being updated, a CDN or a proxy can, only fails those checks: the ecosystem
// keeps its data and its feed, downloads nothing from the archive, and picks
// up what changed meanwhile once the feed answers again.
func TestAFeedOutageShorterThanADayKeepsTheFeed(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	missFeed(fake, "npm", true)
	fake.resetCounters()
	for hours := 1; hours < 24; hours++ {
		clock.advance(time.Hour)
		drain(t, s, false)
		if st := feedState(t, store, "npm"); st.Layout != layoutFull || st.ErrorKind != kindMissingLayout || st.HTTPStatus != http.StatusNotFound {
			t.Fatalf("after %d hours of 404s: layout %q, failure %q (HTTP %d); want the feed layout and a failed check", hours, st.Layout, st.ErrorKind, st.HTTPStatus)
		}
	}
	if requests := fake.requestCount("npm/all.zip"); requests != 0 || !blocked(t, store, "npm", "evil-0001") {
		t.Fatalf("the outage sent %d archive requests; want none, and the data kept blocking", requests)
	}
	fake.putMAL("npm", "MAL-2026-0100", "added-evil", time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC))
	fake.publish("npm")
	missFeed(fake, "npm", false)
	clock.advance(time.Hour)
	drain(t, s, false)
	st := feedState(t, store, "npm")
	if st.Layout != layoutFull || st.LastError != "" || !blocked(t, store, "npm", "added-evil") || fake.requestCount("npm/all.zip") != 0 {
		t.Fatalf("after the feed answered again: %+v with %d archive requests; want the feed's change applied", st, fake.requestCount("npm/all.zip"))
	}
}

// A source whose change feed answers 404 at every check for a day publishes
// none: the ecosystem then checks its archive, at once and daily after that.
func TestAFeedMissingForADaySwitchesToTheArchive(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	missFeed(fake, "npm", true)
	// An advisory published meanwhile reaches only the archive.
	fake.putMAL("npm", "MAL-2026-0100", "added-evil", time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC))
	fake.publish("npm")
	if took := checkHourlyUntilArchiveOnly(t, s, clock, store); took != feedMissingFor {
		t.Fatalf("switched to archive_only after %s of 404s, want %s", took, feedMissingFor)
	}
	st := feedState(t, store, "npm")
	if st.LastError != "" || st.NextCheckAt == nil || !st.NextCheckAt.Equal(clock.Now().Add(archiveOnlyCheckEvery)) || !blocked(t, store, "npm", "added-evil") {
		t.Fatalf("state after the switch = %+v; want the archive's addition applied and the next check a day later", st)
	}
}

// A run whose change feed answers shows no missing feed, even when a later
// request of that run meets a 404: after most of a day of 404s the feed
// answers with a mass re-stamp, the block is streamed again, and the feed
// check after the stream fails without a switch.
func TestAFeedThatAnswersInARunIsNotMissing(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 200)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	missFeed(fake, "npm", true)
	for range 23 {
		clock.advance(time.Hour)
		drain(t, s, false)
	}
	restamped := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	for index := range 200 {
		fake.putMAL("npm", fmt.Sprintf("MAL-2026-%04d", index), fmt.Sprintf("evil-%04d", index), restamped)
	}
	fake.publish("npm")
	missFeed(fake, "npm", false)
	fake.onRequest(func(r *http.Request) {
		if r.URL.Path == "/npm/all.zip" {
			missFeed(fake, "npm", true)
		}
	})
	clock.advance(time.Hour)
	drain(t, s, false)
	if st := feedState(t, store, "npm"); st.Layout != layoutFull || st.ErrorKind != kindMissingLayout {
		t.Fatalf("state = %+v; want the feed layout and a failed check", st)
	}
	if entry := ledgerOf(t, store, "npm")["MAL-2026-0199"]; entry.Modified != restamped.UnixNano() {
		t.Fatalf("ledger = %+v; want the re-stamp streamed from the archive", entry)
	}
}

// An archive_only ecosystem asks for its change feed at every check. Once the
// feed answers, the ecosystem returns to it with a full check, which applies
// the deletions the archive could not show; its later checks are conditional
// feed requests again.
func TestAnArchiveOnlyEcosystemReturnsToItsFeedOnceItAnswers(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	missFeed(fake, "npm", true)
	checkHourlyUntilArchiveOnly(t, s, clock, store)
	fake.remove("npm", "MAL-2026-0001")
	fake.publish("npm")
	clock.advance(archiveOnlyCheckEvery)
	drain(t, s, false)
	if st := feedState(t, store, "npm"); st.Layout != layoutArchiveOnly || st.LastError != "" || !blocked(t, store, "npm", "evil-0001") {
		t.Fatalf("state = %+v; want archive_only, which deletes nothing", st)
	}
	missFeed(fake, "npm", false)
	clock.advance(fullCheckEvery)
	drain(t, s, false)
	st := feedState(t, store, "npm")
	if st.Layout != layoutFull || st.LastError != "" || st.LastFullAt == nil || !st.LastFullAt.Equal(clock.Now()) {
		t.Fatalf("state after the feed answered = %+v; want the feed layout after a full check", st)
	}
	if blocked(t, store, "npm", "evil-0001") {
		t.Fatal("the full check that returned to the feed kept an advisory whose record is gone")
	}
	fake.resetCounters()
	clock.advance(time.Hour)
	drain(t, s, false)
	if log := fake.requestLog(); len(log) != 1 || !strings.HasPrefix(log[0], "GET npm/modified_id.csv") || fake.totalBytes() != 0 {
		t.Fatalf("the next check sent %v (%d bytes); want one conditional feed request answered 304", log, fake.totalBytes())
	}
}

// A mirror that copies only the archives imports from them, and its data
// blocks while the missing feed fails the first day's checks. Then the
// ecosystem is checked through its archive once a day, applying additions
// and never deleting; an unchanged day costs a 404 for the feed and a 304
// for the archive.
func TestAnArchiveOnlyMirrorKeepsImportingFromItsArchive(t *testing.T) {
	fake := newFakeOSV(t)
	packages := fillArchive(fake, "npm", 5, 12)
	missFeed(fake, "npm", true)
	store := testStore(t)
	s, clock := newTestSyncer(t, store, fake, "npm")
	s.NoteUse("npm")
	drain(t, s, true)
	importedAll(t, store, packages)
	if st := feedState(t, store, "npm"); st.ImportedAt == nil || st.Layout != layoutFull || st.ErrorKind != kindMissingLayout {
		t.Fatalf("state after the import = %+v; want the data and a failed feed check", st)
	}
	checkHourlyUntilArchiveOnly(t, s, clock, store)
	fake.resetCounters()
	clock.advance(archiveOnlyCheckEvery)
	drain(t, s, false)
	log := fake.requestLog()
	if len(log) != 2 || !strings.HasPrefix(log[0], "GET npm/modified_id.csv") || !strings.HasPrefix(log[1], "HEAD npm/all.zip") || fake.totalBytes() != 0 {
		t.Fatalf("an unchanged day sent %v (%d bytes); want the feed and a conditional HEAD of the archive", log, fake.totalBytes())
	}
	fake.remove("npm", "MAL-2026-0001")
	fake.putMAL("npm", "MAL-2026-0100", "added-evil", time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC))
	fake.publish("npm")
	clock.advance(fullCheckEvery)
	drain(t, s, false)
	if st := feedState(t, store, "npm"); st.Layout != layoutArchiveOnly || st.LastError != "" || !blocked(t, store, "npm", "added-evil") || !blocked(t, store, "npm", "evil-0001") {
		t.Fatalf("state = %+v; archive_only should apply additions and never delete", st)
	}
}

// A full check of a source without a change feed is its archive check, and
// it is recorded only when that check succeeds.
func TestAnArchiveOnlyFullCheckIsRecordedOnlyWhenItSucceeds(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 12)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	missFeed(fake, "npm", true)
	checkHourlyUntilArchiveOnly(t, s, clock, store)
	if st := feedState(t, store, "npm"); st.LastFullAt != nil {
		t.Fatalf("state after the switch = %+v", st)
	}
	fake.mu.Lock()
	fake.status["npm/all.zip"] = http.StatusServiceUnavailable
	fake.mu.Unlock()
	if err := s.Trigger("npm", true); err != nil {
		t.Fatal(err)
	}
	drain(t, s, false)
	if st := feedState(t, store, "npm"); st.HTTPStatus != http.StatusServiceUnavailable || st.LastFullAt != nil {
		t.Fatalf("state after a failed full check = %+v, want the failure and no full check recorded", st)
	}
	fake.mu.Lock()
	delete(fake.status, "npm/all.zip")
	fake.mu.Unlock()
	clock.advance(time.Minute)
	if err := s.Trigger("npm", true); err != nil {
		t.Fatal(err)
	}
	drain(t, s, false)
	if st := feedState(t, store, "npm"); st.LastError != "" || st.LastFullAt == nil || !st.LastFullAt.Equal(clock.Now()) {
		t.Fatalf("state after a full check = %+v", st)
	}
}

func TestAnArchiveThatKeepsFailingItsChecksImportsFromRecords(t *testing.T) {
	fake := newFakeOSV(t)
	fake.style = zipStored
	packages := fillArchive(fake, "npm", 2, 6)
	fake.mu.Lock()
	archive := fake.current["npm"].archive
	archive[bytes.Index(archive, []byte("evil-0003"))] = 'E'
	fake.mu.Unlock()
	store := testStore(t)
	s, clock := newTestSyncer(t, store, fake, "npm")
	s.NoteUse("npm")
	for attempt := 1; attempt <= 3; attempt++ {
		drain(t, s, attempt == 1)
		if st := feedState(t, store, "npm"); attempt < 3 && (st.ErrorKind != kindInvalidData || st.Layout == layoutRecordsOnly) {
			t.Fatalf("attempt %d: %+v", attempt, st)
		}
		clock.advance(20 * time.Minute)
	}
	drain(t, s, false)
	st := feedState(t, store, "npm")
	if st.Layout != layoutRecordsOnly || st.ImportedAt == nil {
		t.Fatalf("state = %+v, want an import from the records", st)
	}
	for _, pkg := range packages {
		if !blocked(t, store, "npm", pkg) {
			t.Fatalf("%s is not blocked", pkg)
		}
	}
}

func TestAParserChangeStreamsTheBlockAgainWithForce(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	importNPM(t, store, fake)
	fake.resetCounters()
	restarted, _ := newTestSyncer(t, store, fake, "npm")
	restarted.cfg.parserVersion = parserVersion + 1
	writes := countWrites(t, store.db)
	drain(t, restarted, true)
	st := feedState(t, store, "npm")
	if fake.requestCount("npm/all.zip") == 0 || st.ParserVersion != parserVersion+1 || st.BulkState != "" || st.BulkForce {
		t.Fatalf("state = %+v after a parser change (%d archive requests)", st, fake.requestCount("npm/all.zip"))
	}
	if n := writes.Load(); n != 0 {
		t.Fatalf("re-deriving unchanged rows made %d row writes", n)
	}
}

func TestASourceChangeResetsValidatorsAndKeepsRows(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	importNPM(t, store, fake)
	before := feedState(t, store, "npm")
	other := strings.Replace(fake.server.URL, "127.0.0.1", "localhost", 1)
	moved, err := NewSyncer(store, Options{Source: other, Client: fake.server.Client(), Served: []string{"npm"}, Now: func() time.Time { return time.Date(2026, 12, 10, 1, 0, 0, 0, time.UTC) }})
	if err != nil {
		t.Fatal(err)
	}
	moved.cfg = testTuning()
	fake.resetCounters()
	drain(t, moved, true)
	after := feedState(t, store, "npm")
	if after.SourceKey == before.SourceKey || after.LastFullAt == nil || after.LastFullAt.Equal(fullCheckForced) {
		t.Fatalf("state after the source change = %+v", after)
	}
	if fake.requestCount("npm/modified_id.csv") == 0 || fake.requestCount("npm/all.zip") != 0 || !blocked(t, store, "npm", "evil-0001") {
		t.Fatalf("a new source re-read the feed in full and kept the rows: %v", fake.requestLog())
	}
}

// What one source answered never decides another's layout: after most of a
// day of 404s from one source, the first 404 from a new source only fails its
// check.
func TestASourceChangeRestartsTheEvidenceOfAMissingFeed(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	missFeed(fake, "npm", true)
	for range 23 {
		clock.advance(time.Hour)
		drain(t, s, false)
	}
	clock.advance(2 * time.Hour)
	other := strings.Replace(fake.server.URL, "127.0.0.1", "localhost", 1)
	moved, err := NewSyncer(store, Options{Source: other, Client: fake.server.Client(), Served: []string{"npm"}, Now: clock.Now})
	if err != nil {
		t.Fatal(err)
	}
	moved.cfg = testTuning()
	drain(t, moved, true)
	if st := feedState(t, store, "npm"); st.Layout != layoutFull || st.ErrorKind != kindMissingLayout || st.Failures != 1 {
		t.Fatalf("state after the new source's first 404 = %+v; want its first failed check, on the feed layout", st)
	}
}

func TestSyncMatchesPyPIAndRubyGemsRequestIdentities(t *testing.T) {
	fake := newFakeOSV(t)
	at := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	fake.put("PyPI", "MAL-2026-PYPI", `{"id":"MAL-2026-PYPI","summary":"malicious PyPI release","modified":"2026-07-01T00:00:00Z",
		"affected":[{"package":{"ecosystem":"PyPI","name":"Evil_Package"},"versions":["1.0.0","2.0.0RC1"]}]}`, at)
	fake.put("PyPI", "MAL-2026-PYPI-ALL", `{"id":"MAL-2026-PYPI-ALL","summary":"typosquat","modified":"2026-07-01T00:00:00Z",
		"affected":[{"package":{"ecosystem":"PyPI","name":"ascii2text"},"ranges":[{"type":"ECOSYSTEM","events":[{"introduced":"0"}]}]}]}`, at)
	fake.put("RubyGems", "MAL-2026-GEM", `{"id":"MAL-2026-GEM","summary":"malicious gem release","modified":"2026-07-01T00:00:00Z",
		"affected":[{"package":{"ecosystem":"RubyGems","name":"evil_gem"},"versions":["6.0.1","1.0.0.pre.1"]}]}`, at)
	fake.publish("PyPI")
	fake.publish("RubyGems")
	store := testStore(t)
	s, _ := newTestSyncer(t, store, fake, "pypi", "rubygems")
	if err := s.Trigger("", false); err != nil {
		t.Fatal(err)
	}
	drain(t, s, false)
	ctx := context.Background()
	// The adapter normalizes artifact identity before the check, so every
	// PEP 503 spelling of the dataset row must match.
	for _, spelling := range []string{"Evil_Package", "evil-package", "evil_package"} {
		if m, _, err := store.Check(ctx, "pypi", spelling, "1.0.0"); err != nil || m == nil {
			t.Fatalf("pypi check(%q) = %+v, %v; want match", spelling, m, err)
		}
	}
	if m, _, err := store.Check(ctx, "pypi", "evil-package", "2.0.0rc1"); err != nil || m == nil {
		t.Fatalf("pypi normalized prerelease check = %+v, %v; want match", m, err)
	}
	if m, _, _ := store.Check(ctx, "pypi", "evil-package", "2.0.0"); m != nil {
		t.Fatalf("pypi unrelated version matched: %+v", m)
	}
	if m, _, err := store.Check(ctx, "pypi", "ascii2text", "9.9.9"); err != nil || m == nil {
		t.Fatalf("pypi all-versions check = %+v, %v; want match", m, err)
	}
	for _, version := range []string{"6.0.1", "1.0.0.pre.1"} {
		if m, _, err := store.Check(ctx, "rubygems", "evil_gem", version); err != nil || m == nil {
			t.Fatalf("rubygems check(%q) = %+v, %v; want match", version, m, err)
		}
	}
	if m, _, _ := store.Check(ctx, "rubygems", "Evil_Gem", "6.0.1"); m != nil {
		t.Fatalf("rubygems case-folded name matched: %+v", m)
	}
}

// Withdrawn and bounded-range advisories never block, and GHSA records are
// never imported.
func TestImportSkipsWithdrawnBoundedAndNonMalwareAdvisories(t *testing.T) {
	fake := newFakeOSV(t)
	at := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	fake.put("npm", "MAL-2026-1111", malAllVersions, at)
	fake.put("npm", "MAL-2026-4444", malWithdrawn, at)
	fake.put("npm", "MAL-2026-5555", malBoundedFixed, at)
	fake.put("npm", "GHSA-zzzz-yyyy-xxxx", `{"id":"GHSA-zzzz-yyyy-xxxx","modified":"2026-07-03T00:00:00Z","affected":[{"package":{"ecosystem":"npm","name":"left-pad"},"versions":["1.0.0"]}]}`, at)
	fake.put("npm", "MAL-2026-3333", `{not json`, at)
	fake.publish("npm")
	store := testStore(t)
	core, logs := observer.New(zap.DebugLevel)
	t.Cleanup(zap.ReplaceGlobals(zap.New(core)))
	importNPM(t, store, fake)
	if !blocked(t, store, "npm", "Evil-Pkg") || blocked(t, store, "npm", "evil-pkg") {
		t.Fatal("the all-versions advisory must match its exact npm name")
	}
	for _, pkg := range []string{"vindicated-pkg", "was-compromised", "left-pad"} {
		if blocked(t, store, "npm", pkg) {
			t.Fatalf("%s is blocked", pkg)
		}
	}
	summaries := logs.FilterMessage("blocklist: skipped malformed advisories; set server.log_level to debug to list them").All()
	if len(summaries) != 1 || summaries[0].ContextMap()["count"] != int64(1) {
		t.Fatalf("malformed summary = %+v", summaries)
	}
}

func TestStartRunsUntilCancelledAndTriggerFailsAfterwards(t *testing.T) {
	fake := newFakeOSV(t)
	fake.putMAL("npm", "MAL-1", "evil", time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC))
	fake.publish("npm")
	store := testStore(t)
	s, err := NewSyncer(store, Options{Source: fake.server.URL, Client: fake.server.Client(), Served: []string{"npm"}})
	if err != nil {
		t.Fatal(err)
	}
	s.cfg = testTuning()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.Start(ctx)
	}()
	s.NoteUse("npm")
	deadline := time.Now().Add(10 * time.Second)
	for !blocked(t, store, "npm", "evil") {
		if time.Now().After(deadline) {
			t.Fatal("first use did not import the dataset")
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
	if err := s.Trigger("", false); !errors.Is(err, ErrSyncUnavailable) {
		t.Fatalf("Trigger after shutdown = %v", err)
	}
}

func TestNewSyncerValidation(t *testing.T) {
	store := testStore(t)
	client := newFakeOSV(t).server.Client()
	if _, err := NewSyncer(store, Options{Client: client, Interval: 14 * time.Minute}); err == nil {
		t.Error("an interval below the minimum was accepted")
	}
	if _, err := NewSyncer(store, Options{Client: client, Served: []string{"huggingface"}}); err == nil {
		t.Error("an ecosystem without a dataset was accepted")
	}
	if _, err := NewSyncer(store, Options{}); err == nil {
		t.Error("a syncer without a client was accepted")
	}
	s, err := NewSyncer(store, Options{Client: client, Served: []string{"npm", "extra:corp"}})
	if err != nil || fmt.Sprint(s.Served()) != "[npm pypi]" || s.Interval() != DefaultSyncInterval {
		t.Fatalf("syncer = %v, %v", s, err)
	}
}

func TestServedEcosystems(t *testing.T) {
	all := []string{"pypi", "apt", "npm", "go", "cargo", "maven", "rubygems", "composer", "nuget", "conda", "cran", "alpine", "helm", "huggingface"}
	if got := ServedEcosystems(all, false); fmt.Sprint(got) != fmt.Sprint(SyncedEcosystems()) {
		t.Fatalf("every setup ecosystem serves %v", got)
	}
	if got := ServedEcosystems([]string{"apt", "huggingface"}, true); fmt.Sprint(got) != "[pypi]" {
		t.Fatalf("an extra index alone serves %v", got)
	}
	if got := ServedEcosystems([]string{"apt", "huggingface"}, false); len(got) != 0 {
		t.Fatalf("no dataset ecosystem serves %v", got)
	}
}

// When the sync state cannot be written, as on a full disk, the stored next
// check stays due. The sync still waits before it runs the ecosystem again:
// the interval after a check, and 1, 5 and 15 minutes after successive
// failures. It logs the failure at WARN once, and the stored schedule returns
// once a write succeeds.
func TestAnUnwrittenStateStillWaitsBeforeTheNextRun(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	core, logs := observer.New(zap.DebugLevel)
	t.Cleanup(zap.ReplaceGlobals(zap.New(core)))
	var full atomic.Bool
	full.Store(true)
	if err := store.db.Callback().Create().Before("gorm:create").Register("test:disk_full", func(tx *gorm.DB) {
		if full.Load() && tx.Statement.Table == "blocklist_feed" {
			tx.AddError(errors.New("database or disk is full"))
		}
	}); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	// runs passes at the current time and returns how long the sync waits
	// and how many feed requests the passes sent.
	runs := func() (time.Duration, int) {
		fake.resetCounters()
		var wait time.Duration
		for range 3 {
			wait = s.pass(ctx, false).Sub(s.now())
		}
		return wait, fake.requestCount("npm/modified_id.csv")
	}
	clock.advance(time.Hour)
	if wait, requests := runs(); wait != time.Hour || requests != 1 {
		t.Fatalf("after a check whose state was not written: wait %s with %d feed requests, want 1h and 1", wait, requests)
	}
	fake.mu.Lock()
	fake.status["npm/modified_id.csv"] = http.StatusServiceUnavailable
	fake.mu.Unlock()
	for _, want := range []time.Duration{5 * time.Minute, 15 * time.Minute, time.Hour, time.Hour} {
		clock.advance(time.Hour)
		if wait, requests := runs(); wait != want || requests != 1 {
			t.Fatalf("after a failure whose state was not written: wait %s with %d feed requests, want %s and 1", wait, requests, want)
		}
	}
	if warned := logs.FilterLevelExact(zap.WarnLevel).FilterMessageSnippet("sync state").Len(); warned != 1 {
		t.Fatalf("logged %d warnings about the sync state, want 1", warned)
	}
	full.Store(false)
	fake.mu.Lock()
	delete(fake.status, "npm/modified_id.csv")
	fake.mu.Unlock()
	clock.advance(time.Hour)
	if wait, requests := runs(); wait != time.Hour || requests != 1 {
		t.Fatalf("after the writes recovered: wait %s with %d feed requests", wait, requests)
	}
	if st := feedState(t, store, "npm"); st.LastError != "" || st.NextCheckAt == nil || !st.NextCheckAt.Equal(clock.Now().Add(time.Hour)) {
		t.Fatalf("stored state after the writes recovered = %+v", st)
	}
}

// A run that cannot read its sync state waits before the ecosystem runs
// again, although the stored next check, read before and after it, is due.
func TestAnUnreadStateStillWaitsBeforeTheNextRun(t *testing.T) {
	fake := newFakeOSV(t)
	fillArchive(fake, "npm", 5, 10)
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	var armed atomic.Bool
	var reads atomic.Int32
	if err := store.db.Callback().Query().Before("gorm:query").Register("test:fail_run_read", func(tx *gorm.DB) {
		// A pass reads the state, then the run, then the pass again.
		if armed.Load() && tx.Statement.Table == "blocklist_feed" && reads.Add(1) == 2 {
			tx.AddError(errors.New("disk I/O error"))
		}
	}); err != nil {
		t.Fatal(err)
	}
	armed.Store(true)
	clock.advance(time.Hour)
	fake.resetCounters()
	ctx := context.Background()
	for range 2 {
		if next := s.pass(ctx, false); next.Sub(s.now()) != time.Minute {
			t.Fatalf("after a failed read the next run is due in %s, want 1m", next.Sub(s.now()))
		}
	}
	if requests := len(fake.requestLog()); requests != 0 || reads.Load() < 4 {
		t.Fatalf("a held ecosystem sent %d requests (%d state reads)", requests, reads.Load())
	}
	clock.advance(time.Minute)
	if next := s.pass(ctx, false); next.Sub(s.now()) != time.Hour || fake.requestCount("npm/modified_id.csv") != 1 {
		t.Fatalf("after the hold: next run in %s, requests %v", next.Sub(s.now()), fake.requestLog())
	}
}

// A records-only import that reads an older copy of the feed than one it has
// seen, from a lagging edge or mirror node, waits before it reads the feed
// again, and completes once the current copy is back.
func TestARecordsImportWaitsOutAStaleFeedCopy(t *testing.T) {
	fake := newFakeOSV(t)
	packages := fillArchive(fake, "npm", 5, 600)
	fake.publish("npm") // the same records in a newer copy of the feed
	fake.mu.Lock()
	fake.status["npm/all.zip"] = http.StatusNotFound
	fake.mu.Unlock()
	store := testStore(t)
	s, clock := newTestSyncer(t, store, fake, "npm")
	// Each record takes a second, so a one-minute slice ends after a batch.
	s.cfg.importSlice = time.Minute
	fake.onRequest(func(r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/npm/MAL-") {
			clock.advance(time.Second)
		}
	})
	ctx := context.Background()
	s.NoteUse("npm")
	s.pass(ctx, true)
	if st := feedState(t, store, "npm"); st.Layout != layoutRecordsOnly || st.ImportedAt != nil || st.FeedNewestSeen == nil || len(ledgerOf(t, store, "npm")) != ledgerBatch {
		t.Fatalf("state after the first slice = %+v", st)
	}
	swap := func() {
		fake.mu.Lock()
		fake.current["npm"], fake.previous["npm"] = fake.previous["npm"], fake.current["npm"]
		fake.mu.Unlock()
	}
	swap()
	fake.resetCounters()
	for range 3 {
		if next := s.pass(ctx, false); !next.After(s.now()) {
			t.Fatalf("an import that read a stale copy runs again at %s, now %s", next, s.now())
		}
	}
	if requests := fake.requestCount("npm/modified_id.csv"); requests != 1 {
		t.Fatalf("the stale copy was read %d times, want once", requests)
	}
	swap()
	clock.advance(time.Minute)
	drain(t, s, false)
	importedAll(t, store, packages)
	if st := feedState(t, store, "npm"); st.ImportedAt == nil {
		t.Fatalf("state after the current copy returned = %+v", st)
	}
}

// difference lists the entries of a that b lacks.
func difference(a, b []string) []string {
	present := make(map[string]bool, len(b))
	for _, entry := range b {
		present[entry] = true
	}
	var out []string
	for _, entry := range a {
		if !present[entry] {
			out = append(out, entry)
		}
	}
	return out
}

// After any sequence of additions, changes, withdrawals, deletions,
// re-stamps and stale edge copies, a full check leaves the rows equal to the
// current records and the ledger equal to the current MAL set.
func TestPropertyRowsConvergeToTheCurrentRecords(t *testing.T) {
	random := rand.New(rand.NewPCG(7, 11))
	fake := newFakeOSV(t)
	at := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	live := make(map[string]string)
	put := func(id, pkg string, withdrawn bool) {
		at = at.Add(time.Minute)
		if withdrawn {
			fake.put("npm", id, withdrawnJSON(id, "npm", pkg, at), at)
			live[id] = ""
			return
		}
		fake.putMAL("npm", id, pkg, at)
		live[id] = pkg
	}
	for index := range 30 {
		put(fmt.Sprintf("MAL-%03d", index), fmt.Sprintf("pkg-%03d", index), false)
	}
	fake.publish("npm")
	store := testStore(t)
	s, clock := importNPM(t, store, fake)
	for round := range 8 {
		for range 10 {
			id := fmt.Sprintf("MAL-%03d", random.IntN(45))
			switch random.IntN(5) {
			case 0, 1:
				put(id, fmt.Sprintf("pkg-%03d-r%d", random.IntN(45), round), false)
			case 2:
				put(id, "withdrawn-"+id, true)
			case 3:
				fake.remove("npm", id)
				delete(live, id)
			case 4:
				if pkg, ok := live[id]; ok && pkg != "" {
					put(id, pkg, false) // re-stamp
				}
			}
		}
		fake.publish("npm")
		stale := random.IntN(2) == 0
		fake.mu.Lock()
		fake.flap["npm"] = stale
		fake.mu.Unlock()
		clock.advance(time.Hour)
		drain(t, s, false)
	}
	fake.mu.Lock()
	fake.flap["npm"] = false
	fake.mu.Unlock()
	if err := s.Trigger("npm", true); err != nil {
		t.Fatal(err)
	}
	clock.advance(time.Hour)
	drain(t, s, false)

	var want []string
	for id, pkg := range live {
		if pkg != "" {
			want = append(want, id+"="+pkg)
		}
	}
	var got []string
	var rows []db.MaliciousPackage
	if err := store.db.Where("ecosystem = ?", "npm").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		got = append(got, row.SourceID+"="+row.Package)
	}
	sort.Strings(want)
	sort.Strings(got)
	if strings.Join(got, ",") != strings.Join(want, ",") {
		extra, missing := difference(got, want), difference(want, got)
		t.Fatalf("rows differ from the bucket: extra %v, missing %v; state %+v", extra, missing, feedState(t, store, "npm"))
	}
	ledger := ledgerOf(t, store, "npm")
	if len(ledger) != len(live) {
		t.Fatalf("ledger holds %d advisories, the bucket %d", len(ledger), len(live))
	}
	for id := range live {
		if _, ok := ledger[id]; !ok {
			t.Fatalf("ledger lacks %s", id)
		}
	}
}
