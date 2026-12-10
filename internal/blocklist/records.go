package blocklist

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"sync"
	"time"
)

const (
	// defaultRecordBytes seeds the moving average of one record's size.
	defaultRecordBytes = 3 << 10
	// recordHeaderBytes approximates one record's response headers.
	recordHeaderBytes = 600
	// recordAttempts bounds the requests for one record in one run.
	recordAttempts = 3
	// maxRetryAfter caps how long a Retry-After answer is honoured.
	maxRetryAfter = time.Minute
)

// recordFetch is the outcome of fetching a set of advisory records.
type recordFetch struct {
	accepted []advisory
	// unresolved maps each ID that could not be applied (missing, an older
	// copy, or unreachable) to its line time.
	unresolved map[string]time.Time
	// missing counts records that answered 404.
	missing int
	// failure is a transport failure that left records unresolved.
	failure error
}

// fetchRecords fetches the record of each pending ID with recordWorkers
// concurrent requests. A record is accepted only when it answers 200, names
// the same ID and is at least as new as its feed line; an older copy (a
// stale edge cache) or a 404 stays unresolved, so nothing that was not seen
// is recorded.
func (r *run) fetchRecords(ctx context.Context, pending map[string]time.Time) recordFetch {
	ids := make([]string, 0, len(pending))
	for id := range pending {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	result := recordFetch{unresolved: make(map[string]time.Time)}
	accepted := make(map[string]bool, len(ids))
	var mu sync.Mutex
	jobs := make(chan string)
	var workers sync.WaitGroup
	for range min(r.cfg.recordWorkers, len(ids)) {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for id := range jobs {
				adv, missing, err := r.fetchRecord(ctx, id, pending[id])
				mu.Lock()
				switch {
				case err == nil:
					result.accepted = append(result.accepted, adv)
					accepted[id] = true
				case missing:
					result.missing++
				case !errors.Is(err, errStaleRecord) && result.failure == nil:
					result.failure = err
				}
				mu.Unlock()
			}
		}()
	}
	for _, id := range ids {
		if ctx.Err() != nil {
			break
		}
		jobs <- id
	}
	close(jobs)
	workers.Wait()
	for _, id := range ids {
		if !accepted[id] {
			result.unresolved[id] = pending[id]
		}
	}
	sort.Slice(result.accepted, func(i, j int) bool { return result.accepted[i].ID < result.accepted[j].ID })
	return result
}

// errStaleRecord is a record older than its feed line.
var errStaleRecord = errors.New("the record is older than its feed line")

// fetchRecord fetches one record, retrying transient failures. missing
// reports a 404.
func (r *run) fetchRecord(ctx context.Context, id string, line time.Time) (adv advisory, missing bool, err error) {
	for attempt := 1; ; attempt++ {
		var retryAfter time.Duration
		adv, missing, retryAfter, err = r.fetchRecordOnce(ctx, id, line)
		if err == nil || missing || errors.Is(err, errStaleRecord) || !transientError(err) || attempt >= recordAttempts || ctx.Err() != nil {
			return adv, missing, err
		}
		wait := r.cfg.retryBackoff(attempt)
		if retryAfter > wait {
			wait = min(retryAfter, maxRetryAfter)
		}
		if sleepContext(ctx, wait) != nil {
			return adv, missing, err
		}
	}
}

func (r *run) fetchRecordOnce(ctx context.Context, id string, line time.Time) (advisory, bool, time.Duration, error) {
	requestCtx, cancel := context.WithTimeout(ctx, r.cfg.recordTimeout)
	defer cancel()
	path := r.recordPath(id)
	before := r.t.bytes.Load()
	response, err := r.t.send(requestCtx, http.MethodGet, path, nil)
	if err != nil {
		return advisory{}, false, 0, err
	}
	switch response.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound:
		response.Body.Close()
		return advisory{}, true, 0, &layoutError{path: path}
	default:
		response.Body.Close()
		retryAfter := time.Duration(0)
		if seconds, err := strconv.Atoi(response.Header.Get("Retry-After")); err == nil && seconds > 0 {
			retryAfter = time.Duration(seconds) * time.Second
		}
		return advisory{}, false, retryAfter, &statusError{path: path, status: response.StatusCode}
	}
	data, err := readBody(response, memberMaxBytes)
	if err != nil {
		return advisory{}, false, 0, err
	}
	r.noteRecordBytes(r.t.bytes.Load() - before + recordHeaderBytes)
	adv, err := parseAdvisory(bytes.NewReader(data), r.eco, r.osv)
	if errors.Is(err, errUndecodable) || adv.ID != id {
		r.malformed.Add(1)
		return advisory{}, false, 0, invalidData("%s is not the record of %s", path, id)
	}
	if adv.Modified.Before(line) {
		return advisory{}, false, 0, errStaleRecord
	}
	if err != nil {
		r.malformed.Add(1)
	}
	return adv, false, 0, nil
}

// noteRecordBytes folds one record's size into the moving average.
func (r *run) noteRecordBytes(n int64) {
	r.recordMu.Lock()
	defer r.recordMu.Unlock()
	if r.st.RecordBytes <= 0 {
		r.st.RecordBytes = defaultRecordBytes
	}
	r.st.RecordBytes += (n - r.st.RecordBytes) / 8
}

// recordGone reports whether an advisory's record is gone from the source:
// true only when it answers 404.
func (r *run) recordGone(ctx context.Context, id string) (bool, error) {
	requestCtx, cancel := context.WithTimeout(ctx, r.cfg.recordTimeout)
	defer cancel()
	response, err := r.t.send(requestCtx, http.MethodHead, r.recordPath(id), nil)
	if err != nil {
		return false, err
	}
	response.Body.Close()
	switch response.StatusCode {
	case http.StatusNotFound:
		return true, nil
	case http.StatusOK:
		return false, nil
	default:
		return false, &statusError{path: r.recordPath(id), status: response.StatusCode}
	}
}
