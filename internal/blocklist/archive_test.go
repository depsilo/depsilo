package blocklist

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/gorm"

	"depsilo/internal/db"
)

// testTuning shrinks the sync's sizes so small archives exercise chunking.
func testTuning() tuning {
	cfg := defaultTuning()
	cfg.bulkChunkMin, cfg.bulkChunkMax = 1<<10, 16<<10
	cfg.feedChunkMin, cfg.feedChunkMax = 256, 4<<10
	cfg.recordTimeout = 5 * time.Second
	cfg.idleTimeout = 5 * time.Second
	cfg.retryBackoff = func(int) time.Duration { return time.Millisecond }
	return cfg
}

// newTestRun builds a run of eco against the fake bucket.
func newTestRun(t *testing.T, store *Store, fake *fakeOSV, eco string) *run {
	t.Helper()
	states, err := store.FeedStates(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	st := states[eco]
	st.Ecosystem = eco
	r := &run{
		store: store, cfg: testTuning(), eco: eco, osv: osvName(eco), st: st,
		t:          &transfer{client: fake.server.Client(), base: fake.server.URL, idle: 5 * time.Second},
		now:        func() time.Time { return time.Now().UTC() },
		progress:   &progress{},
		unresolved: make(map[string]int),
		interval:   time.Hour,
		startBytes: st.BytesTotal,
	}
	r.prepare("test-source")
	return r
}

// fillArchive publishes an ecosystem with n GHSA advisories before the MAL
// block, m MAL advisories and a few PYSEC ones after it, each padded.
func fillArchive(fake *fakeOSV, osv string, ghsa, mal int) map[string]string {
	pad := strings.Repeat("x", 600)
	at := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	for index := range ghsa {
		id := fmt.Sprintf("GHSA-%04d", index)
		fake.put(osv, id, fmt.Sprintf(`{"id":%q,"modified":%q,"summary":%q}`, id, at.Format(time.RFC3339), pad), at)
	}
	packages := make(map[string]string, mal)
	for index := range mal {
		id := fmt.Sprintf("MAL-2026-%04d", index)
		pkg := fmt.Sprintf("evil-%04d", index)
		fake.putMAL(osv, id, pkg, at.Add(time.Duration(index)*time.Second))
		packages[id] = pkg
	}
	for index := range 3 {
		id := fmt.Sprintf("PYSEC-%04d", index)
		fake.put(osv, id, fmt.Sprintf(`{"id":%q,"modified":%q,"summary":%q}`, id, at.Format(time.RFC3339), pad), at)
	}
	fake.publish(osv)
	return packages
}

func TestImportStreamsOnlyTheMALBlock(t *testing.T) {
	for name, configure := range map[string]func(*fakeOSV){
		"data descriptors":     func(f *fakeOSV) { f.style = zipDescriptor },
		"sizes in headers":     func(f *fakeOSV) { f.style = zipSized },
		"stored members":       func(f *fakeOSV) { f.style = zipStored },
		"zip64 end of archive": func(f *fakeOSV) { f.style, f.zip64 = zipSized, true },
	} {
		t.Run(name, func(t *testing.T) {
			fake := newFakeOSV(t)
			configure(fake)
			packages := fillArchive(fake, "npm", 400, 40)
			start, end := malBlock(t, fake.version("npm").archive)
			store := testStore(t)
			r := newTestRun(t, store, fake, "npm")
			done, err := r.importBlock(context.Background(), time.Now().Add(time.Minute))
			if err != nil || !done {
				t.Fatalf("import = %v, %v", done, err)
			}
			// Only the block and the central-directory probes were read.
			if read, limit := fake.bytesOf("npm/all.zip"), (end-start)+96<<10; read > limit {
				t.Fatalf("read %d archive bytes, want at most the %d-byte block plus 96 KiB", read, end-start)
			}
			if size := int64(len(fake.version("npm").archive)); fake.bytesOf("npm/all.zip") >= size {
				t.Fatalf("read the whole %d-byte archive", size)
			}
			ctx := context.Background()
			for id, pkg := range packages {
				if m, _, err := store.Check(ctx, "npm", pkg, "1.0.0"); err != nil || m == nil || m.SourceID != id {
					t.Fatalf("%s is not blocked by %s: %+v, %v", pkg, id, m, err)
				}
			}
			if ledger := ledgerOf(t, store, "npm"); len(ledger) != len(packages) {
				t.Fatalf("ledger holds %d advisories, want %d", len(ledger), len(packages))
			}
			if r.st.ImportedAt == nil || r.st.DataAsOf == nil || r.st.BulkState != "" || r.st.BlockBytes != end-start {
				t.Fatalf("state after the import = %+v", r.st)
			}
		})
	}
}

func TestStreamMembersRejectsAMemberThatFailsItsCRC(t *testing.T) {
	fake := newFakeOSV(t)
	fake.style = zipStored
	fake.putMAL("npm", "MAL-1", "evil", time.Now())
	fake.publish("npm")
	archive := append([]byte(nil), fake.version("npm").archive...)
	corrupt := bytes.Index(archive, []byte("evil"))
	archive[corrupt] = 'E'
	start, end := malBlock(t, archive)
	err := streamMembers(bytes.NewReader(archive[start:]), start, end, func(string) bool { return true }, func(member) error { return nil })
	var data *dataError
	if !errors.As(err, &data) || !strings.Contains(err.Error(), "CRC-32") {
		t.Fatalf("error = %v, want a CRC failure", err)
	}
}

func TestStreamMembersReportsExactBoundaries(t *testing.T) {
	fake := newFakeOSV(t)
	fake.style = zipDescriptor
	for index := range 5 {
		fake.putMAL("npm", fmt.Sprintf("MAL-%d", index), fmt.Sprintf("pkg-%d", index), time.Now())
	}
	fake.publish("npm")
	archive := fake.version("npm").archive
	start, end := malBlock(t, archive)
	var members []member
	if err := streamMembers(bytes.NewReader(archive[start:]), start, end, func(string) bool { return true }, func(m member) error {
		members = append(members, m)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if len(members) != 5 || members[0].offset != start || members[4].next != end {
		t.Fatalf("members = %d, first at %d, last ends at %d; block [%d, %d)", len(members), members[0].offset, members[len(members)-1].next, start, end)
	}
	for index := 1; index < len(members); index++ {
		if members[index].offset != members[index-1].next {
			t.Fatalf("member %d starts at %d, the previous ended at %d", index, members[index].offset, members[index-1].next)
		}
	}
	// Resuming at any boundary reads the rest exactly.
	resume := members[2].offset
	var names []string
	if err := streamMembers(bytes.NewReader(archive[resume:]), resume, end, func(string) bool { return true }, func(m member) error {
		names = append(names, m.name)
		return nil
	}); err != nil || strings.Join(names, ",") != "MAL-2.json,MAL-3.json,MAL-4.json" {
		t.Fatalf("resumed members = %v, %v", names, err)
	}
}

func TestParseCDEntryReadsAZip64LocalOffset(t *testing.T) {
	name := "MAL-1.json"
	extra := make([]byte, 4+8)
	extra[0], extra[2] = 0x01, 8
	extra[4], extra[5] = 0x34, 0x12
	entry := make([]byte, 46+len(name)+len(extra))
	copy(entry, []byte{0x50, 0x4b, 0x01, 0x02})
	entry[28] = byte(len(name))
	entry[30] = byte(len(extra))
	copy(entry[42:], []byte{0xff, 0xff, 0xff, 0xff})
	copy(entry[46:], name)
	copy(entry[46+len(name):], extra)
	parsed, ok := parseCDEntry(entry, 0, 1000)
	if !ok || parsed.name != name || parsed.local != 0x1234 || parsed.pos != 1000 {
		t.Fatalf("entry = %+v, %v", parsed, ok)
	}
}

func TestImportFromAnUnsortedArchiveReadsEveryMember(t *testing.T) {
	fake := newFakeOSV(t)
	fake.style, fake.unsorted = zipSized, true
	packages := fillArchive(fake, "npm", 30, 12)
	store := testStore(t)
	r := newTestRun(t, store, fake, "npm")
	done, err := r.importBlock(context.Background(), time.Now().Add(time.Minute))
	if err != nil || !done {
		t.Fatalf("import = %v, %v", done, err)
	}
	for _, pkg := range packages {
		if m, _, _ := store.Check(context.Background(), "npm", pkg, "1.0.0"); m == nil {
			t.Fatalf("%s is not blocked after an unsorted import; ledger %v; requests %v", pkg, ledgerOf(t, store, "npm"), fake.requestLog())
		}
	}
}

func TestImportFromASourceWithoutRangesReadsTheWholeArchive(t *testing.T) {
	fake := newFakeOSV(t)
	fake.ignoreRange = true
	packages := fillArchive(fake, "npm", 10, 6)
	store := testStore(t)
	r := newTestRun(t, store, fake, "npm")
	done, err := r.importBlock(context.Background(), time.Now().Add(time.Minute))
	if err != nil || !done {
		t.Fatalf("import = %v, %v", done, err)
	}
	if got := len(ledgerOf(t, store, "npm")); got != len(packages) {
		t.Fatalf("ledger holds %d advisories, want %d", got, len(packages))
	}
}

// The import commits every batch with its resume point; an interrupted
// import resumes at the committed member with Range, so nothing before it is
// downloaded again.
func TestImportResumesAtTheCommittedMember(t *testing.T) {
	fake := newFakeOSV(t)
	fake.style = zipSized
	fillArchive(fake, "npm", 50, 300)
	start, end := malBlock(t, fake.version("npm").archive)
	store := testStore(t)
	store.replaceBatch = 40

	// A slice that is already over ends at its first commit, as a restart,
	// the setup re-exec or an idle timeout would.
	first := newTestRun(t, store, fake, "npm")
	if done, err := first.importBlock(context.Background(), time.Now()); err != nil || done {
		t.Fatalf("first slice = %v, %v", done, err)
	}
	states, _ := store.FeedStates(context.Background())
	committed := states["npm"]
	if committed.BulkOffset <= start || committed.BulkOffset >= end || committed.BulkLastName == "" || committed.ImportedAt != nil {
		t.Fatalf("committed state = %+v, want a resume point inside the block [%d, %d)", committed, start, end)
	}
	fake.resetCounters()

	second := newTestRun(t, store, fake, "npm")
	done, err := second.importBlock(context.Background(), time.Now().Add(time.Minute))
	if err != nil || !done {
		t.Fatalf("resumed import = %v, %v", done, err)
	}
	var resumedAt int64 = -1
	for _, line := range fake.requestLog() {
		if strings.Contains(line, "npm/all.zip bytes="+fmt.Sprint(committed.BulkOffset)+"-") {
			resumedAt = committed.BulkOffset
		}
	}
	if resumedAt < 0 {
		t.Fatalf("no request resumed at offset %d: %v", committed.BulkOffset, fake.requestLog())
	}
	if read := fake.bytesOf("npm/all.zip"); read > end-committed.BulkOffset+96<<10 {
		t.Fatalf("the resumed import read %d bytes for the %d bytes left", read, end-committed.BulkOffset)
	}
	if got := len(ledgerOf(t, store, "npm")); got != 300 {
		t.Fatalf("ledger holds %d advisories after the resume, want 300", got)
	}
}

// A new archive version mid-import answers the If-Range request with 200;
// the import continues after the last member it applied, in the new version.
func TestImportRelocatesByNameWhenTheArchiveChanges(t *testing.T) {
	fake := newFakeOSV(t)
	fake.style = zipSized
	fillArchive(fake, "npm", 20, 200)
	store := testStore(t)
	store.replaceBatch = 30
	changed := false
	fake.onRequest(func(r *http.Request) {
		if path := strings.TrimPrefix(r.URL.Path, "/"); path == "npm/all.zip" && !changed && fake.bytesOf(path) > 40<<10 {
			changed = true
			fake.putMAL("npm", "MAL-2026-0150", "evil-0150-renamed", time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC))
			fake.putMAL("npm", "MAL-2026-9999", "brand-new", time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC))
			fake.publish("npm")
		}
	})
	r := newTestRun(t, store, fake, "npm")
	done, err := r.importBlock(context.Background(), time.Now().Add(time.Minute))
	if err != nil || !done || !changed {
		t.Fatalf("import = %v, %v (archive changed: %v)", done, err, changed)
	}
	ledger := ledgerOf(t, store, "npm")
	if len(ledger) != 201 {
		t.Fatalf("ledger holds %d advisories, want 201", len(ledger))
	}
	ctx := context.Background()
	if m, _, _ := store.Check(ctx, "npm", "brand-new", "1.0.0"); m == nil {
		t.Fatal("a member of the new version after the relocation is missing")
	}
	if m, _, _ := store.Check(ctx, "npm", "evil-0150-renamed", "1.0.0"); m == nil {
		t.Fatal("a changed member after the relocation point was not applied")
	}
}

func TestReadFeedHeadStopsAtTheCursor(t *testing.T) {
	fake := newFakeOSV(t)
	base := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	for index := range 200 {
		at := base.Add(-time.Duration(index) * time.Hour)
		fake.putMAL("npm", fmt.Sprintf("MAL-%03d", index), fmt.Sprintf("pkg-%03d", index), at)
		fake.put("npm", fmt.Sprintf("GHSA-%03d", index), `{"id":"x"}`, at.Add(time.Minute))
	}
	fake.publish("npm")
	store := testStore(t)
	r := newTestRun(t, store, fake, "npm")
	asOf := base.Add(-48 * time.Hour)
	r.st.DataAsOf = &asOf
	// The ledger holds two of the recent advisories at their versions.
	if _, err := store.ApplyAdvisories(context.Background(), "npm", []advisory{
		{ID: "MAL-000", Modified: base, Outcome: outcomeImported, Rows: []db.MaliciousPackage{{SourceID: "MAL-000", Ecosystem: "npm", Package: "pkg-000"}}},
		{ID: "MAL-001", Modified: base.Add(time.Hour), Outcome: outcomeImported, Rows: []db.MaliciousPackage{{SourceID: "MAL-001", Ecosystem: "npm", Package: "pkg-001"}}},
	}, applyOptions{}); err != nil {
		t.Fatal(err)
	}
	result, err := r.readFeed(context.Background(), feedHead)
	if err != nil {
		t.Fatal(err)
	}
	// Lines down to the cursor minus 24h: hours 0..72, less the two the
	// ledger holds at the same or a newer version.
	if len(result.pending) != 71 || result.pending["MAL-072"].IsZero() || !result.pending["MAL-073"].IsZero() {
		t.Fatalf("pending = %d entries", len(result.pending))
	}
	if _, held := result.pending["MAL-000"]; held {
		t.Fatal("an advisory the ledger holds at the line's version is pending")
	}
	if feed := int64(len(fake.version("npm").feed)); fake.bytesOf("npm/modified_id.csv") >= feed || result.readBytes == 0 {
		t.Fatalf("read %d of %d feed bytes", fake.bytesOf("npm/modified_id.csv"), feed)
	}
	// A repeat with the stored validators answers 304.
	r.st.FeedETag = result.etag
	modified := result.lastModified
	r.st.FeedLastModified = &modified
	fake.resetCounters()
	again, err := r.readFeed(context.Background(), feedHead)
	if err != nil || !again.notModified || fake.bytesOf("npm/modified_id.csv") != 0 {
		t.Fatalf("conditional read = %+v, %v, %d bytes", again.notModified, err, fake.bytesOf("npm/modified_id.csv"))
	}
}

func TestReadFeedRejectsAnUnreadableLine(t *testing.T) {
	fake := newFakeOSV(t)
	fake.putMAL("npm", "MAL-1", "evil", time.Now())
	fake.publish("npm")
	fake.mu.Lock()
	fake.current["npm"].feed = append(fake.current["npm"].feed, []byte("yesterday,MAL-2\n")...)
	fake.mu.Unlock()
	r := newTestRun(t, testStore(t), fake, "npm")
	_, err := r.readFeed(context.Background(), feedFull)
	var data *dataError
	if !errors.As(err, &data) {
		t.Fatalf("error = %v, want invalid data", err)
	}
}

// importedAll fails unless the ledger holds every advisory of packages and
// each one blocks its package.
func importedAll(t *testing.T, store *Store, packages map[string]string) {
	t.Helper()
	ledger := ledgerOf(t, store, "npm")
	var missing []string
	for id, pkg := range packages {
		if _, recorded := ledger[id]; !recorded || !blocked(t, store, "npm", pkg) {
			missing = append(missing, id)
		}
	}
	if len(missing) > 0 {
		sort.Strings(missing)
		t.Fatalf("%d of %d advisories are missing (first %s); state %+v", len(missing), len(packages), missing[0], feedState(t, store, "npm"))
	}
}

// A search for the MAL- block that fails, meets a new archive version or is
// interrupted records no block, so the next attempt searches again: the
// import completes only after its members are written.
func TestAnInterruptedBlockSearchSearchesAgain(t *testing.T) {
	setup := func(t *testing.T) (*fakeOSV, *Store, map[string]string, func(*http.Request) bool) {
		fake := newFakeOSV(t)
		fake.style = zipSized
		packages := fillArchive(fake, "npm", 200, 300)
		_, end := malBlock(t, fake.version("npm").archive)
		// The probes of the central directory ask for ranges after the block;
		// the tail probe asks for a suffix.
		searching := func(r *http.Request) bool {
			from, ok := rangeStart(r)
			return r.URL.Path == "/npm/all.zip" && ok && from >= end
		}
		return fake, testStore(t), packages, searching
	}

	t.Run("the source fails", func(t *testing.T) {
		fake, store, packages, searching := setup(t)
		fake.onRequest(func(r *http.Request) {
			if searching(r) {
				fake.mu.Lock()
				fake.status["npm/all.zip"] = http.StatusServiceUnavailable
				fake.mu.Unlock()
			}
		})
		s, clock := newTestSyncer(t, store, fake, "npm")
		s.NoteUse("npm")
		drain(t, s, true)
		if st := feedState(t, store, "npm"); st.ImportedAt != nil || st.HTTPStatus != http.StatusServiceUnavailable {
			t.Fatalf("state after the failed search = %+v, want a failing import", st)
		}
		fake.onRequest(nil)
		fake.mu.Lock()
		delete(fake.status, "npm/all.zip")
		fake.mu.Unlock()
		clock.advance(time.Minute)
		drain(t, s, false)
		importedAll(t, store, packages)
	})

	t.Run("the archive changes", func(t *testing.T) {
		fake, store, packages, searching := setup(t)
		var republish sync.Once
		fake.onRequest(func(r *http.Request) {
			if searching(r) {
				republish.Do(func() {
					fake.putMAL("npm", "MAL-2026-9999", "brand-new", time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC))
					fake.publish("npm")
				})
			}
		})
		s, _ := newTestSyncer(t, store, fake, "npm")
		s.NoteUse("npm")
		drain(t, s, true)
		packages["MAL-2026-9999"] = "brand-new"
		importedAll(t, store, packages)
	})

	t.Run("the service stops", func(t *testing.T) {
		fake, store, packages, searching := setup(t)
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		fake.onRequest(func(r *http.Request) {
			if searching(r) {
				cancel()
			}
		})
		s, _ := newTestSyncer(t, store, fake, "npm")
		s.NoteUse("npm")
		s.pass(ctx, true)
		if st := feedState(t, store, "npm"); st.ActivatedAt == nil || st.ImportedAt != nil {
			t.Fatalf("state after the interrupted search = %+v", st)
		}
		fake.onRequest(nil)
		restarted, _ := newTestSyncer(t, store, fake, "npm")
		drain(t, restarted, true)
		importedAll(t, store, packages)
	})
}

// A batch that is not written, because the service stops or the database
// fails, leaves the resume point after the last batch that is: the import
// resumes there and skips no member.
func TestAnUnwrittenBatchKeepsTheResumePoint(t *testing.T) {
	setup := func(t *testing.T) (*fakeOSV, *Store, map[string]string) {
		fake := newFakeOSV(t)
		fake.style = zipSized
		return fake, testStore(t), fillArchive(fake, "npm", 50, 300)
	}

	t.Run("the service stops", func(t *testing.T) {
		fake, store, packages := setup(t)
		start, end := malBlock(t, fake.version("npm").archive)
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		var ranges atomic.Int32
		fake.onRequest(func(r *http.Request) {
			// The third range of the block: the members of the first two are
			// read, and no batch is full yet.
			if from, ok := rangeStart(r); ok && r.URL.Path == "/npm/all.zip" && from >= start && from < end && ranges.Add(1) == 3 {
				cancel()
			}
		})
		s, _ := newTestSyncer(t, store, fake, "npm")
		s.NoteUse("npm")
		s.pass(ctx, true)
		if st := feedState(t, store, "npm"); st.ImportedAt != nil || ranges.Load() < 3 {
			t.Fatalf("state after the interrupted stream = %+v (%d block ranges)", st, ranges.Load())
		}
		fake.onRequest(nil)
		restarted, _ := newTestSyncer(t, store, fake, "npm")
		drain(t, restarted, true)
		importedAll(t, store, packages)
	})

	t.Run("the database fails", func(t *testing.T) {
		fake, store, packages := setup(t)
		var failed atomic.Bool
		if err := store.db.Callback().Create().Before("gorm:create").Register("test:fail_once", func(tx *gorm.DB) {
			if tx.Statement.Table == "malicious_package" && failed.CompareAndSwap(false, true) {
				tx.AddError(errors.New("database or disk is full"))
			}
		}); err != nil {
			t.Fatal(err)
		}
		s, clock := newTestSyncer(t, store, fake, "npm")
		s.NoteUse("npm")
		drain(t, s, true)
		if st := feedState(t, store, "npm"); st.ErrorKind != kindStore || st.ImportedAt != nil {
			t.Fatalf("state after the failed batch = %+v, want a failing import", st)
		}
		clock.advance(time.Minute)
		drain(t, s, false)
		importedAll(t, store, packages)
	})
}
