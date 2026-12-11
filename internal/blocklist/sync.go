package blocklist

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"go.uber.org/zap"

	"depsilo/internal/db"
	"depsilo/internal/egress"
)

var (
	// ErrSyncUnavailable reports a sync that has shut down.
	ErrSyncUnavailable = errors.New("blocklist sync is unavailable")
	// ErrUnknownEcosystem names an ecosystem without a dataset.
	ErrUnknownEcosystem = errors.New("the known-malicious dataset does not cover this ecosystem")
	// ErrNotServed names a dataset ecosystem this instance does not serve.
	ErrNotServed = errors.New("this instance does not serve the ecosystem")
)

// Options configure a Syncer.
type Options struct {
	// Source is the dataset base URL; DefaultMirrorURL when empty.
	Source string
	// Client carries every request; the composition root builds it with the
	// Upstream transport and the proxy precedence.
	Client *http.Client
	// ProxySource and ProxyOrigin describe the client's proxy for the
	// status.
	ProxySource egress.ProxySource
	ProxyOrigin string
	// Interval is how often an activated ecosystem checks its change feed;
	// DefaultSyncInterval when zero.
	Interval time.Duration
	// Served lists the dataset ecosystems this instance serves.
	Served []string
	// Classify maps a transport failure to its code
	// (upstream.ClassifyFailure); it may be nil.
	Classify func(error) string
	// Now is the clock; time.Now in UTC when nil.
	Now func() time.Time
}

// syncRequest is an operator's request for an ecosystem: check it now, and
// with full also read the whole feed without the deletion cap.
type syncRequest struct {
	check bool
	full  bool
}

// warning remembers the last failure logged at WARN for an ecosystem.
type warning struct {
	kind string
	at   time.Time
}

// hold keeps an ecosystem whose state could not be read or written from
// running again before until. Its stored next check is stale then, and would
// be due at once.
type hold struct {
	until time.Time
	// failures counts the runs in a row whose state could not be read or
	// written.
	failures int
	warnedAt time.Time
}

// Syncer keeps each served ecosystem's known-malicious data current. An
// ecosystem is activated by its first package request (NoteUse) or an
// operator (Trigger); its first import streams the archive's MAL- members,
// and then it checks its change feed every interval with conditional range
// requests and fetches only the records that changed, with a weekly full
// read that reconciles deletions. One background loop does all of this, one
// ecosystem at a time; no request ever waits for it.
type Syncer struct {
	store       *Store
	client      *http.Client
	base        string
	source      string
	sourceKey   string
	proxySource egress.ProxySource
	proxyOrigin string
	interval    time.Duration
	served      []string
	index       map[string]int
	activated   []atomic.Bool
	wake        chan struct{}
	classify    func(error) string
	now         func() time.Time
	cfg         tuning

	running atomic.Bool
	stopped atomic.Bool

	mu         sync.Mutex
	requests   map[string]syncRequest
	progress   map[string]*progress
	unresolved map[string]map[string]int
	warned     map[string]warning
	holds      map[string]hold
}

// NewSyncer builds a Syncer; Start runs it.
func NewSyncer(store *Store, opts Options) (*Syncer, error) {
	source := strings.TrimRight(strings.TrimSpace(opts.Source), "/")
	if source == "" {
		source = DefaultMirrorURL
	}
	interval := opts.Interval
	if interval == 0 {
		interval = DefaultSyncInterval
	}
	if interval < MinSyncInterval {
		return nil, fmt.Errorf("blocklist: sync_interval %s is below the %s minimum", interval, MinSyncInterval)
	}
	if opts.Client == nil {
		return nil, errors.New("blocklist: no HTTP client")
	}
	now := opts.Now
	if now == nil {
		now = func() time.Time { return time.Now().UTC() }
	}
	s := &Syncer{
		store: store, client: opts.Client, base: source, source: sanitizeURL(source),
		sourceKey:   sourceKey(source),
		proxySource: opts.ProxySource, proxyOrigin: opts.ProxyOrigin,
		interval: interval, index: make(map[string]int),
		wake: make(chan struct{}, 1), classify: opts.Classify, now: now, cfg: defaultTuning(),
		requests: make(map[string]syncRequest), progress: make(map[string]*progress),
		unresolved: make(map[string]map[string]int), warned: make(map[string]warning),
		holds: make(map[string]hold),
	}
	for _, ecosystem := range opts.Served {
		ecosystem = CanonicalEcosystem(ecosystem)
		if !IsSyncedEcosystem(ecosystem) {
			return nil, fmt.Errorf("blocklist: %s has no known-malicious dataset", ecosystem)
		}
		if _, dup := s.index[ecosystem]; dup {
			continue
		}
		s.index[ecosystem] = len(s.served)
		s.served = append(s.served, ecosystem)
	}
	s.activated = make([]atomic.Bool, len(s.served))
	return s, nil
}

// sourceKey identifies a source without storing its URL, which may carry
// credentials.
func sourceKey(source string) string {
	sum := sha256.Sum256([]byte(strings.TrimRight(source, "/")))
	return hex.EncodeToString(sum[:])
}

// NoteUse activates an ecosystem on its first package request. It is called
// on every checked artifact, so it costs one atomic load once the ecosystem
// is active and never blocks.
func (s *Syncer) NoteUse(ecosystem string) {
	index, ok := s.index[ecosystem]
	if !ok || s.activated[index].Load() {
		return
	}
	if s.activated[index].CompareAndSwap(false, true) {
		s.signal()
	}
}

// Trigger activates ecosystem, or every served one when it is empty, and
// asks for a check now; full also reads the whole change feed and lifts the
// deletion cap. Repeated requests coalesce.
func (s *Syncer) Trigger(ecosystem string, full bool) error {
	if s.stopped.Load() {
		return ErrSyncUnavailable
	}
	targets := s.served
	if ecosystem = strings.ToLower(strings.TrimSpace(ecosystem)); ecosystem != "" {
		if !IsSyncedEcosystem(ecosystem) || CanonicalEcosystem(ecosystem) != ecosystem {
			return ErrUnknownEcosystem
		}
		if _, ok := s.index[ecosystem]; !ok {
			return ErrNotServed
		}
		targets = []string{ecosystem}
	}
	s.mu.Lock()
	for _, target := range targets {
		request := s.requests[target]
		request.check = true
		request.full = request.full || full
		s.requests[target] = request
		s.activated[s.index[target]].Store(true)
	}
	s.mu.Unlock()
	s.signal()
	return nil
}

func (s *Syncer) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// Running reports whether the loop is working on an ecosystem.
func (s *Syncer) Running() bool { return s.running.Load() }

// Interval is how often an activated ecosystem checks its change feed.
func (s *Syncer) Interval() time.Duration { return s.interval }

// Served lists the dataset ecosystems the Syncer serves.
func (s *Syncer) Served() []string { return append([]string(nil), s.served...) }

// Start runs the loop until ctx ends. It first resumes interrupted imports
// and sends a conditional head check for every activated ecosystem, then
// sleeps until the earliest due check, a first use or an operator request.
func (s *Syncer) Start(ctx context.Context) {
	defer s.stopped.Store(true)
	startup := true
	for ctx.Err() == nil {
		next := s.pass(ctx, startup)
		startup = false
		wait := next.Sub(s.now())
		if wait <= 0 {
			continue
		}
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-s.wake:
			timer.Stop()
		case <-timer.C:
		}
	}
}

// pass does the due work once: every due check first, then one import slice,
// and returns when the next work is due.
func (s *Syncer) pass(ctx context.Context, startup bool) time.Time {
	now := s.now()
	retry := now.Add(time.Minute)
	states, err := s.store.FeedStates(ctx)
	if err != nil {
		zap.L().Warn("blocklist: read the sync state", zap.Error(err))
		return retry
	}
	requests := s.takeRequests()
	if startup {
		for _, ecosystem := range s.served {
			if states[ecosystem].ActivatedAt == nil {
				continue
			}
			s.activated[s.index[ecosystem]].Store(true)
			request := requests[ecosystem]
			request.check = true
			requests[ecosystem] = request
		}
	}
	for _, ecosystem := range s.served {
		st, known := states[ecosystem]
		if !s.activated[s.index[ecosystem]].Load() || known && st.ActivatedAt != nil {
			continue
		}
		st.Ecosystem, st.ActivatedAt, st.NextCheckAt = ecosystem, &now, &now
		if err := s.store.SaveFeedState(ctx, st); err != nil {
			zap.L().Warn("blocklist: record an activation", zap.String("ecosystem", ecosystem), zap.Error(err))
			return retry
		}
		states[ecosystem] = st
		zap.L().Info("blocklist: dataset activated; it downloads in the background while packages are served",
			zap.String("ecosystem", ecosystem))
	}
	due := func(ecosystem string) bool {
		st := states[ecosystem]
		switch {
		case st.ActivatedAt == nil:
			return false
		case requests[ecosystem].check:
			return true
		}
		return !now.Before(s.dueAt(ecosystem, st, now))
	}
	var results []string
	worked := make(map[string]bool)
	for _, ecosystem := range s.byCost() {
		if ctx.Err() != nil {
			break
		}
		if !due(ecosystem) || needsImport(states[ecosystem]) {
			continue
		}
		results = append(results, s.runEcosystem(ctx, ecosystem, requests[ecosystem]))
		worked[ecosystem] = true
	}
	for _, ecosystem := range s.byCost() {
		if ctx.Err() != nil {
			break
		}
		if !due(ecosystem) || !needsImport(states[ecosystem]) {
			continue
		}
		results = append(results, s.runEcosystem(ctx, ecosystem, requests[ecosystem]))
		worked[ecosystem] = true
		break
	}
	s.restoreRequests(requests, worked)
	if len(results) > 0 {
		zap.L().Debug("blocklist: sync pass", zap.Strings("ecosystems", results))
	}
	return s.nextDue(ctx)
}

// byCost orders the served ecosystems by their expected import cost, so the
// small datasets complete first.
func (s *Syncer) byCost() []string {
	order := []string{"maven", "composer", "go", "cargo", "nuget", "rubygems", "pypi", "npm"}
	rank := make(map[string]int, len(order))
	for index, ecosystem := range order {
		rank[ecosystem] = index
	}
	served := append([]string(nil), s.served...)
	sort.SliceStable(served, func(i, j int) bool { return rank[served[i]] < rank[served[j]] })
	return served
}

func (s *Syncer) takeRequests() map[string]syncRequest {
	s.mu.Lock()
	defer s.mu.Unlock()
	requests := s.requests
	s.requests = make(map[string]syncRequest)
	return requests
}

// restoreRequests keeps the requests of ecosystems a pass did not reach.
func (s *Syncer) restoreRequests(requests map[string]syncRequest, worked map[string]bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for ecosystem, request := range requests {
		if worked[ecosystem] || !request.check {
			continue
		}
		pending := s.requests[ecosystem]
		pending.check = true
		pending.full = pending.full || request.full
		s.requests[ecosystem] = pending
	}
}

// nextDue returns when the next work is due.
func (s *Syncer) nextDue(ctx context.Context) time.Time {
	now := s.now()
	next := now.Add(s.interval)
	s.mu.Lock()
	pending := len(s.requests) > 0
	s.mu.Unlock()
	if pending {
		return now
	}
	states, err := s.store.FeedStates(ctx)
	if err != nil {
		return now.Add(time.Minute)
	}
	for _, ecosystem := range s.served {
		st := states[ecosystem]
		if st.ActivatedAt == nil {
			if s.activated[s.index[ecosystem]].Load() {
				return now
			}
			continue
		}
		if at := s.dueAt(ecosystem, st, now); at.Before(next) {
			next = at
		}
	}
	return next
}

// dueAt returns when an activated ecosystem's next run is due: its stored
// next check, or later while it is held.
func (s *Syncer) dueAt(ecosystem string, st db.BlocklistFeed, now time.Time) time.Time {
	at := now
	if st.NextCheckAt != nil {
		at = *st.NextCheckAt
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if held, ok := s.holds[ecosystem]; ok && held.until.After(at) {
		at = held.until
	}
	return at
}

// holdAfter holds ecosystem after its state could not be read or written.
// The hold lasts until next, the run's own next attempt, and at least the
// failure backoff, which grows with each such run in a row. The first
// failure, and one a day after it, is logged at WARN.
func (s *Syncer) holdAfter(ecosystem, action string, err error, next time.Time) {
	now := s.now()
	s.mu.Lock()
	held := s.holds[ecosystem]
	held.failures++
	held.until = now.Add(backoff(held.failures, s.interval))
	if next.After(held.until) {
		held.until = next
	}
	loud := held.failures == 1 || now.Sub(held.warnedAt) >= 24*time.Hour
	if loud {
		held.warnedAt = now
	}
	s.holds[ecosystem] = held
	s.mu.Unlock()
	fields := []zap.Field{zap.String("ecosystem", ecosystem), zap.Error(err), zap.Time("next_attempt", held.until)}
	if loud {
		zap.L().Warn("blocklist: could not "+action+"; the ecosystem waits before it runs again", fields...)
		return
	}
	zap.L().Debug("blocklist: could not "+action+" again", fields...)
}

// release ends an ecosystem's hold once its state is written.
func (s *Syncer) release(ecosystem string) {
	s.mu.Lock()
	delete(s.holds, ecosystem)
	s.mu.Unlock()
}

// runEcosystem does one ecosystem's due work and records its outcome.
func (s *Syncer) runEcosystem(ctx context.Context, ecosystem string, request syncRequest) string {
	s.running.Store(true)
	defer s.running.Store(false)
	states, err := s.store.FeedStates(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return ecosystem + "=interrupted"
		}
		s.holdAfter(ecosystem, "read the sync state", err, s.now())
		return ecosystem + "=store_error"
	}
	r := s.newRun(ecosystem, states[ecosystem])
	r.forceFull = request.full
	r.prepare(s.sourceKey)
	outcome, err := r.work(ctx)
	if ctx.Err() != nil {
		// Shutdown: what was applied is committed with its resume point.
		s.clearProgress(ecosystem)
		saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		r.meter()
		_ = s.store.SaveFeedState(saveCtx, r.st)
		cancel()
		return ecosystem + "=interrupted"
	}
	r.finish(err)
	kind, status := errorKind(err, s.classify)
	r.st.ErrorKind, r.st.HTTPStatus = kind, status
	r.meter()
	saveErr := s.store.SaveFeedState(ctx, r.st)
	s.clearProgress(ecosystem)
	if malformed := r.malformed.Load(); malformed > 0 {
		zap.L().Warn("blocklist: skipped malformed advisories; set server.log_level to debug to list them",
			zap.String("ecosystem", ecosystem), zap.Int64("count", malformed))
	}
	if saveErr != nil {
		// The stored next check is stale: hold the ecosystem until this
		// run's next check, in memory.
		s.holdAfter(ecosystem, "record the sync state", saveErr, *r.st.NextCheckAt)
	} else {
		s.release(ecosystem)
	}
	if err != nil {
		s.logFailure(ecosystem, kind, err, r.st.NextCheckAt)
		return ecosystem + "=failed"
	}
	s.mu.Lock()
	delete(s.warned, ecosystem)
	s.mu.Unlock()
	described := r.describe(outcome)
	if outcome != outcomeNotModified || r.applied > 0 || r.deleted > 0 {
		zap.L().Info("blocklist: "+ecosystem+" "+described,
			zap.Int64("bytes", r.st.BytesLastRun), zap.Int64("bytes_total", r.st.BytesTotal),
			zap.Int64("held_deletions", r.st.HeldDeletions))
	}
	return ecosystem + "=" + outcome
}

// newRun prepares one run of ecosystem from its stored state.
func (s *Syncer) newRun(ecosystem string, st db.BlocklistFeed) *run {
	st.Ecosystem = ecosystem
	s.mu.Lock()
	tracker := s.progress[ecosystem]
	if tracker == nil {
		tracker = &progress{}
		s.progress[ecosystem] = tracker
	}
	unresolved := s.unresolved[ecosystem]
	if unresolved == nil {
		unresolved = make(map[string]int)
		s.unresolved[ecosystem] = unresolved
	}
	s.mu.Unlock()
	return &run{
		store: s.store, cfg: s.cfg, eco: ecosystem, osv: osvName(ecosystem), st: st,
		t:        &transfer{client: s.client, base: s.base, idle: s.cfg.idleTimeout},
		now:      s.now,
		progress: tracker, unresolved: unresolved, interval: s.interval, startBytes: st.BytesTotal,
	}
}

func (s *Syncer) clearProgress(ecosystem string) {
	s.mu.Lock()
	delete(s.progress, ecosystem)
	s.mu.Unlock()
}

// logFailure logs a failure at WARN when its kind changed or once a day, and
// at DEBUG otherwise.
func (s *Syncer) logFailure(ecosystem, kind string, err error, next *time.Time) {
	now := s.now()
	s.mu.Lock()
	last := s.warned[ecosystem]
	loud := last.kind != kind || now.Sub(last.at) >= 24*time.Hour
	if loud {
		s.warned[ecosystem] = warning{kind: kind, at: now}
	}
	s.mu.Unlock()
	fields := []zap.Field{zap.String("ecosystem", ecosystem), zap.String("kind", kind), zap.Error(err)}
	if next != nil {
		fields = append(fields, zap.Time("next_attempt", *next))
	}
	if loud {
		zap.L().Warn("blocklist: sync failed; the ecosystem keeps its last data and packages are served", fields...)
		return
	}
	zap.L().Debug("blocklist: sync failed again", fields...)
}

// Status is the sync's state for the Admin status.
type Status struct {
	Source      string
	ProxySource egress.ProxySource
	ProxyOrigin string
	Running     bool
	Interval    time.Duration
	Ecosystems  []EcosystemStatus
}

// Status reports every dataset ecosystem's persisted state and any work in
// flight.
func (s *Syncer) Status(ctx context.Context) (Status, error) {
	ecosystems, err := s.store.EcosystemStatuses(ctx, s.served, false)
	if err != nil {
		return Status{}, err
	}
	s.mu.Lock()
	for index := range ecosystems {
		tracker := s.progress[ecosystems[index].Ecosystem]
		if tracker == nil {
			continue
		}
		phase, done, total := tracker.snapshot()
		if phase == "" {
			continue
		}
		ecosystems[index].Progress = &Progress{Phase: phase, Done: done, Total: total}
		if ecosystems[index].State == StateWaiting {
			ecosystems[index].State = StateImporting
		}
	}
	s.mu.Unlock()
	return Status{
		Source: s.source, ProxySource: s.proxySource, ProxyOrigin: s.proxyOrigin,
		Running: s.Running(), Interval: s.interval, Ecosystems: ecosystems,
	}, nil
}
