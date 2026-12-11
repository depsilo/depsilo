package mock

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
)

// osvDirectories are the OSV bucket directories of the eight ecosystems the
// known-malicious blocklist covers.
var osvDirectories = []string{"npm", "PyPI", "crates.io", "RubyGems", "Packagist", "NuGet", "Go", "Maven"}

// osvRecord is one advisory record of the bucket.
type osvRecord struct {
	id        string
	ecosystem string // the OSV ecosystem of the affected package
	pkg       string
	modified  time.Time
	withdrawn bool
	// details pads a record with incompressible text, so the archive's
	// members outside the MAL- block outweigh the block.
	details string
}

func (r osvRecord) json() []byte {
	document := map[string]any{
		"id":       r.id,
		"summary":  r.pkg + " is malicious",
		"modified": r.modified.UTC().Format(time.RFC3339Nano),
		"affected": []any{map[string]any{
			"package": map[string]string{"ecosystem": r.ecosystem, "name": r.pkg},
			"ranges":  []any{map[string]any{"type": "ECOSYSTEM", "events": []any{map[string]string{"introduced": "0"}}}},
		}},
	}
	if r.details != "" {
		document["details"] = r.details
	}
	if r.withdrawn {
		document["withdrawn"] = r.modified.UTC().Format(time.RFC3339Nano)
	}
	body, _ := json.Marshal(document)
	return body
}

// osvObjects is one published version of a directory's three objects.
type osvObjects struct {
	feed         []byte
	archive      []byte
	records      map[string][]byte
	etags        map[string]string
	lastModified time.Time
}

// OSVBucket serves the layout of the OSV bucket the blocklist sync reads:
// {Ecosystem}/modified_id.csv, newest first; {Ecosystem}/{ID}.json; and a
// name-sorted {Ecosystem}/all.zip written by zip.Writer.Create, so its
// members carry data descriptors. Objects are served through
// http.ServeContent, so ETag, Last-Modified, HEAD, Range, If-Range,
// If-None-Match and If-Modified-Since behave as on the bucket, and every
// change publishes a new version of the directory's objects. Requests, ranged
// requests and body bytes are counted per path.
type OSVBucket struct {
	mu       sync.Mutex
	records  map[string]map[string]osvRecord
	objects  map[string]*osvObjects
	clock    time.Time
	requests map[string]int
	ranged   map[string]int
	bytes    map[string]int64
	// missing lists the paths that answer 404, as on a mirror that lacks
	// them or during an outage.
	missing map[string]bool
}

// newOSVBucket publishes the bucket's initial dataset: in every directory a
// large non-MAL record that sorts before the MAL- block, and MAL advisories
// for packages no other fixture serves, except npm's malicious-pkg and
// retracted-pkg and Go's github.com/evil/module, which the blocklist tests
// request.
func newOSVBucket() *OSVBucket {
	b := &OSVBucket{
		records:  make(map[string]map[string]osvRecord),
		objects:  make(map[string]*osvObjects),
		requests: make(map[string]int),
		ranged:   make(map[string]int),
		bytes:    make(map[string]int64),
		missing:  make(map[string]bool),
	}
	modified := b.tick()
	padding := incompressible(192 << 10)
	malicious := map[string][][2]string{
		"npm":       {{"MAL-2026-0001", "malicious-pkg"}, {"MAL-2026-0003", "retracted-pkg"}},
		"Go":        {{"MAL-2026-0002", "github.com/evil/module"}},
		"Maven":     {{"MAL-2026-0004", "org.evil:payload"}},
		"PyPI":      {{"MAL-2026-0005", "evil-py-fixture"}},
		"crates.io": {{"MAL-2026-0006", "evil-crate-fixture"}},
		"RubyGems":  {{"MAL-2026-0007", "evil-gem-fixture"}},
		"Packagist": {{"MAL-2026-0008", "evil/fixture"}},
		"NuGet":     {{"MAL-2026-0009", "Evil.Fixture"}},
	}
	for _, directory := range osvDirectories {
		records := map[string]osvRecord{
			"GHSA-mock-0001": {id: "GHSA-mock-0001", ecosystem: directory, pkg: "padding-fixture", modified: modified, details: padding},
		}
		for _, advisory := range malicious[directory] {
			records[advisory[0]] = osvRecord{id: advisory[0], ecosystem: directory, pkg: advisory[1], modified: modified}
		}
		b.records[directory] = records
		b.publish(directory)
	}
	return b
}

// incompressible returns n deterministic pseudo-random hex digits.
func incompressible(n int) string {
	random := rand.New(rand.NewSource(20261210))
	const digits = "0123456789abcdef"
	out := make([]byte, n)
	for i := range out {
		out[i] = digits[random.Intn(len(digits))]
	}
	return string(out)
}

// tick advances the bucket's clock, at least two seconds past its last
// value, so each published version has a later Last-Modified.
func (b *OSVBucket) tick() time.Time {
	now := time.Now().UTC().Truncate(time.Second)
	if next := b.clock.Add(2 * time.Second); now.Before(next) {
		now = next
	}
	b.clock = now
	// A fractional second exercises the feed's nanosecond timestamps.
	return now.Add(250 * time.Millisecond)
}

// publish writes a new version of directory's objects from its records.
// The caller holds mu, or owns the bucket.
func (b *OSVBucket) publish(directory string) {
	records := make([]osvRecord, 0, len(b.records[directory]))
	for _, record := range b.records[directory] {
		records = append(records, record)
	}
	sort.Slice(records, func(i, j int) bool {
		if !records[i].modified.Equal(records[j].modified) {
			return records[i].modified.After(records[j].modified)
		}
		return records[i].id < records[j].id
	})
	objects := &osvObjects{
		records:      make(map[string][]byte, len(records)),
		etags:        make(map[string]string, len(records)+2),
		lastModified: b.clock.Add(time.Second),
	}
	var feed bytes.Buffer
	for _, record := range records {
		fmt.Fprintf(&feed, "%s,%s\n", record.modified.UTC().Format(time.RFC3339Nano), record.id)
		objects.records[record.id] = record.json()
		objects.etags[record.id+".json"] = fmt.Sprintf(`"%s-%d"`, record.id, record.modified.UnixNano())
	}
	objects.feed = feed.Bytes()
	sort.Slice(records, func(i, j int) bool { return records[i].id < records[j].id })
	var archive bytes.Buffer
	writer := zip.NewWriter(&archive)
	for _, record := range records {
		member, err := writer.Create(record.id + ".json")
		if err != nil {
			panic(err)
		}
		if _, err := member.Write(objects.records[record.id]); err != nil {
			panic(err)
		}
	}
	if err := writer.Close(); err != nil {
		panic(err)
	}
	objects.archive = archive.Bytes()
	version := objects.lastModified.Unix()
	objects.etags["modified_id.csv"] = fmt.Sprintf(`"feed-%s-%d"`, directory, version)
	objects.etags["all.zip"] = fmt.Sprintf(`"zip-%s-%d"`, directory, version)
	b.objects[directory] = objects
}

// PutMalicious publishes a new MAL advisory in directory that marks every
// version of pkg malicious.
func (b *OSVBucket) PutMalicious(directory, id, pkg string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.records[directory][id] = osvRecord{id: id, ecosystem: directory, pkg: pkg, modified: b.tick()}
	b.publish(directory)
}

// Withdraw publishes a withdrawn version of an advisory, as OSV retracts a
// false positive.
func (b *OSVBucket) Withdraw(directory, id string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	record := b.records[directory][id]
	record.withdrawn, record.modified = true, b.tick()
	b.records[directory][id] = record
	b.publish(directory)
}

// SetMissing makes path ("npm/modified_id.csv") answer 404 while missing is
// set, and serve its object again once it is cleared.
func (b *OSVBucket) SetMissing(path string, missing bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if missing {
		b.missing[path] = true
		return
	}
	delete(b.missing, path)
}

// ArchiveSize is the size of directory's current all.zip.
func (b *OSVBucket) ArchiveSize(directory string) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.objects[directory].archive)
}

// Requests counts the requests for path ("npm/all.zip"), and RangedRequests
// those that carried a Range header.
func (b *OSVBucket) Requests(path string) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.requests[path]
}

// RangedRequests counts the requests for path that carried a Range header.
func (b *OSVBucket) RangedRequests(path string) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.ranged[path]
}

// Bytes counts the body bytes served for path.
func (b *OSVBucket) Bytes(path string) int64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.bytes[path]
}

// ServeHTTP serves the bucket's objects.
func (b *OSVBucket) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/")
	directory, object, _ := strings.Cut(path, "/")
	b.mu.Lock()
	b.requests[path]++
	if r.Header.Get("Range") != "" {
		b.ranged[path]++
	}
	objects := b.objects[directory]
	missing := b.missing[path]
	b.mu.Unlock()
	if objects == nil || missing {
		http.NotFound(w, r)
		return
	}
	var content []byte
	switch object {
	case "modified_id.csv":
		content = objects.feed
	case "all.zip":
		content = objects.archive
	default:
		id, isRecord := strings.CutSuffix(object, ".json")
		body, found := objects.records[id]
		if !isRecord || !found {
			// The bucket does not let the edge cache a missing record.
			w.Header().Set("Cache-Control", "private, max-age=0")
			http.NotFound(w, r)
			return
		}
		content = body
	}
	w.Header().Set("ETag", objects.etags[object])
	counter := &countingResponseWriter{ResponseWriter: w}
	http.ServeContent(counter, r, object, objects.lastModified, bytes.NewReader(content))
	b.mu.Lock()
	b.bytes[path] += counter.n
	b.mu.Unlock()
}

// countingResponseWriter counts the body bytes written through it.
type countingResponseWriter struct {
	http.ResponseWriter
	n int64
}

func (w *countingResponseWriter) Write(p []byte) (int, error) {
	n, err := w.ResponseWriter.Write(p)
	w.n += int64(n)
	return n, err
}
