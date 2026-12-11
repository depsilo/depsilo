package blocklist

import (
	"bufio"
	"bytes"
	"compress/flate"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"math"
	"net/http"
	"regexp"
	"strings"
	"time"

	"go.uber.org/zap"
)

// ZIP record signatures (APPNOTE 4.3).
const (
	localSignature      = 0x04034b50
	descriptorSignature = 0x08074b50
	centralSignature    = 0x02014b50
	digitalSignature    = 0x05054b50
	zip64EndSignature   = 0x06064b50
	zip64LocatorSig     = 0x07064b50
	endSignature        = 0x06054b50
	zip64ExtraID        = 0x0001
	uint32Max           = 0xFFFFFFFF
)

const (
	// tailProbe is the first read of an archive's end; tailProbeMax also
	// covers the longest archive comment.
	tailProbe    = 1 << 10
	tailProbeMax = 64<<10 + 22
	// probeWindow is one binary-search probe of the central directory, and
	// scanWindow the sequential reads that finish the search.
	probeWindow = 2 << 10
	scanWindow  = 16 << 10
	// stateCommitBytes is how much of a stream may pass between two saved
	// resume points.
	stateCommitBytes = 8 << 20
	// maxRelocations bounds the restarts of one import slice when the
	// archive keeps changing under it.
	maxRelocations = 5
)

// Import states of blocklist_feed.bulk_state.
const (
	// bulkRunning streams the archive's MAL- block.
	bulkRunning = "running"
	// bulkUnsorted streams every member: the archive is not sorted by name.
	bulkUnsorted = "unsorted"
	// bulkWhole reads the archive with one plain GET: the source ignores
	// Range, so nothing resumes.
	bulkWhole = "whole"
)

var (
	// errUnsorted reports a member inside the MAL- block that is not a MAL-
	// member or does not follow the previous name.
	errUnsorted = errors.New("archive members are not sorted by name")
	// errSliceDone ends an import slice at a committed resume point.
	errSliceDone = errors.New("import slice ended")
	// errNoRanges reports a source that ignores Range requests.
	errNoRanges = errors.New("the source ignores Range requests")
)

// memberNamePattern is the name of an advisory member: an OSV ID and .json.
var memberNamePattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}\.json$`)

// archiveTail is what an archive's end tells: its version and where its
// central directory lies.
type archiveTail struct {
	validator    string
	lastModified time.Time
	size         int64
	cdOffset     int64
	cdSize       int64
}

// cdEntry is one central-directory entry.
type cdEntry struct {
	pos    int64 // where the entry starts in the archive
	length int64
	name   string
	local  int64 // the offset of the member's local header
}

func le16(b []byte) uint16 { return binary.LittleEndian.Uint16(b) }
func le32(b []byte) uint32 { return binary.LittleEndian.Uint32(b) }
func le64(b []byte) uint64 { return binary.LittleEndian.Uint64(b) }

// readTail reads the end of the archive: its end-of-central-directory
// record, and the zip64 record when the archive needs one.
func (r *run) readTail(ctx context.Context) (archiveTail, error) {
	path := r.archivePath()
	header := http.Header{}
	header.Set("Range", fmt.Sprintf("bytes=-%d", tailProbe))
	response, err := r.t.send(ctx, http.MethodGet, path, header)
	if err != nil {
		return archiveTail{}, err
	}
	switch response.StatusCode {
	case http.StatusPartialContent:
	case http.StatusOK:
		response.Body.Close()
		return archiveTail{}, errNoRanges
	case http.StatusNotFound:
		response.Body.Close()
		return archiveTail{}, &layoutError{path: path}
	case http.StatusRequestedRangeNotSatisfiable:
		response.Body.Close()
		return archiveTail{}, invalidData("%s is empty", path)
	default:
		response.Body.Close()
		return archiveTail{}, &statusError{path: path, status: response.StatusCode}
	}
	tail := archiveTail{validator: validator(response), lastModified: lastModified(response)}
	start, _, total, err := contentRange(response.Header.Get("Content-Range"))
	if err != nil || total < 0 {
		response.Body.Close()
		return archiveTail{}, invalidData("%s answered an unreadable range", path)
	}
	tail.size = total
	data, err := readBody(response, tailProbe)
	if err != nil {
		return archiveTail{}, err
	}
	end := findEnd(data, start, total)
	if end < 0 && start > 0 {
		if start, data, err = r.fetchSuffix(ctx, tail, min(total, tailProbeMax)); err != nil {
			return archiveTail{}, err
		}
		end = findEnd(data, start, total)
	}
	if end < 0 {
		return archiveTail{}, invalidData("%s has no end-of-central-directory record", path)
	}
	record := data[end:]
	tail.cdSize, tail.cdOffset = int64(le32(record[12:])), int64(le32(record[16:]))
	endPos := start + int64(end)
	if le16(record[10:]) == 0xFFFF || tail.cdSize == uint32Max || tail.cdOffset == uint32Max {
		if endPos < 20 {
			return archiveTail{}, invalidData("%s has a zip64 marker without a locator", path)
		}
		locator, err := r.sliceOrFetch(ctx, tail, data, start, endPos-20, 20)
		if err != nil {
			return archiveTail{}, err
		}
		if le32(locator) != zip64LocatorSig {
			return archiveTail{}, invalidData("%s has no zip64 end-of-central-directory locator", path)
		}
		recordPos := int64(le64(locator[8:]))
		if recordPos < 0 || recordPos+56 > endPos-20 {
			return archiveTail{}, invalidData("%s has an unreadable zip64 locator", path)
		}
		zip64, err := r.sliceOrFetch(ctx, tail, data, start, recordPos, 56)
		if err != nil {
			return archiveTail{}, err
		}
		if le32(zip64) != zip64EndSignature {
			return archiveTail{}, invalidData("%s has no zip64 end-of-central-directory record", path)
		}
		tail.cdSize, tail.cdOffset = int64(le64(zip64[40:])), int64(le64(zip64[48:]))
		endPos = recordPos
	}
	if tail.cdOffset < 0 || tail.cdSize < 0 || tail.cdOffset+tail.cdSize > endPos {
		return archiveTail{}, invalidData("%s has a central directory outside the archive", path)
	}
	return tail, nil
}

// findEnd returns the index in data (which starts at archive offset start)
// of the end-of-central-directory record whose comment runs exactly to the
// archive's end, or -1.
func findEnd(data []byte, start, total int64) int {
	for index := len(data) - 22; index >= 0; index-- {
		if le32(data[index:]) == endSignature && start+int64(index)+22+int64(le16(data[index+20:])) == total {
			return index
		}
	}
	return -1
}

// fetchSuffix reads the last n bytes of the archive version tail names.
func (r *run) fetchSuffix(ctx context.Context, tail archiveTail, n int64) (int64, []byte, error) {
	data, err := r.fetchRange(ctx, tail, tail.size-n, tail.size)
	return tail.size - n, data, err
}

// sliceOrFetch returns archive bytes [from, from+n) from data, which starts
// at offset start, or reads them.
func (r *run) sliceOrFetch(ctx context.Context, tail archiveTail, data []byte, start, from, n int64) ([]byte, error) {
	if from >= start && from+n <= start+int64(len(data)) {
		return data[from-start : from-start+n], nil
	}
	return r.fetchRange(ctx, tail, from, from+n)
}

// fetchRange reads archive bytes [from, to) of the version tail names. A
// different version answers errSourceChanged. Transient failures are retried.
func (r *run) fetchRange(ctx context.Context, tail archiveTail, from, to int64) ([]byte, error) {
	for attempt := 1; ; attempt++ {
		data, err := r.fetchRangeOnce(ctx, tail, from, to)
		if err == nil || !transientError(err) || attempt >= rangeAttempts || ctx.Err() != nil {
			return data, err
		}
		if err := sleepContext(ctx, r.cfg.retryBackoff(attempt)); err != nil {
			return nil, err
		}
	}
}

func (r *run) fetchRangeOnce(ctx context.Context, tail archiveTail, from, to int64) ([]byte, error) {
	path := r.archivePath()
	header := http.Header{}
	header.Set("Range", fmt.Sprintf("bytes=%d-%d", from, to-1))
	if tail.validator != "" {
		header.Set("If-Range", tail.validator)
	}
	response, err := r.t.send(ctx, http.MethodGet, path, header)
	if err != nil {
		return nil, err
	}
	switch response.StatusCode {
	case http.StatusPartialContent:
	case http.StatusOK, http.StatusRequestedRangeNotSatisfiable:
		response.Body.Close()
		return nil, errSourceChanged
	case http.StatusNotFound:
		response.Body.Close()
		return nil, &layoutError{path: path}
	default:
		response.Body.Close()
		return nil, &statusError{path: path, status: response.StatusCode}
	}
	start, last, _, err := contentRange(response.Header.Get("Content-Range"))
	if err != nil || start != from || last != to-1 {
		response.Body.Close()
		return nil, invalidData("%s answered range %q for bytes %d-%d", path, response.Header.Get("Content-Range"), from, to-1)
	}
	data, err := readBody(response, to-from)
	if err != nil {
		return nil, err
	}
	if int64(len(data)) != to-from {
		return nil, io.ErrUnexpectedEOF
	}
	return data, nil
}

// parseCDEntry parses the central-directory entry at data[index:], where data
// starts at archive offset base. It reports false unless data holds the
// whole entry and the entry is plausible: a printable name, bounded field
// lengths and, when data reaches it, a known signature after it.
func parseCDEntry(data []byte, index int, base int64) (cdEntry, bool) {
	if index < 0 || index+46 > len(data) || le32(data[index:]) != centralSignature {
		return cdEntry{}, false
	}
	nameLength, extraLength, commentLength := int(le16(data[index+28:])), int(le16(data[index+30:])), int(le16(data[index+32:]))
	if nameLength == 0 || nameLength > 255 || extraLength > 4096 || commentLength > 4096 {
		return cdEntry{}, false
	}
	length := 46 + nameLength + extraLength + commentLength
	if index+length > len(data) {
		return cdEntry{}, false
	}
	name := data[index+46 : index+46+nameLength]
	for _, c := range name {
		if c < 0x21 || c > 0x7e {
			return cdEntry{}, false
		}
	}
	if next := index + length; next+4 <= len(data) {
		switch le32(data[next:]) {
		case centralSignature, zip64EndSignature, endSignature, digitalSignature:
		default:
			return cdEntry{}, false
		}
	}
	local := int64(le32(data[index+42:]))
	if local == uint32Max {
		extra := data[index+46+nameLength : index+46+nameLength+extraLength]
		var ok bool
		if local, ok = zip64LocalOffset(extra, le32(data[index+24:]) == uint32Max, le32(data[index+20:]) == uint32Max); !ok {
			return cdEntry{}, false
		}
	}
	return cdEntry{pos: base + int64(index), length: int64(length), name: string(name), local: local}, true
}

// zip64LocalOffset reads the local-header offset from a central-directory
// entry's zip64 extra field, which holds the uncompressed size, the
// compressed size and the offset, each only when its 32-bit field is maxed.
func zip64LocalOffset(extra []byte, uncompressed, compressed bool) (int64, bool) {
	for len(extra) >= 4 {
		id, size := le16(extra), int(le16(extra[2:]))
		if 4+size > len(extra) {
			return 0, false
		}
		if id == zip64ExtraID {
			field := extra[4 : 4+size]
			skip := 0
			if uncompressed {
				skip += 8
			}
			if compressed {
				skip += 8
			}
			if skip+8 > len(field) {
				return 0, false
			}
			offset := le64(field[skip:])
			return int64(offset), offset <= math.MaxInt64
		}
		extra = extra[4+size:]
	}
	return 0, false
}

// firstEntryAtOrAfter finds the first central-directory entry whose name is
// at or after key, given that every entry before the entry starting at lo
// sorts before key. It binary-searches the directory with small Range probes
// and finishes with sequential reads. found is false when no entry is.
//
// Every entry it reads must follow the order of the entries before it;
// otherwise the archive is not sorted by name and it returns errUnsorted.
func (r *run) firstEntryAtOrAfter(ctx context.Context, tail archiveTail, key string, lo int64) (entry cdEntry, found bool, err error) {
	cdEnd := tail.cdOffset + tail.cdSize
	hi := cdEnd
	var seen []cdEntry
	sorted := func(next cdEntry) bool {
		for _, earlier := range seen {
			if earlier.pos < next.pos && earlier.name >= next.name || earlier.pos > next.pos && earlier.name <= next.name {
				return false
			}
		}
		seen = append(seen, next)
		return true
	}
	for hi-lo > scanWindow {
		mid := lo + (hi-lo)/2
		probe, ok, err := r.entryAfter(ctx, tail, mid, cdEnd)
		if err != nil {
			return cdEntry{}, false, err
		}
		if ok && !sorted(probe) {
			return cdEntry{}, false, errUnsorted
		}
		switch {
		case !ok || probe.pos >= hi:
			// No entry starts between mid and hi: the answer starts before
			// mid or is the entry at hi, which the scan below reaches.
			hi = mid
		case probe.name < key:
			lo = probe.pos + probe.length
		default:
			hi = probe.pos
		}
	}
	for pos := lo; pos < cdEnd; {
		data, err := r.fetchRange(ctx, tail, pos, min(pos+scanWindow, cdEnd))
		if err != nil {
			return cdEntry{}, false, err
		}
		index := 0
		var match cdEntry
		matched := false
		for {
			candidate, ok := parseCDEntry(data, index, pos)
			if !ok {
				break
			}
			if !sorted(candidate) {
				return cdEntry{}, false, errUnsorted
			}
			if !matched && candidate.name >= key {
				match, matched = candidate, true
			}
			index += int(candidate.length)
		}
		if matched {
			return match, true, nil
		}
		if index == 0 {
			return cdEntry{}, false, invalidData("%s has an unreadable central directory at offset %d", r.archivePath(), pos)
		}
		pos += int64(index)
	}
	return cdEntry{}, false, nil
}

// entryAfter returns the first plausible central-directory entry that starts
// at or after pos, reading a small window and then a larger one.
func (r *run) entryAfter(ctx context.Context, tail archiveTail, pos, cdEnd int64) (cdEntry, bool, error) {
	for _, window := range []int64{probeWindow, scanWindow} {
		data, err := r.fetchRange(ctx, tail, pos, min(pos+window, cdEnd))
		if err != nil {
			return cdEntry{}, false, err
		}
		for index := 0; index+4 <= len(data); index++ {
			if entry, ok := parseCDEntry(data, index, pos); ok {
				return entry, true, nil
			}
		}
		if pos+window >= cdEnd {
			break
		}
	}
	return cdEntry{}, false, nil
}

// locate reads the archive's tail and finds the members to stream next: for
// the MAL- block, from the first member after the last one applied (or the
// first MAL- member) up to the first member after the MAL- names; for an
// unsorted archive, every member. Only then does it record them, together
// with the archive version they belong to, and save the state. A failure
// records nothing, so the next attempt searches again instead of streaming
// an empty or a stale block.
func (r *run) locate(ctx context.Context) error {
	st := &r.st
	var tail archiveTail
	var err error
	for attempt := 1; ; attempt++ {
		tail, err = r.readTail(ctx)
		if err == nil || !transientError(err) || attempt >= rangeAttempts || ctx.Err() != nil {
			break
		}
		if err := sleepContext(ctx, r.cfg.retryBackoff(attempt)); err != nil {
			return err
		}
	}
	if err != nil {
		return err
	}
	start, end := int64(0), tail.cdOffset
	if st.BulkState != bulkUnsorted {
		if start, end, err = r.findBlock(ctx, tail); err != nil {
			return err
		}
		if st.BulkLastName == "" {
			st.BlockBytes = end - start
		}
	}
	if st.BulkVersionAt == nil {
		versionAt := tail.lastModified
		if versionAt.IsZero() {
			versionAt = r.now()
		}
		st.BulkVersionAt = &versionAt
	}
	st.BulkETag, st.BulkStart, st.BulkEnd, st.BulkOffset = tail.validator, start, end, start
	r.cdOffset = tail.cdOffset
	return r.save(ctx)
}

// findBlock searches the central directory of the archive version tail
// names for the MAL- members still to stream, and returns where they start
// and end.
func (r *run) findBlock(ctx context.Context, tail archiveTail) (start, end int64, err error) {
	key := "MAL-"
	if r.st.BulkLastName != "" {
		key = r.st.BulkLastName + "\x00"
	}
	first, found, err := r.firstEntryAtOrAfter(ctx, tail, key, tail.cdOffset)
	if err != nil {
		return 0, 0, err
	}
	start, end, endFrom := tail.cdOffset, tail.cdOffset, tail.cdOffset+tail.cdSize
	if found {
		start, endFrom = first.local, first.pos
	}
	after, found, err := r.firstEntryAtOrAfter(ctx, tail, "MAL.", min(endFrom, tail.cdOffset+tail.cdSize))
	if err != nil {
		return 0, 0, err
	}
	if found {
		end = after.local
	}
	if end < start || end > tail.cdOffset {
		return 0, 0, errUnsorted
	}
	return start, end, nil
}

// importBlock imports the archive's MAL- members, or resumes an import,
// until the import completes, the slice deadline passes or it fails. Every
// committed batch saves its resume point, so a restart, the setup re-exec or
// an idle timeout continue at a member boundary; when the archive changes,
// the import continues after the last member applied. A block is streamed
// only once it is located in the archive version BulkETag names: without a
// validator, it is located again in every call. done reports a completed
// import.
func (r *run) importBlock(ctx context.Context, deadline time.Time) (done bool, err error) {
	st := &r.st
	if st.BulkState == "" {
		st.BulkState, st.BulkETag, st.BulkLastName, st.BulkVersionAt = bulkRunning, "", "", nil
		st.BulkStart, st.BulkEnd, st.BulkOffset = 0, 0, 0
	}
	for relocations := 0; relocations <= maxRelocations; relocations++ {
		if st.BulkETag == "" && st.BulkState != bulkWhole {
			switch err := r.locate(ctx); {
			case errors.Is(err, errNoRanges):
				st.BulkState = bulkWhole
			case errors.Is(err, errSourceChanged):
				continue
			case errors.Is(err, errUnsorted):
				st.BulkState = bulkUnsorted
				continue
			case err != nil:
				return false, err
			}
		}
		err := r.stream(ctx, deadline)
		switch {
		case err == nil:
			return true, r.completeImport(ctx)
		case errors.Is(err, errSliceDone):
			return false, nil
		case errors.Is(err, errSourceChanged):
			// A sorted block resumes after the last member applied; any
			// other stream starts again, and the ledger skips what it holds.
			st.BulkETag = ""
		case errors.Is(err, errUnsorted):
			st.BulkState, st.BulkStart, st.BulkEnd, st.BulkOffset = bulkUnsorted, 0, r.cdOffset, 0
			if r.cdOffset == 0 {
				st.BulkETag = ""
			}
		default:
			return false, err
		}
	}
	return false, fmt.Errorf("%s kept changing during the import", r.archivePath())
}

// stream reads the members of the current import and applies the MAL- ones
// in batches that also save the resume point.
func (r *run) stream(ctx context.Context, deadline time.Time) error {
	st := &r.st
	var source io.Reader
	total := st.BulkEnd - st.BulkStart
	switch st.BulkState {
	case bulkWhole:
		response, err := r.t.send(ctx, http.MethodGet, r.archivePath(), nil)
		if err != nil {
			return err
		}
		defer response.Body.Close()
		switch response.StatusCode {
		case http.StatusOK:
		case http.StatusNotFound:
			return &layoutError{path: r.archivePath()}
		default:
			return &statusError{path: r.archivePath(), status: response.StatusCode}
		}
		if st.BulkVersionAt == nil {
			versionAt := lastModified(response)
			if versionAt.IsZero() {
				versionAt = r.now()
			}
			st.BulkVersionAt = &versionAt
		}
		st.BulkStart, st.BulkEnd, st.BulkOffset, st.BulkLastName = 0, math.MaxInt64, 0, ""
		total = max(response.ContentLength, 0)
		source = response.Body
	default:
		ranged := newRangedReader(ctx, r.t, r.archivePath(), st.BulkETag, st.BulkOffset, st.BulkEnd, r.cfg.bulkChunkMin, r.cfg.bulkChunkMax)
		defer ranged.Close()
		source = ranged
	}
	block := st.BulkState == bulkRunning
	var batch []advisory
	batchRows := 0
	lastName, nextOffset, committed := st.BulkLastName, st.BulkOffset, st.BulkOffset
	// commit writes the batch together with the resume point after it. Until
	// the write succeeds, the state keeps the resume point it had: a failed
	// write, including the one a shutdown makes, is saved later without
	// moving the import past members it did not write.
	commit := func() error {
		writtenOffset, writtenName := st.BulkOffset, st.BulkLastName
		if st.BulkState != bulkWhole {
			st.BulkOffset, st.BulkLastName = nextOffset, lastName
		}
		if _, err := r.apply(ctx, batch, st.BulkForce); err != nil {
			st.BulkOffset, st.BulkLastName = writtenOffset, writtenName
			return err
		}
		if st.BulkOffset > writtenOffset {
			r.progressed = true
		}
		batch, batchRows, committed = nil, 0, nextOffset
		return nil
	}
	want := func(name string) bool { return strings.HasPrefix(name, "MAL-") }
	err := streamMembers(source, st.BulkOffset, st.BulkEnd, want, func(m member) error {
		if block && (!strings.HasPrefix(m.name, "MAL-") || lastName != "" && m.name <= lastName) {
			return errUnsorted
		}
		if m.data != nil {
			if adv, ok := r.parseMember(m); ok {
				batch = append(batch, adv)
				batchRows += len(adv.Rows) + 1
			}
		}
		lastName, nextOffset = m.name, m.next
		r.progress.set(phaseArchive, nextOffset-st.BulkStart, total)
		if batchRows < replaceBatchRows && nextOffset-committed < stateCommitBytes {
			return nil
		}
		if err := commit(); err != nil {
			return err
		}
		if !r.now().Before(deadline) && st.BulkState != bulkWhole {
			return errSliceDone
		}
		return nil
	})
	var store *storeError
	if errors.As(err, &store) || errors.Is(err, errSliceDone) {
		return err
	}
	// Whatever ended the stream, the members read before it are valid. After
	// a shutdown they cannot be written, and the import reads them again.
	if commitErr := commit(); commitErr != nil {
		return commitErr
	}
	if err == nil && st.BulkState == bulkWhole {
		st.BulkOffset = st.BulkEnd
	}
	return err
}

// parseMember decodes one advisory member. A member that is not a usable
// record, or whose id is not its name, is counted as malformed and skipped.
func (r *run) parseMember(m member) (advisory, bool) {
	adv, err := parseAdvisory(bytes.NewReader(m.data), r.eco, r.osv)
	if err != nil && adv.Outcome != outcomeInvalid || adv.ID != strings.TrimSuffix(m.name, ".json") {
		r.malformed.Add(1)
		zap.L().Debug("blocklist: skipping malformed advisory",
			zap.String("ecosystem", r.eco), zap.String("file", m.name), zap.Error(err))
		return advisory{}, false
	}
	if err != nil {
		r.malformed.Add(1)
		zap.L().Debug("blocklist: advisory names an invalid identity; it blocks nothing",
			zap.String("ecosystem", r.eco), zap.String("file", m.name), zap.Error(err))
	}
	return adv, true
}

// completeImport records a finished import: the ecosystem's data now blocks,
// the cursor moves to the first archive version the import used, and a head
// check of the change feed follows at once.
func (r *run) completeImport(ctx context.Context) error {
	st := &r.st
	now := r.now()
	if st.ImportedAt == nil {
		st.ImportedAt = &now
	}
	versionAt := now
	if st.BulkVersionAt != nil {
		versionAt = *st.BulkVersionAt
	}
	if st.DataAsOf == nil || versionAt.After(*st.DataAsOf) {
		st.DataAsOf = &versionAt
	}
	st.ParserVersion = r.cfg.parserVersion
	// A source without a change feed is validated by its archive; any other
	// reads its feed next, from the cursor.
	r.archiveValidator = st.BulkETag
	st.FeedETag, st.FeedLastModified = "", nil
	if st.Layout == layoutArchiveOnly {
		st.FeedETag = r.archiveValidator
	}
	st.BulkState, st.BulkETag, st.BulkVersionAt, st.BulkLastName, st.BulkForce = "", "", nil, "", false
	st.BulkStart, st.BulkEnd, st.BulkOffset = 0, 0, 0
	st.NextCheckAt = &now
	return r.save(ctx)
}

// member is one archive member as streamMembers reads it.
type member struct {
	name   string
	offset int64 // its local header
	next   int64 // the offset after it, data descriptor included
	data   []byte
}

// posReader counts the bytes consumed from a buffered reader, so member
// boundaries are exact archive offsets.
type posReader struct {
	r   *bufio.Reader
	pos int64
}

func (p *posReader) Read(b []byte) (int, error) {
	n, err := p.r.Read(b)
	p.pos += int64(n)
	return n, err
}

func (p *posReader) ReadByte() (byte, error) {
	c, err := p.r.ReadByte()
	if err == nil {
		p.pos++
	}
	return c, err
}

func (p *posReader) discard(n int64) error {
	for n > 0 {
		step := int(min(n, 1<<30))
		discarded, err := p.r.Discard(step)
		p.pos += int64(discarded)
		n -= int64(discarded)
		if err != nil {
			return truncated(err)
		}
	}
	return nil
}

func (p *posReader) readFull(b []byte) error {
	_, err := io.ReadFull(p, b)
	return truncated(err)
}

// truncated reports an archive that ends inside a member as invalid data;
// transport errors pass unchanged.
func truncated(err error) error {
	if err == io.EOF || err == io.ErrUnexpectedEOF {
		return invalidData("the archive ends inside a member")
	}
	return err
}

// streamMembers reads local file headers from src, which starts at archive
// offset base, until end or the central directory. A member that want
// accepts is decompressed (deflate or stored), limited to memberMaxBytes and
// checked against its CRC-32; others are skipped. fn receives every member in
// order. Data descriptors are read for deflated members, with or without
// their signature and with 4- or 8-byte sizes.
func streamMembers(src io.Reader, base, end int64, want func(name string) bool, fn func(member) error) error {
	p := &posReader{r: bufio.NewReaderSize(src, 64<<10), pos: base}
	var header [30]byte
	for p.pos < end {
		offset := p.pos
		if _, err := io.ReadFull(p, header[:4]); err != nil {
			if err == io.EOF && end == math.MaxInt64 {
				return invalidData("the archive ends before its central directory")
			}
			return truncated(err)
		}
		switch le32(header[:]) {
		case localSignature:
		case centralSignature, endSignature, zip64EndSignature, digitalSignature:
			return nil
		default:
			return invalidData("no member header at archive offset %d", offset)
		}
		if err := p.readFull(header[4:]); err != nil {
			return err
		}
		flags, method := le16(header[6:]), le16(header[8:])
		crc, compressed, uncompressed := le32(header[14:]), int64(le32(header[18:])), int64(le32(header[22:]))
		meta := make([]byte, int(le16(header[26:]))+int(le16(header[28:])))
		if err := p.readFull(meta); err != nil {
			return err
		}
		nameLength := int(le16(header[26:]))
		m := member{name: string(meta[:nameLength]), offset: offset}
		zip64 := compressed == uint32Max || uncompressed == uint32Max
		if zip64 {
			var ok bool
			if uncompressed, compressed, ok = zip64Sizes(meta[nameLength:], uncompressed, compressed); !ok {
				return invalidData("member %q has an unreadable zip64 field", m.name)
			}
		}
		if flags&1 != 0 {
			return invalidData("member %q is encrypted", m.name)
		}
		wanted := want(m.name)
		if wanted && !memberNamePattern.MatchString(m.name) {
			return invalidData("member name %q is not an advisory file name", m.name)
		}
		descriptor := flags&8 != 0
		dataStart := p.pos
		var produced int64
		var err error
		switch {
		case method == 0 && descriptor:
			return invalidData("stored member %q has a data descriptor", m.name)
		case method == 0:
			if compressed != uncompressed {
				return invalidData("stored member %q has two sizes", m.name)
			}
			if !wanted {
				err = p.discard(compressed)
				break
			}
			if compressed > memberMaxBytes {
				return invalidData("member %q exceeds %d bytes", m.name, memberMaxBytes)
			}
			m.data = make([]byte, compressed)
			err = p.readFull(m.data)
			produced = compressed
		case method == 8 && !descriptor && !wanted:
			err = p.discard(compressed)
		case method == 8:
			var data io.Reader = p
			if !descriptor {
				data = io.LimitReader(p, compressed)
			}
			m.data, produced, err = inflate(data, wanted, m.name)
			if err == nil && !descriptor {
				// Some writers pad after the deflate stream.
				err = p.discard(compressed - (p.pos - dataStart))
			}
		default:
			return invalidData("member %q uses compression method %d", m.name, method)
		}
		if err != nil {
			return err
		}
		consumed := p.pos - dataStart
		if descriptor {
			if crc, err = readDescriptor(p, zip64, consumed, produced, m.name); err != nil {
				return err
			}
		} else if consumed != compressed || wanted && produced != uncompressed {
			return invalidData("member %q does not match its sizes", m.name)
		}
		if wanted && crc32.ChecksumIEEE(m.data) != crc {
			return invalidData("member %q fails its CRC-32 check", m.name)
		}
		m.next = p.pos
		if err := fn(m); err != nil {
			return err
		}
	}
	return nil
}

// inflate decompresses one deflate stream from r, which reads exactly the
// stream when it is a posReader. It keeps the output, never more than
// memberMaxBytes, only when keep is set; a skipped member is only decoded to
// find its end.
func inflate(r io.Reader, keep bool, name string) ([]byte, int64, error) {
	reader := flate.NewReader(r)
	defer reader.Close()
	var output bytes.Buffer
	sink := io.Discard
	var source io.Reader = reader
	if keep {
		sink, source = &output, io.LimitReader(reader, memberMaxBytes+1)
	}
	produced, err := io.Copy(sink, source)
	var corrupt flate.CorruptInputError
	switch {
	case errors.As(err, &corrupt):
		return nil, 0, invalidData("member %q is not a valid deflate stream", name)
	case err != nil:
		return nil, 0, truncated(err)
	case keep && produced > memberMaxBytes:
		return nil, 0, invalidData("member %q exceeds %d bytes", name, memberMaxBytes)
	}
	if !keep {
		return nil, produced, nil
	}
	return output.Bytes(), produced, nil
}

// zip64Sizes reads the sizes a local header's zip64 extra field holds.
func zip64Sizes(extra []byte, uncompressed, compressed int64) (int64, int64, bool) {
	for len(extra) >= 4 {
		id, size := le16(extra), int(le16(extra[2:]))
		if 4+size > len(extra) {
			return 0, 0, false
		}
		if id == zip64ExtraID {
			field := extra[4 : 4+size]
			if uncompressed == uint32Max {
				if len(field) < 8 {
					return 0, 0, false
				}
				uncompressed, field = int64(le64(field)), field[8:]
			}
			if compressed == uint32Max {
				if len(field) < 8 {
					return 0, 0, false
				}
				compressed = int64(le64(field))
			}
			return uncompressed, compressed, uncompressed >= 0 && compressed >= 0
		}
		extra = extra[4+size:]
	}
	return 0, 0, false
}

// readDescriptor reads the data descriptor after a member and returns its
// CRC-32 once its sizes match what the member consumed and produced.
func readDescriptor(p *posReader, zip64 bool, consumed, produced int64, name string) (uint32, error) {
	var word [4]byte
	if err := p.readFull(word[:]); err != nil {
		return 0, err
	}
	if le32(word[:]) == descriptorSignature {
		if err := p.readFull(word[:]); err != nil {
			return 0, err
		}
	}
	crc := le32(word[:])
	sizes := make([]byte, 8)
	if zip64 {
		sizes = make([]byte, 16)
	}
	if err := p.readFull(sizes); err != nil {
		return 0, err
	}
	var compressed, uncompressed int64
	if zip64 {
		compressed, uncompressed = int64(le64(sizes)), int64(le64(sizes[8:]))
	} else {
		compressed, uncompressed = int64(le32(sizes)), int64(le32(sizes[4:]))
	}
	if compressed != consumed || uncompressed != produced {
		return 0, invalidData("member %q does not match its data descriptor", name)
	}
	return crc, nil
}
