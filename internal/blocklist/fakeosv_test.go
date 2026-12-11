package blocklist

import (
	"archive/zip"
	"bytes"
	"compress/flate"
	"context"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"math"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// zipStyle is how the fake bucket writes archive members.
type zipStyle int

const (
	// zipDescriptor deflates with data descriptors (zip.Writer.Create).
	zipDescriptor zipStyle = iota
	// zipSized deflates with the sizes in each local header, as OSV's
	// archives do.
	zipSized
	// zipStored stores members uncompressed.
	zipStored
)

// fakeRecord is one advisory record of the fake bucket.
type fakeRecord struct {
	id       string
	modified time.Time
	body     string
}

// fakeVersion is one published version of an ecosystem's three objects.
type fakeVersion struct {
	feed         []byte
	archive      []byte
	records      map[string][]byte
	etag         map[string]string
	lastModified time.Time
}

// fakeOSV is an in-memory OSV bucket: per-ecosystem modified_id.csv (newest
// first), {ID}.json records and a name-sorted all.zip, served with ETag,
// Last-Modified, HEAD, Range, If-Range and conditional requests, with fault
// hooks and per-path request and byte counters.
type fakeOSV struct {
	t      *testing.T
	server *httptest.Server

	mu        sync.Mutex
	records   map[string]map[string]fakeRecord
	current   map[string]*fakeVersion
	previous  map[string]*fakeVersion
	clock     time.Time
	style     zipStyle
	unsorted  bool
	zip64     bool
	generated int

	requests map[string]int
	bytes    map[string]int64
	log      []string

	// Fault hooks.
	status      map[string]int   // path -> status to answer instead
	stallAfter  map[string]int64 // path -> bytes before the body stalls (once)
	ignoreRange bool             // answer every Range request with 200
	flap        map[string]bool  // ecosystem -> alternate current and previous
	flapCount   map[string]int   // ecosystem -> requests served while flapping
	headerDelay func(int64) time.Duration
	before      func(r *http.Request) // runs before each request is served
}

func newFakeOSV(t *testing.T) *fakeOSV {
	t.Helper()
	f := &fakeOSV{
		t:          t,
		records:    make(map[string]map[string]fakeRecord),
		current:    make(map[string]*fakeVersion),
		previous:   make(map[string]*fakeVersion),
		clock:      time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC),
		requests:   make(map[string]int),
		bytes:      make(map[string]int64),
		status:     make(map[string]int),
		stallAfter: make(map[string]int64),
		flap:       make(map[string]bool),
		flapCount:  make(map[string]int),
	}
	f.server = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.server.Close)
	return f
}

// malJSON is an OSV record that marks every version of pkg malicious in osv's
// ecosystem.
func malJSON(id, osv, pkg string, modified time.Time) string {
	return fmt.Sprintf(`{"id":%q,"summary":"%s is malware","modified":%q,"affected":[{"package":{"ecosystem":%q,"name":%q},"ranges":[{"type":"SEMVER","events":[{"introduced":"0"}]}]}]}`,
		id, pkg, modified.Format(time.RFC3339Nano), osv, pkg)
}

// withdrawnJSON is a withdrawn OSV record.
func withdrawnJSON(id, osv, pkg string, modified time.Time) string {
	return fmt.Sprintf(`{"id":%q,"summary":"retracted","modified":%q,"withdrawn":%q,"affected":[{"package":{"ecosystem":%q,"name":%q},"ranges":[{"type":"SEMVER","events":[{"introduced":"0"}]}]}]}`,
		id, modified.Format(time.RFC3339Nano), modified.Format(time.RFC3339Nano), osv, pkg)
}

// put adds or replaces a record without publishing it.
func (f *fakeOSV) put(osv, id, body string, modified time.Time) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.records[osv] == nil {
		f.records[osv] = make(map[string]fakeRecord)
	}
	f.records[osv][id] = fakeRecord{id: id, modified: modified, body: body}
}

// putMAL adds a malicious advisory for pkg.
func (f *fakeOSV) putMAL(osv, id, pkg string, modified time.Time) {
	f.put(osv, id, malJSON(id, osv, pkg, modified), modified)
}

// remove deletes a record without publishing.
func (f *fakeOSV) remove(osv, id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.records[osv], id)
}

// publish writes a new version of the ecosystem's feed, records and archive.
func (f *fakeOSV) publish(osv string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.clock = f.clock.Add(15 * time.Minute)
	f.generated++
	records := make([]fakeRecord, 0, len(f.records[osv]))
	for _, record := range f.records[osv] {
		records = append(records, record)
	}
	sort.Slice(records, func(i, j int) bool {
		if !records[i].modified.Equal(records[j].modified) {
			return records[i].modified.After(records[j].modified)
		}
		return records[i].id < records[j].id
	})
	var feed bytes.Buffer
	version := &fakeVersion{records: make(map[string][]byte), etag: make(map[string]string), lastModified: f.clock}
	for _, record := range records {
		fmt.Fprintf(&feed, "%s,%s\n", record.modified.UTC().Format(time.RFC3339Nano), record.id)
		version.records[record.id] = []byte(record.body)
		version.etag[record.id+".json"] = fmt.Sprintf(`"%s-%d"`, record.id, record.modified.UnixNano())
	}
	version.feed = feed.Bytes()
	sort.Slice(records, func(i, j int) bool { return records[i].id+".json" < records[j].id+".json" })
	if f.unsorted {
		for i, j := 0, len(records)-1; i < j; i, j = i+1, j-1 {
			records[i], records[j] = records[j], records[i]
		}
	}
	version.archive = f.buildArchive(records)
	version.etag["modified_id.csv"] = fmt.Sprintf(`"feed-%d"`, f.generated)
	version.etag["all.zip"] = fmt.Sprintf(`"zip-%d"`, f.generated)
	f.previous[osv], f.current[osv] = f.current[osv], version
}

func (f *fakeOSV) buildArchive(records []fakeRecord) []byte {
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	for _, record := range records {
		name := record.id + ".json"
		body := []byte(record.body)
		switch f.style {
		case zipDescriptor:
			w, err := writer.Create(name)
			if err == nil {
				_, err = w.Write(body)
			}
			if err != nil {
				f.t.Fatal(err)
			}
		case zipSized, zipStored:
			header := &zip.FileHeader{Name: name, Method: zip.Store, CRC32: crc32.ChecksumIEEE(body), UncompressedSize64: uint64(len(body))}
			payload := body
			if f.style == zipSized {
				var compressed bytes.Buffer
				deflater, _ := flate.NewWriter(&compressed, flate.DefaultCompression)
				_, _ = deflater.Write(body)
				_ = deflater.Close()
				header.Method, payload = zip.Deflate, compressed.Bytes()
			}
			header.CompressedSize64 = uint64(len(payload))
			w, err := writer.CreateRaw(header)
			if err == nil {
				_, err = w.Write(payload)
			}
			if err != nil {
				f.t.Fatal(err)
			}
		}
	}
	if err := writer.Close(); err != nil {
		f.t.Fatal(err)
	}
	if f.zip64 {
		return toZip64(f.t, buf.Bytes())
	}
	return buf.Bytes()
}

// toZip64 rewrites an archive's end as a zip64 archive writes it: a zip64
// end record and locator, and an end record whose fields are maxed out.
func toZip64(t *testing.T, archive []byte) []byte {
	t.Helper()
	end := bytes.LastIndex(archive, []byte{0x50, 0x4b, 0x05, 0x06})
	if end < 0 {
		t.Fatal("no end record")
	}
	entries := binary.LittleEndian.Uint16(archive[end+10:])
	cdSize := binary.LittleEndian.Uint32(archive[end+12:])
	cdOffset := binary.LittleEndian.Uint32(archive[end+16:])
	out := append([]byte(nil), archive[:end]...)
	recordPos := uint64(len(out))
	record := make([]byte, 56)
	binary.LittleEndian.PutUint32(record, zip64EndSignature)
	binary.LittleEndian.PutUint64(record[4:], 44)
	binary.LittleEndian.PutUint16(record[12:], 45)
	binary.LittleEndian.PutUint16(record[14:], 45)
	binary.LittleEndian.PutUint64(record[24:], uint64(entries))
	binary.LittleEndian.PutUint64(record[32:], uint64(entries))
	binary.LittleEndian.PutUint64(record[40:], uint64(cdSize))
	binary.LittleEndian.PutUint64(record[48:], uint64(cdOffset))
	out = append(out, record...)
	locator := make([]byte, 20)
	binary.LittleEndian.PutUint32(locator, zip64LocatorSig)
	binary.LittleEndian.PutUint64(locator[8:], recordPos)
	binary.LittleEndian.PutUint32(locator[16:], 1)
	out = append(out, locator...)
	tail := append([]byte(nil), archive[end:]...)
	binary.LittleEndian.PutUint16(tail[8:], 0xFFFF)
	binary.LittleEndian.PutUint16(tail[10:], 0xFFFF)
	binary.LittleEndian.PutUint32(tail[12:], 0xFFFFFFFF)
	binary.LittleEndian.PutUint32(tail[16:], 0xFFFFFFFF)
	return append(out, tail...)
}

// countingWriter counts the body bytes a handler writes.
type countingWriter struct {
	http.ResponseWriter
	n          int64
	stallAfter int64
	ctx        context.Context
}

func (w *countingWriter) Write(p []byte) (int, error) {
	if w.stallAfter >= 0 && w.n+int64(len(p)) > w.stallAfter {
		allowed := w.stallAfter - w.n
		if allowed > 0 {
			n, _ := w.ResponseWriter.Write(p[:allowed])
			w.n += int64(n)
		}
		if flusher, ok := w.ResponseWriter.(http.Flusher); ok {
			flusher.Flush()
		}
		<-w.ctx.Done()
		return int(max(allowed, 0)), w.ctx.Err()
	}
	n, err := w.ResponseWriter.Write(p)
	w.n += int64(n)
	return n, err
}

func (f *fakeOSV) serve(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/")
	osv, object, ok := strings.Cut(path, "/")
	f.mu.Lock()
	before := f.before
	f.mu.Unlock()
	if before != nil {
		before(r)
	}
	f.mu.Lock()
	f.requests[path]++
	f.log = append(f.log, r.Method+" "+path+" "+r.Header.Get("Range")+" "+r.Header.Get("If-Range")+r.Header.Get("If-None-Match"))
	status := f.status[path]
	version := f.current[osv]
	if f.flap[osv] && f.previous[osv] != nil {
		f.flapCount[osv]++
		if f.flapCount[osv]%2 == 0 {
			version = f.previous[osv]
		}
	}
	stall := int64(-1)
	if n, set := f.stallAfter[path]; set {
		stall = n
		delete(f.stallAfter, path)
	}
	ignoreRange, headerDelay := f.ignoreRange, f.headerDelay
	f.mu.Unlock()

	if status != 0 {
		w.WriteHeader(status)
		return
	}
	if !ok || version == nil {
		http.NotFound(w, r)
		return
	}
	var content []byte
	switch {
	case object == "modified_id.csv":
		content = version.feed
	case object == "all.zip":
		content = version.archive
	default:
		id, isRecord := strings.CutSuffix(object, ".json")
		body, found := version.records[id]
		if !isRecord || !found {
			// A missing record is not cached at the edge.
			w.Header().Set("Cache-Control", "private, max-age=0")
			http.NotFound(w, r)
			return
		}
		content = body
	}
	if ignoreRange {
		r.Header.Del("Range")
	}
	if headerDelay != nil {
		if from, to, ok := requestedRange(r.Header.Get("Range"), int64(len(content))); ok {
			select {
			case <-time.After(headerDelay(to - from)):
			case <-r.Context().Done():
				return
			}
		}
	}
	w.Header().Set("ETag", version.etag[object])
	counter := &countingWriter{ResponseWriter: w, stallAfter: stall, ctx: r.Context()}
	http.ServeContent(counter, r, object, version.lastModified, bytes.NewReader(content))
	f.mu.Lock()
	f.bytes[path] += counter.n
	f.mu.Unlock()
}

// requestedRange reads a single "bytes=a-b" or "bytes=a-" range.
func requestedRange(header string, size int64) (int64, int64, bool) {
	spec, ok := strings.CutPrefix(header, "bytes=")
	if !ok || strings.Contains(spec, ",") {
		return 0, 0, false
	}
	first, last, _ := strings.Cut(spec, "-")
	var from, to int64
	if first == "" {
		return 0, 0, false
	}
	fmt.Sscan(first, &from)
	to = size - 1
	if last != "" {
		fmt.Sscan(last, &to)
	}
	return from, min(to, size-1) + 1, true
}

// onRequest sets the hook that runs before each request is served; nil
// removes it.
func (f *fakeOSV) onRequest(hook func(r *http.Request)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.before = hook
}

// rangeStart returns where a request's "bytes=a-b" range starts; false for
// a request without one, or a suffix range such as the archive's tail probe.
func rangeStart(r *http.Request) (int64, bool) {
	from, _, ok := requestedRange(r.Header.Get("Range"), math.MaxInt64)
	return from, ok
}

func (f *fakeOSV) requestCount(path string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.requests[path]
}

func (f *fakeOSV) bytesOf(path string) int64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.bytes[path]
}

// totalBytes is every body byte served.
func (f *fakeOSV) totalBytes() int64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	var total int64
	for _, n := range f.bytes {
		total += n
	}
	return total
}

// resetCounters forgets the request and byte counts.
func (f *fakeOSV) resetCounters() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = make(map[string]int)
	f.bytes = make(map[string]int64)
	f.log = nil
}

// requestLog returns the requests since the last reset.
func (f *fakeOSV) requestLog() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.log...)
}

// version returns the current published version of osv.
func (f *fakeOSV) version(osv string) *fakeVersion {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.current[osv]
}

// malBlock returns the offsets of the archive's MAL- members.
func malBlock(t *testing.T, archive []byte) (int64, int64) {
	t.Helper()
	reader, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
	if err != nil {
		t.Fatal(err)
	}
	start, end := int64(-1), int64(-1)
	for _, file := range reader.File {
		offset, err := file.DataOffset()
		if err != nil {
			t.Fatal(err)
		}
		header := offset - 30 - int64(len(file.Name)) - int64(len(file.Extra))
		if strings.HasPrefix(file.Name, "MAL-") && start < 0 {
			start = header
		}
		if file.Name > "MAL." && end < 0 {
			end = header
		}
	}
	if end < 0 {
		eocd := bytes.LastIndex(archive, []byte{0x50, 0x4b, 0x05, 0x06})
		end = int64(binary.LittleEndian.Uint32(archive[eocd+16:]))
	}
	return start, end
}
