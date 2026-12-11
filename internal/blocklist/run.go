package blocklist

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"go.uber.org/zap"

	"depsilo/internal/db"
)

// Source layouts of blocklist_feed.layout.
const (
	layoutFull        = "full"
	layoutArchiveOnly = "archive_only"
	layoutRecordsOnly = "records_only"
)

// Progress phases of an ecosystem's work.
const (
	phaseArchive = "archive"
	phaseRecords = "records"
	phaseFeed    = "feed"
)

// Outcomes of one run, for the log line.
const (
	outcomeNotModified = "not_modified"
	outcomeUpdated     = "updated"
	outcomeImporting   = "importing"
	outcomeImportDone  = "imported"
	outcomeStale       = "stale_copy"
)

// fullCheckForced marks a full check that must run at the next check (the
// source changed): the epoch is always more than fullCheckEvery ago.
var fullCheckForced = time.Unix(0, 0).UTC()

// tuning holds the sync's sizes and timings; tests shrink them.
type tuning struct {
	parserVersion int
	bulkChunkMin  int64
	bulkChunkMax  int64
	feedChunkMin  int64
	feedChunkMax  int64
	recordWorkers int
	recordTimeout time.Duration
	idleTimeout   time.Duration
	importSlice   time.Duration
	retryBackoff  func(attempt int) time.Duration
}

func defaultTuning() tuning {
	return tuning{
		parserVersion: parserVersion,
		bulkChunkMin:  bulkChunkMin,
		bulkChunkMax:  bulkChunkMax,
		feedChunkMin:  feedChunkMin,
		feedChunkMax:  feedChunkMax,
		recordWorkers: recordWorkers,
		recordTimeout: recordTimeout,
		idleTimeout:   idleTimeout,
		importSlice:   importSlice,
		retryBackoff: func(attempt int) time.Duration {
			return time.Duration(1<<(2*(attempt-1))) * time.Second
		},
	}
}

// progress is an ecosystem's work in flight, which the status reports.
type progress struct {
	mu    sync.Mutex
	phase string
	done  int64
	total int64
}

func (p *progress) set(phase string, done, total int64) {
	if p == nil {
		return
	}
	p.mu.Lock()
	p.phase, p.done, p.total = phase, done, total
	p.mu.Unlock()
}

func (p *progress) snapshot() (string, int64, int64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.phase, p.done, p.total
}

// run is one unit of work for one ecosystem: a slice of its import, or a
// check of its change feed.
type run struct {
	store    *Store
	cfg      tuning
	t        *transfer
	eco      string
	osv      string
	st       db.BlocklistFeed
	now      func() time.Time
	progress *progress
	// unresolved counts, per advisory ID, the consecutive runs in which its
	// record could not be applied.
	unresolved map[string]int
	interval   time.Duration
	// forceFull runs the full check now and lifts the deletion cap.
	forceFull bool
	// progressed reports whether this run applied an advisory or moved an
	// import's resume point forward.
	progressed bool
	// restreamed reports that this run streamed the archive's block again,
	// so it does not switch to it a second time.
	restreamed bool
	// feedRead reports that the change feed answered in this run, so a 404
	// later in the run shows no missing feed.
	feedRead bool
	// startBytes is BytesTotal when the run started.
	startBytes int64
	// cdOffset is where the archive's central directory starts, which ends
	// the members of an unsorted archive.
	cdOffset int64
	// archiveValidator is the validator of the archive an import completed
	// in this run.
	archiveValidator string
	malformed        atomic.Int64
	recordMu         sync.Mutex
	applied          int
	deleted          int
}

func (r *run) archivePath() string { return url.PathEscape(r.osv) + "/all.zip" }
func (r *run) feedPath() string    { return url.PathEscape(r.osv) + "/modified_id.csv" }
func (r *run) recordPath(id string) string {
	return url.PathEscape(r.osv) + "/" + url.PathEscape(id) + ".json"
}

// meter copies this run's transfer bytes into the state's counters.
func (r *run) meter() {
	r.st.BytesLastRun = r.t.bytes.Load()
	r.st.BytesTotal = r.startBytes + r.st.BytesLastRun
}

// save writes the state.
func (r *run) save(ctx context.Context) error {
	r.meter()
	if err := r.store.SaveFeedState(ctx, r.st); err != nil {
		return &storeError{err: err}
	}
	return nil
}

// apply writes advisories together with the state.
func (r *run) apply(ctx context.Context, advisories []advisory, force bool) (int, error) {
	r.meter()
	applied, err := r.store.ApplyAdvisories(ctx, r.eco, advisories, applyOptions{Force: force, State: &r.st})
	if err != nil {
		return applied, &storeError{err: err}
	}
	if applied > 0 {
		r.progressed = true
	}
	r.applied += applied
	return applied, nil
}

func (r *run) ledgerVersions(ctx context.Context, ids []string) (map[string]int64, error) {
	versions, err := r.store.LedgerVersions(ctx, r.eco, ids)
	if err != nil {
		return nil, &storeError{err: err}
	}
	return versions, nil
}

// needsImport reports whether the ecosystem's data is not imported yet, or an
// import of the archive's block is in progress.
func needsImport(st db.BlocklistFeed) bool { return st.ImportedAt == nil || st.BulkState != "" }

// fullCheckDue reports whether the weekly full check is due.
func fullCheckDue(st db.BlocklistFeed, now time.Time) bool {
	base := st.LastFullAt
	if base == nil {
		base = st.ImportedAt
	}
	return base != nil && !now.Before(base.Add(fullCheckEvery))
}

// prepare applies what changed since the state was written: a different
// source restarts validators, the import and the failure count, so nothing
// the old source answered decides this one's layout, and forces a full
// check; a different parser re-derives every advisory from the archive.
func (r *run) prepare(sourceKey string) {
	st := &r.st
	if st.SourceKey != sourceKey {
		if st.SourceKey != "" {
			st.FeedETag, st.FeedLastModified, st.FeedNewestSeen = "", nil, nil
			st.Layout = ""
			st.Failures, st.LastError, st.ErrorKind, st.HTTPStatus = 0, "", "", 0
			if st.BulkState != "" {
				r.restartImport(st.BulkForce)
			}
			if st.ImportedAt != nil {
				forced := fullCheckForced
				st.LastFullAt = &forced
			}
		}
		st.SourceKey = sourceKey
	}
	if st.ParserVersion != r.cfg.parserVersion {
		if st.ImportedAt != nil || st.BulkState != "" {
			if st.Layout == layoutRecordsOnly {
				st.Layout = ""
			}
			r.restartImport(true)
		}
		st.ParserVersion = r.cfg.parserVersion
	}
	if st.Layout == "" {
		st.Layout = layoutFull
	}
}

// restartImport starts the archive's block over.
func (r *run) restartImport(force bool) {
	st := &r.st
	st.BulkState, st.BulkETag, st.BulkLastName, st.BulkVersionAt, st.BulkForce = bulkRunning, "", "", nil, force
	st.BulkStart, st.BulkEnd, st.BulkOffset = 0, 0, 0
}

// work does the ecosystem's due work and returns its outcome.
func (r *run) work(ctx context.Context) (string, error) {
	if needsImport(r.st) {
		return r.importStep(ctx)
	}
	full := r.forceFull || fullCheckDue(r.st, r.now())
	switch {
	case r.st.Layout == layoutArchiveOnly:
		return r.archiveOnlyCheck(ctx, full)
	case full:
		return r.fullCheck(ctx)
	}
	return r.headCheck(ctx)
}

// importStep imports the ecosystem's data, a slice at a time.
func (r *run) importStep(ctx context.Context) (string, error) {
	st := &r.st
	if st.Layout == layoutRecordsOnly {
		return r.recordsImport(ctx)
	}
	deadline := r.now().Add(r.cfg.importSlice)
	done, err := r.importBlock(ctx, deadline)
	var layout *layoutError
	switch {
	case err == nil && !done:
		return outcomeImporting, nil
	case err == nil:
		// The feed is read from the archive's version on, at once.
		r.restreamed = true
		if _, err := r.headCheck(ctx); err != nil {
			return outcomeImportDone, err
		}
		return outcomeImportDone, nil
	case errors.As(err, &layout) && layout.path == r.archivePath():
		// Without an archive, the import fetches every record.
		st.Layout = layoutRecordsOnly
		r.clearImport()
		return r.recordsImport(ctx)
	}
	return "", err
}

// clearImport forgets an import of the archive's block.
func (r *run) clearImport() {
	st := &r.st
	st.BulkState, st.BulkETag, st.BulkLastName, st.BulkVersionAt, st.BulkForce = "", "", "", nil, false
	st.BulkStart, st.BulkEnd, st.BulkOffset = 0, 0, 0
}

// recordsImport imports a source without an archive: the whole feed is read
// and every MAL record newer than the ledger is fetched, in batches that
// commit as they go, until the slice ends.
func (r *run) recordsImport(ctx context.Context) (string, error) {
	st := &r.st
	r.progress.set(phaseFeed, 0, 0)
	result, err := r.readFeed(ctx, feedFull)
	if err != nil {
		return "", err
	}
	if result.stale {
		return outcomeStale, nil
	}
	r.noteFeedVersion(result)
	deadline := r.now().Add(r.cfg.importSlice)
	unresolved, finished, err := r.applyPending(ctx, result.pending, deadline)
	if err != nil {
		return "", err
	}
	if !finished {
		return outcomeImporting, r.save(ctx)
	}
	now := r.now()
	if st.ImportedAt == nil {
		st.ImportedAt = &now
	}
	st.LastFullAt = &now
	r.commitFeed(result, unresolved)
	return outcomeImportDone, nil
}

// headCheck reads the newest part of the change feed and applies the
// advisories that changed.
func (r *run) headCheck(ctx context.Context) (string, error) {
	st := &r.st
	if st.Layout == layoutArchiveOnly {
		return r.archiveCheck(ctx)
	}
	r.progress.set(phaseFeed, 0, 0)
	result, err := r.readFeed(ctx, feedHead)
	var layout *layoutError
	if errors.As(err, &layout) {
		return r.feedMissing(ctx, err)
	}
	if err != nil {
		return "", err
	}
	now := r.now()
	if result.notModified {
		st.CheckedAt = &now
		return outcomeNotModified, nil
	}
	r.noteFeedVersion(result)
	if result.switchToArchive {
		// Fetching the changed records would cost more than the block:
		// stream it again, applying only newer versions.
		r.restartImport(false)
		return r.importStep(ctx)
	}
	unresolved, _, err := r.applyPending(ctx, result.pending, time.Time{})
	if err != nil {
		return "", err
	}
	st.FeedReadBytes = result.readBytes
	st.CheckedAt = &now
	r.commitFeed(result, unresolved)
	if r.applied > 0 {
		return outcomeUpdated, nil
	}
	return outcomeNotModified, nil
}

// feedMissing handles a change feed that answered 404. Until the source has
// shown that it publishes no feed, the 404 fails the check, which the
// failure backoff retries while the ecosystem keeps its data and its layout;
// then the ecosystem is checked through its archive.
func (r *run) feedMissing(ctx context.Context, err error) (string, error) {
	st := &r.st
	now := r.now()
	if r.feedRead || !feedGone(*st, now) {
		return "", err
	}
	st.Layout = layoutArchiveOnly
	st.FeedETag, st.FeedLastModified = "", nil
	if r.archiveValidator != "" {
		// The archive this run just imported is current.
		st.FeedETag, st.CheckedAt = r.archiveValidator, &now
		return outcomeNotModified, nil
	}
	return r.archiveCheck(ctx)
}

// feedGone reports whether a source whose change feed just answered 404
// publishes none: the previous check met a missing file too, at least
// feedMissingChecks checks in a row failed, and no check read the feed for
// feedMissingFor. The failure fields still hold the previous run's outcome.
func feedGone(st db.BlocklistFeed, now time.Time) bool {
	read := st.CheckedAt
	if read == nil {
		read = st.ImportedAt
	}
	return st.ErrorKind == kindMissingLayout && st.Failures+1 >= feedMissingChecks &&
		read != nil && !now.Before(read.Add(feedMissingFor))
}

// noteFeedVersion remembers the newest feed version seen from the source.
func (r *run) noteFeedVersion(result feedResult) {
	st := &r.st
	if !result.stale && !result.lastModified.IsZero() && (st.FeedNewestSeen == nil || result.lastModified.After(*st.FeedNewestSeen)) {
		newest := result.lastModified
		st.FeedNewestSeen = &newest
	}
}

// applyPending fetches the pending records in batches and applies each
// batch. A zero deadline never ends the work early. It returns the IDs that
// stayed unresolved and whether every batch was done.
func (r *run) applyPending(ctx context.Context, pending map[string]time.Time, deadline time.Time) (map[string]time.Time, bool, error) {
	ids := make([]string, 0, len(pending))
	for id := range pending {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	unresolved := make(map[string]time.Time)
	var failure error
	fetched := 0
	for start := 0; start < len(ids); start += ledgerBatch {
		if !deadline.IsZero() && !r.now().Before(deadline) {
			return unresolved, false, nil
		}
		batch := make(map[string]time.Time, ledgerBatch)
		for _, id := range ids[start:min(start+ledgerBatch, len(ids))] {
			batch[id] = pending[id]
		}
		r.progress.set(phaseRecords, int64(start), int64(len(ids)))
		fetch := r.fetchRecords(ctx, batch)
		if err := ctx.Err(); err != nil {
			return nil, false, err
		}
		if _, err := r.apply(ctx, fetch.accepted, false); err != nil {
			return nil, false, err
		}
		for id, at := range fetch.unresolved {
			unresolved[id] = at
		}
		fetched += len(fetch.accepted)
		if fetch.failure != nil && failure == nil {
			failure = fetch.failure
		}
	}
	r.progress.set(phaseRecords, int64(len(ids)), int64(len(ids)))
	if failure != nil && fetched == 0 {
		// Nothing arrived: report the transport failure, keeping the
		// cursor where it was.
		return nil, false, failure
	}
	return unresolved, true, nil
}

// commitFeed moves the cursor and the validators after a read whose pending
// records were fetched. Unresolved records hold the cursor just before the
// oldest of them and clear the validators, so the next read sees them again,
// until one stays unresolved for unresolvedRuns runs; the next full check
// retries it, because the ledger never records it.
func (r *run) commitFeed(result feedResult, unresolved map[string]time.Time) {
	st := &r.st
	var oldest time.Time
	for id, at := range unresolved {
		r.unresolved[id]++
		if r.unresolved[id] >= unresolvedRuns {
			continue
		}
		if oldest.IsZero() || at.Before(oldest) {
			oldest = at
		}
	}
	for id := range r.unresolved {
		if _, still := unresolved[id]; !still {
			delete(r.unresolved, id)
		}
	}
	if oldest.IsZero() {
		if !result.newestLine.IsZero() && (st.DataAsOf == nil || result.newestLine.After(*st.DataAsOf)) {
			newest := result.newestLine
			st.DataAsOf = &newest
		}
		if !result.stale && result.etag != "" && (st.FeedNewestSeen == nil || !result.lastModified.Before(*st.FeedNewestSeen)) {
			st.FeedETag = result.etag
			st.FeedLastModified = nil
			if !result.lastModified.IsZero() {
				modified := result.lastModified
				st.FeedLastModified = &modified
			}
		}
		return
	}
	hold := oldest.Add(-time.Nanosecond)
	if st.DataAsOf == nil || hold.After(*st.DataAsOf) {
		st.DataAsOf = &hold
	}
	st.FeedETag, st.FeedLastModified = "", nil
}

// archiveCheck checks a source without a change feed: a conditional request
// for the archive, at most daily, and a new stream of its block when it
// changed. Nothing is deleted without a feed.
func (r *run) archiveCheck(ctx context.Context) (string, error) {
	st := &r.st
	now := r.now()
	header := http.Header{}
	if st.FeedETag != "" {
		header.Set("If-None-Match", st.FeedETag)
	}
	response, err := r.t.send(ctx, http.MethodHead, r.archivePath(), header)
	if err != nil {
		return "", err
	}
	response.Body.Close()
	switch response.StatusCode {
	case http.StatusNotModified:
		st.CheckedAt = &now
		return outcomeNotModified, nil
	case http.StatusOK:
		if etag := response.Header.Get("ETag"); etag != "" && etag == st.FeedETag {
			st.CheckedAt = &now
			return outcomeNotModified, nil
		}
	case http.StatusNotFound:
		return "", &layoutError{path: r.archivePath()}
	default:
		return "", &statusError{path: r.archivePath(), status: response.StatusCode}
	}
	r.restartImport(false)
	return r.importStep(ctx)
}

// archiveOnlyCheck checks an ecosystem whose source answered 404 for its
// change feed. It reads the feed first, which costs one ranged request while
// the feed stays missing. Once a current copy lists the ecosystem's
// advisories, the ecosystem returns to the feed with a full check, which also
// applies the deletions the archive could not show. Otherwise the archive is
// checked, and a full check is recorded when that succeeds.
func (r *run) archiveOnlyCheck(ctx context.Context, full bool) (string, error) {
	st := &r.st
	r.progress.set(phaseFeed, 0, 0)
	result, err := r.readFeed(ctx, feedFull)
	var layout *layoutError
	switch {
	case ctx.Err() != nil:
		return "", ctx.Err()
	case err == nil && !result.stale:
		ledgerIDs, err := r.ledgerIDs(ctx)
		if err != nil {
			return "", err
		}
		if len(result.malIDs) > 0 || len(ledgerIDs) == 0 {
			st.Layout = layoutFull
			st.FeedETag, st.FeedLastModified = "", nil
			return r.reconcile(ctx, result, ledgerIDs)
		}
	case err != nil && !errors.As(err, &layout):
		zap.L().Debug("blocklist: the change feed of an archive-only source failed; its archive is checked",
			zap.String("ecosystem", r.eco), zap.Error(err))
	}
	now := r.now()
	outcome, err := r.archiveCheck(ctx)
	if err == nil && full {
		st.LastFullAt = &now
	}
	return outcome, err
}

// fullCheck reads the whole change feed and reconciles the ledger with it. A
// stale copy changes nothing.
func (r *run) fullCheck(ctx context.Context) (string, error) {
	r.progress.set(phaseFeed, 0, 0)
	result, err := r.readFeed(ctx, feedFull)
	var layout *layoutError
	if errors.As(err, &layout) {
		return r.feedMissing(ctx, err)
	}
	if err != nil {
		return "", err
	}
	if result.stale {
		return outcomeStale, nil
	}
	ledgerIDs, err := r.ledgerIDs(ctx)
	if err != nil {
		return "", err
	}
	if len(result.malIDs) == 0 && len(ledgerIDs) > 0 {
		return "", invalidData("%s lists no MAL advisory while %d are recorded", r.feedPath(), len(ledgerIDs))
	}
	return r.reconcile(ctx, result, ledgerIDs)
}

// reconcile applies a complete, current read of the change feed: every
// advisory newer than the ledger, and the deletion of advisories the feed no
// longer lists once their record answers 404, at most max(deletionCapMin,
// deletionCapFraction of the advisories with rows) per run unless an
// operator asked for the check.
func (r *run) reconcile(ctx context.Context, result feedResult, ledgerIDs map[string]int) (string, error) {
	st := &r.st
	now := r.now()
	r.noteFeedVersion(result)
	if !r.restreamed && st.Layout != layoutRecordsOnly && st.BlockBytes > 0 &&
		float64(int64(len(result.pending))*max(st.RecordBytes, defaultRecordBytes)) > archiveCostFactor*float64(st.BlockBytes+64<<10) {
		// Streaming the block costs less than the records. Deletions are
		// reconciled once it is complete; until then the full check stays
		// due.
		r.restartImport(false)
		r.restreamed = true
		done, err := r.importBlock(ctx, r.now().Add(r.cfg.importSlice))
		if err != nil || !done {
			return outcomeImporting, err
		}
		if ledgerIDs, err = r.ledgerIDs(ctx); err != nil {
			return "", err
		}
		if err := r.reconcileDeletions(ctx, result.malIDs, ledgerIDs); err != nil {
			return "", err
		}
		st.LastFullAt = &now
		if _, err := r.headCheck(ctx); err != nil {
			return "", err
		}
		return outcomeUpdated, nil
	}
	unresolved, _, err := r.applyPending(ctx, result.pending, time.Time{})
	if err != nil {
		return "", err
	}
	if err := r.reconcileDeletions(ctx, result.malIDs, ledgerIDs); err != nil {
		return "", err
	}
	st.LastFullAt, st.CheckedAt = &now, &now
	r.commitFeed(result, unresolved)
	if r.applied > 0 || r.deleted > 0 {
		return outcomeUpdated, nil
	}
	return outcomeNotModified, nil
}

// ledgerIDs reads every advisory the ledger holds, with its row count.
func (r *run) ledgerIDs(ctx context.Context) (map[string]int, error) {
	ids := make(map[string]int)
	if err := r.store.LedgerIDs(ctx, r.eco, func(id string, rows int) error {
		ids[id] = rows
		return nil
	}); err != nil {
		return nil, &storeError{err: err}
	}
	return ids, nil
}

// reconcileDeletions deletes the recorded advisories the full feed no longer
// lists: one without rows at once, one with rows only after its record
// answers 404, within the cap.
func (r *run) reconcileDeletions(ctx context.Context, listed map[string]struct{}, ledger map[string]int) error {
	st := &r.st
	var withoutRows, withRows []string
	active := 0
	for id, rows := range ledger {
		if rows > 0 {
			active++
		}
		if _, ok := listed[id]; ok {
			continue
		}
		if rows == 0 {
			withoutRows = append(withoutRows, id)
		} else {
			withRows = append(withRows, id)
		}
	}
	sort.Strings(withRows)
	limit := len(withRows)
	if !r.forceFull {
		limit = min(limit, max(deletionCapMin, int(float64(active)*deletionCapFraction)))
	}
	gone := withoutRows
	for _, id := range withRows[:limit] {
		missing, err := r.recordGone(ctx, id)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			// Without a 404 the advisory stays; the next full check asks
			// again.
			continue
		}
		if missing {
			gone = append(gone, id)
		}
	}
	st.HeldDeletions = int64(len(withRows) - limit)
	if len(gone) == 0 {
		return nil
	}
	if err := r.store.DeleteAdvisories(ctx, r.eco, gone); err != nil {
		return &storeError{err: err}
	}
	r.deleted += len(gone)
	return nil
}

// failureMessage is the stored text of a failure: bounded, without the
// source URL.
func failureMessage(err error) string {
	message := err.Error()
	if len(message) > 500 {
		message = message[:500]
	}
	return message
}

// backoff is the wait after the given number of consecutive failures.
func backoff(failures int, interval time.Duration) time.Duration {
	switch failures {
	case 1:
		return time.Minute
	case 2:
		return 5 * time.Minute
	case 3:
		return 15 * time.Minute
	}
	return interval
}

// finish records the run's outcome in the state.
func (r *run) finish(err error) {
	st := &r.st
	now := r.now()
	st.LastAttemptAt = &now
	if err == nil {
		st.Failures, st.LastError, st.ErrorKind, st.HTTPStatus = 0, "", "", 0
		next := now.Add(r.interval)
		switch {
		case needsImport(*st) && r.progressed:
			next = now
		case needsImport(*st):
			// An import that moved nothing forward, such as one that read an
			// older copy of the feed than one already seen, waits before it
			// reads again.
			next = now.Add(importRetry)
		case st.Layout == layoutArchiveOnly:
			next = now.Add(max(r.interval, archiveOnlyCheckEvery))
		}
		st.NextCheckAt = &next
		return
	}
	if r.progressed {
		st.Failures = 1
	} else {
		st.Failures++
	}
	st.LastError = failureMessage(err)
	next := now.Add(backoff(st.Failures, r.interval))
	st.NextCheckAt = &next
	// An archive that keeps failing its format checks at the same place
	// is imported from the records instead.
	var data *dataError
	if errors.As(err, &data) && st.Failures >= 3 && st.BulkState != "" && st.ImportedAt == nil {
		st.Layout = layoutRecordsOnly
		r.clearImport()
	}
}

// describe returns the run's outcome for the log.
func (r *run) describe(outcome string) string {
	switch {
	case r.applied > 0 && r.deleted > 0:
		return fmt.Sprintf("%s (%d applied, %d deleted)", outcome, r.applied, r.deleted)
	case r.applied > 0:
		return fmt.Sprintf("%s (%d applied)", outcome, r.applied)
	case r.deleted > 0:
		return fmt.Sprintf("%s (%d deleted)", outcome, r.deleted)
	}
	return outcome
}
