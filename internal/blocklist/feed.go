package blocklist

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// feedLinePattern is one line of a per-ecosystem modified_id.csv: an RFC 3339
// UTC time with up to nine fractional digits, a comma and an OSV ID.
var feedLinePattern = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z,[A-Za-z0-9._-]{1,64}$`)

type feedMode int

const (
	// feedHead reads the newest lines until the cursor minus the overlap,
	// conditionally on the stored validators.
	feedHead feedMode = iota
	// feedFull reads the whole feed and lists every MAL ID in it.
	feedFull
)

// maxFeedRestarts bounds how often a full read restarts when the feed
// changes under it.
const maxFeedRestarts = 3

// feedResult is what one read of the change feed found.
type feedResult struct {
	notModified bool
	// pending maps each MAL ID whose line is newer than the ledger's version
	// to its line time.
	pending map[string]time.Time
	// newestLine is the newest line time read; zero when nothing was read.
	newestLine   time.Time
	etag         string
	lastModified time.Time
	// stale marks a copy older than one already seen from this source: a
	// stale edge cache. Nothing from it may delete or move a validator.
	stale bool
	// switchToArchive stops a head read whose pending records would cost
	// more than streaming the archive's MAL- block again.
	switchToArchive bool
	// malIDs lists every MAL ID of a full read.
	malIDs map[string]struct{}
	// readBytes is where a head read stopped.
	readBytes int64
}

// feedReader parses the change feed as it arrives.
type feedReader struct {
	r          *run
	mode       feedMode
	stopBefore time.Time
	result     feedResult
	partial    []byte
	candidates map[string]time.Time
	consumed   int64
	stopped    bool
}

// readFeed reads the ecosystem's modified_id.csv. A head read asks for the
// first bytes with the stored validators, so an unchanged feed answers 304,
// and continues with doubling ranges tied to the first answer's ETag; it
// stops at the first line older than the cursor minus feedOverlap, or early
// when the pending records would cost more than the archive's MAL- block. A
// full read takes the whole feed in feedChunkMax ranges, restarting when the
// feed changes, and must end exactly at the size the server reported.
func (r *run) readFeed(ctx context.Context, mode feedMode) (_ feedResult, err error) {
	defer func() { r.feedRead = r.feedRead || err == nil }()
	st := &r.st
	f := &feedReader{r: r, mode: mode, candidates: make(map[string]time.Time)}
	f.result.pending = make(map[string]time.Time)
	if mode == feedFull {
		f.result.malIDs = make(map[string]struct{})
	} else if st.DataAsOf != nil {
		f.stopBefore = st.DataAsOf.Add(-feedOverlap)
	}
	size := r.cfg.feedChunkMax
	if mode == feedHead {
		size = min(max(2*st.FeedReadBytes, r.cfg.feedChunkMin), r.cfg.feedChunkMax)
	}
	header := http.Header{}
	header.Set("Range", fmt.Sprintf("bytes=0-%d", size-1))
	if mode == feedHead {
		if st.FeedETag != "" {
			header.Set("If-None-Match", st.FeedETag)
		}
		if st.FeedLastModified != nil {
			header.Set("If-Modified-Since", st.FeedLastModified.UTC().Format(http.TimeFormat))
		}
	}
	response, err := r.t.send(ctx, http.MethodGet, r.feedPath(), header)
	if err != nil {
		return feedResult{}, err
	}
	switch response.StatusCode {
	case http.StatusNotModified:
		response.Body.Close()
		f.result.notModified = true
		return f.result, nil
	case http.StatusPartialContent, http.StatusOK:
	case http.StatusRequestedRangeNotSatisfiable:
		// An empty feed has no first byte.
		response.Body.Close()
		return f.finish(ctx)
	case http.StatusNotFound:
		response.Body.Close()
		return feedResult{}, &layoutError{path: r.feedPath()}
	default:
		response.Body.Close()
		return feedResult{}, &statusError{path: r.feedPath(), status: response.StatusCode}
	}
	f.result.etag, f.result.lastModified = response.Header.Get("ETag"), lastModified(response)
	if st.FeedNewestSeen != nil && !f.result.lastModified.IsZero() && f.result.lastModified.Before(*st.FeedNewestSeen) {
		f.result.stale = true
		if mode == feedFull {
			response.Body.Close()
			return f.result, nil
		}
	}
	ifRange := validator(response)
	for restarts := 0; ; {
		var total int64 = -1
		if response.StatusCode == http.StatusPartialContent {
			start, _, size, err := contentRange(response.Header.Get("Content-Range"))
			response.Header.Del("Content-Range")
			if err != nil || start != f.consumed {
				response.Body.Close()
				return feedResult{}, invalidData("%s answered an unexpected range", r.feedPath())
			}
			total = size
		} else {
			// A whole body: the server ignores Range, or the feed changed
			// between two ranges and this is its new version.
			f.reset()
			total = response.ContentLength
		}
		err := f.consume(ctx, response.Body)
		response.Body.Close()
		if err != nil {
			return feedResult{}, err
		}
		if f.stopped {
			return f.finish(ctx)
		}
		if response.StatusCode == http.StatusOK || total >= 0 && f.consumed >= total {
			if total >= 0 && f.consumed != total {
				return feedResult{}, invalidData("%s ended after %d of %d bytes", r.feedPath(), f.consumed, total)
			}
			return f.finish(ctx)
		}
		if total < 0 {
			return feedResult{}, invalidData("%s answered a range without its size", r.feedPath())
		}
		if mode == feedHead {
			size = min(2*size, r.cfg.feedChunkMax)
		}
		header := http.Header{}
		header.Set("Range", fmt.Sprintf("bytes=%d-%d", f.consumed, min(f.consumed+size, total)-1))
		if ifRange != "" {
			header.Set("If-Range", ifRange)
		}
		if response, err = r.t.send(ctx, http.MethodGet, r.feedPath(), header); err != nil {
			return feedResult{}, err
		}
		switch response.StatusCode {
		case http.StatusPartialContent:
		case http.StatusOK:
			restarts++
			if restarts > maxFeedRestarts {
				response.Body.Close()
				return feedResult{}, fmt.Errorf("%s kept changing while it was read", r.feedPath())
			}
			f.result.etag, f.result.lastModified, ifRange = response.Header.Get("ETag"), lastModified(response), validator(response)
		case http.StatusNotFound:
			response.Body.Close()
			return feedResult{}, &layoutError{path: r.feedPath()}
		default:
			response.Body.Close()
			return feedResult{}, &statusError{path: r.feedPath(), status: response.StatusCode}
		}
	}
}

// reset forgets what an earlier version of the feed said.
func (f *feedReader) reset() {
	f.partial, f.consumed, f.stopped = f.partial[:0], 0, false
	f.candidates = make(map[string]time.Time)
	f.result.pending = make(map[string]time.Time)
	f.result.newestLine = time.Time{}
	if f.mode == feedFull {
		f.result.malIDs = make(map[string]struct{})
	}
}

// consume parses body line by line until it ends or a head read stops.
func (f *feedReader) consume(ctx context.Context, body io.Reader) error {
	buffer := make([]byte, 32<<10)
	for !f.stopped {
		n, err := body.Read(buffer)
		data := buffer[:n]
		for len(data) > 0 && !f.stopped {
			newline := bytes.IndexByte(data, '\n')
			if newline < 0 {
				if len(f.partial)+len(data) > 256 {
					return invalidData("%s has an overlong line", f.r.feedPath())
				}
				f.partial = append(f.partial, data...)
				f.consumed += int64(len(data))
				break
			}
			line := data[:newline]
			if len(f.partial) > 0 {
				line = append(f.partial, line...)
			}
			f.consumed += int64(newline + 1)
			data = data[newline+1:]
			if err := f.line(ctx, strings.TrimSuffix(string(line), "\r")); err != nil {
				return err
			}
			f.partial = f.partial[:0]
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// line handles one feed line.
func (f *feedReader) line(ctx context.Context, line string) error {
	if line == "" {
		return nil
	}
	if !feedLinePattern.MatchString(line) {
		return invalidData("%s has an unreadable line", f.r.feedPath())
	}
	stamp, id, _ := strings.Cut(line, ",")
	at, err := time.Parse(time.RFC3339Nano, stamp)
	if err != nil || at.Before(earliestModified) || !at.Before(latestModified) {
		return invalidData("%s has an unreadable time", f.r.feedPath())
	}
	if !f.stopBefore.IsZero() && at.Before(f.stopBefore) {
		f.stopped = true
		f.result.readBytes = f.consumed
		return nil
	}
	if at.After(f.result.newestLine) {
		f.result.newestLine = at
	}
	if !strings.HasPrefix(id, "MAL-") {
		return nil
	}
	if f.result.malIDs != nil {
		f.result.malIDs[id] = struct{}{}
	}
	if previous, seen := f.candidates[id]; !seen || at.After(previous) {
		f.candidates[id] = at
	}
	if len(f.candidates) >= ledgerBatch {
		return f.resolveCandidates(ctx)
	}
	return nil
}

// resolveCandidates compares the collected MAL lines with the ledger and
// checks the cost of the pending records against the archive's block.
func (f *feedReader) resolveCandidates(ctx context.Context) error {
	if len(f.candidates) == 0 {
		return nil
	}
	ids := make([]string, 0, len(f.candidates))
	for id := range f.candidates {
		ids = append(ids, id)
	}
	versions, err := f.r.ledgerVersions(ctx, ids)
	if err != nil {
		return err
	}
	for id, at := range f.candidates {
		if version, known := versions[id]; !known || at.UnixNano() > version {
			if previous, seen := f.result.pending[id]; !seen || at.After(previous) {
				f.result.pending[id] = at
			}
		}
	}
	f.candidates = make(map[string]time.Time)
	st := &f.r.st
	if f.mode == feedHead && !f.r.restreamed && st.Layout != layoutRecordsOnly && st.BlockBytes > 0 &&
		float64(int64(len(f.result.pending))*max(st.RecordBytes, defaultRecordBytes)) > archiveCostFactor*float64(st.BlockBytes+64<<10) {
		f.result.switchToArchive = true
		f.stopped = true
		f.result.readBytes = f.consumed
	}
	return nil
}

// finish resolves the last candidates and the trailing line.
func (f *feedReader) finish(ctx context.Context) (feedResult, error) {
	if !f.stopped && len(f.partial) > 0 {
		line := string(f.partial)
		f.partial = f.partial[:0]
		if err := f.line(ctx, strings.TrimSuffix(line, "\r")); err != nil {
			return feedResult{}, err
		}
	}
	if !f.result.switchToArchive {
		if err := f.resolveCandidates(ctx); err != nil {
			return feedResult{}, err
		}
	}
	if f.result.readBytes == 0 {
		f.result.readBytes = f.consumed
	}
	return f.result, nil
}
