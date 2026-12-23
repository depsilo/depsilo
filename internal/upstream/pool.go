// Package upstream owns the live Upstreams: Registry publishes changes from
// the database, Pool ranks and selects a member for a request, the probes
// measure health, and the request code fetches through the egress checks and
// reports a typed Failure. Adapters ask for a member and must not keep their
// own selection.
package upstream

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"go.uber.org/zap"

	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/egress"
)

// DefaultProbeInterval is the fallback periodic health-check interval used when
// an upstream does not specify its own probe_interval. Kept intentionally long
// so the proxy does not hammer mirrors with frequent probes: a worker takes
// warm-up samples when it starts, traffic fails over on health at once, and a
// run of slow successes asks for an extra probe. Change this single constant
// to adjust the global default frequency.
const DefaultProbeInterval = 30 * time.Minute

var errCriticalFailureLatched = errors.New("upstream disabled after critical protocol failure")

// Upstream represents a single upstream source with its HTTP client.
type Upstream struct {
	ID            uint
	AdapterType   string
	Name          string
	URL           string
	Proxy         string
	Priority      int
	ProbeMode     string        // "active" or "passive"
	ProbeInterval time.Duration // parsed from config string
	// Via is the configured cascade peer this upstream egresses through, or
	// empty for direct egress. It is reported to Admin even when the peer is
	// no longer configured, so operators can see the dangling reference.
	Via string
	// Repos lists the repositories (first path segments) this Upstream
	// serves; empty serves every repository. Only APT uses it.
	Repos []string
	// ForwardCredentials trusts this Upstream with the credentials clients
	// send. Only Hugging Face uses it.
	ForwardCredentials bool
	// Builtin marks a row that follows the running release's built-in
	// Upstream until an operator changes where it points.
	Builtin   bool
	CreatedAt time.Time
	UpdatedAt time.Time
	client    *http.Client
	// probeClient sends health probes on a fresh connection each time, so
	// every latency sample includes the connection setup clients also pay
	// and samples of different members stay comparable.
	probeClient *http.Client
	// directNetworkGuard means hostname targets are resolved and authorized by
	// the guarded dialer before the exact resolved IP is used for the socket.
	// Configured HTTP proxies own their DNS and egress boundary instead.
	directNetworkGuard bool
	// egress carries the operator's declared private ranges into every target
	// check made for this upstream.
	egress egress.Policy
	// proxySource names where the effective proxy came from: ProxyFromUpstream,
	// ProxyFromDefault, or "" for direct egress.
	proxySource string

	mu       sync.RWMutex
	health   healthState
	recovery passiveRecoveryState
	// recheck asks this upstream's health worker to probe on a short backoff
	// after live traffic tripped its slow-failure breaker.
	recheck chan struct{}
	// probeNow asks the health worker for one out-of-band probe after a run
	// of slow successful exchanges, so selection compares fresh latencies.
	probeNow chan struct{}
}

const (
	// slowFailureLatency separates failures that held a request (dial and
	// response timeouts, a link that drops packets) from ones that return at
	// once, such as a refused connection, which stale caches already absorb.
	slowFailureLatency = 10 * time.Second
	// slowFailureLimit consecutive slow failures take an upstream out of
	// selection until a probe or a half-open request succeeds.
	slowFailureLimit = 2
)

type passiveRecoveryState struct {
	reserved    bool
	inFlight    bool
	nextAttempt time.Time
}

type healthState struct {
	healthy                bool
	criticalFailureLatched bool
	avgLatency             time.Duration
	successRate            float64
	totalReqs              int64
	successReqs            int64
	lastCheckedAt          time.Time
	// lastFailure explains the newest failed probe; a passing probe clears it.
	lastFailure *Failure
	// succeededSinceProbe records a successful exchange after the newest
	// probe: lastFailure then no longer explains why traffic fails now.
	succeededSinceProbe bool
	// slowFailures counts consecutive slow failed exchanges since the last
	// success or passing probe.
	slowFailures int
	// lastServedAt is when the newest successful origin exchange finished.
	lastServedAt time.Time
	// slowSuccesses counts consecutive successful exchanges whose time to
	// headers was far above the probe average (slowSuccessLatency).
	slowSuccesses int
}

const (
	// probeLatencyWeight is the share of a new healthy probe sample in the
	// probe average, in tenths.
	probeLatencyWeight = 3
	// slowSuccessFloor and slowSuccessFactor define a slow success: time to
	// headers of at least max(slowSuccessFloor, slowSuccessFactor x the
	// probe average).
	slowSuccessFloor  = 2 * time.Second
	slowSuccessFactor = 4
	// slowSuccessLimit consecutive slow successes ask for one out-of-band
	// probe of that member.
	slowSuccessLimit = 5
)

// observeProbeLatency folds one healthy probe sample into the probe average
// that selection compares, or replaces the average with it.
func (h *healthState) observeProbeLatency(sample time.Duration, replace bool) {
	if sample <= 0 {
		return
	}
	if replace || h.avgLatency == 0 {
		h.avgLatency = sample
		return
	}
	h.avgLatency = (h.avgLatency*(10-probeLatencyWeight) + sample*probeLatencyWeight) / 10
}

func slowSuccessLatency(average time.Duration) time.Duration {
	return max(slowSuccessFloor, slowSuccessFactor*average)
}

// Proxy sources reported for an upstream's effective proxy.
const (
	ProxyFromUpstream = "upstream"
	ProxyFromDefault  = "default"
)

// HealthSnapshot is one consistent sample of an upstream's mutable health.
type HealthSnapshot struct {
	Healthy       bool
	AvgLatency    time.Duration
	SuccessRate   float64
	LastCheckedAt time.Time
	// HasObservations distinguishes routing defaults from a health result. A
	// persisted probe timestamp remains evidence after runtime counters reset.
	HasObservations bool
	// RuntimeSampleCount counts request and probe outcomes for this runtime
	// object, not a time window or the lifetime of the persisted Upstream.
	RuntimeSampleCount int64
	// LastFailure explains the newest failed probe of this runtime object.
	LastFailure *Failure
	// Measured reports that a healthy probe has given AvgLatency, the probe
	// average that selection compares.
	Measured bool
	// LastServedAt is when the newest successful origin exchange finished.
	LastServedAt time.Time
}

// ProbeResult captures one active health-check outcome.
type ProbeResult struct {
	Healthy   bool
	Latency   time.Duration
	CheckedAt time.Time
	Err       error
	// warmupMedian, when set, replaces the probe average: it is the median of
	// the healthy samples a health worker takes when it starts.
	warmupMedian time.Duration
}

func (h *healthState) applyProbe(result ProbeResult) {
	// Probe work can complete out of order (for example an automatic probe can
	// overlap an operator-triggered check). Once a newer observation is visible,
	// an older result must not rewind runtime health or its rolling counters.
	if !result.CheckedAt.IsZero() && !h.lastCheckedAt.IsZero() && result.CheckedAt.Before(h.lastCheckedAt) {
		return
	}
	h.totalReqs++
	if result.Healthy {
		h.successReqs++
		h.slowFailures = 0
	}
	h.successRate = float64(h.successReqs) / float64(h.totalReqs)
	h.healthy = result.Healthy && !h.criticalFailureLatched
	h.lastCheckedAt = result.CheckedAt
	h.lastFailure = nil
	h.succeededSinceProbe = false
	if !result.Healthy {
		h.lastFailure = ClassifyFailure(result.Err)
		if h.lastFailure == nil {
			h.lastFailure = &Failure{Code: FailureNetwork}
		}
	}
	// Only a healthy probe measures latency: a failed one often ends at a
	// timeout and says nothing about how fast the member answers.
	switch {
	case result.warmupMedian > 0:
		h.observeProbeLatency(result.warmupMedian, true)
	case result.Healthy:
		h.observeProbeLatency(result.Latency, false)
	}
}

// FetchResult holds the response from an upstream fetch.
type FetchResult struct {
	// Body remains part of the exchange lifecycle: a complete EOF records a
	// successful origin response, while an early Close or read error records a
	// failure. Callers must always close it.
	Body            io.ReadCloser
	ContentType     string
	Size            int64
	StatusCode      int
	ETag            string
	LastModified    string
	ContentRange    string
	ContentEncoding string
	// URL is the final response URL after redirects, with credentials and the
	// fragment removed. It supports metadata link resolution and checks that
	// resumed artifact reads stay on the same final target.
	URL string
}

// Pool manages a set of upstreams for a given adapter type.
type poolSnapshot struct {
	upstreams []*Upstream
	byID      map[uint]*Upstream
}

type Pool struct {
	snapshot atomic.Pointer[poolSnapshot]
	// rank holds each group's incumbent. It outlives snapshot replacements,
	// so an Admin edit of one member does not reset every group.
	rank *rankState
}

// NewPool creates an upstream pool from config.
func NewPool(cfgs []config.UpstreamConfig) (*Pool, error) {
	return NewPoolWithOptions(cfgs, PoolOptions{})
}

// NewPoolWithOptions creates a config-owned pool, such as an extra index,
// with the instance's egress options.
func NewPoolWithOptions(cfgs []config.UpstreamConfig, options PoolOptions) (*Pool, error) {
	records := make([]db.UpstreamRecord, 0, len(cfgs))
	for _, cfg := range cfgs {
		records = append(records, db.UpstreamRecord{
			Name: cfg.Name, URL: cfg.URL, Proxy: cfg.Proxy, Priority: cfg.Priority,
			ProbeMode: cfg.ProbeMode, ProbeInterval: cfg.ProbeInterval,
			Repos: EncodeRepos(cfg.Repos), ForwardCredentials: cfg.ForwardCredentials != nil && *cfg.ForwardCredentials,
			Healthy: true, SuccessRate: 1,
		})
	}
	pool, err := NewPoolFromRecordsWithOptions(records, options)
	if err != nil {
		return nil, err
	}
	for _, u := range pool.Snapshot() {
		zap.L().Info("registered upstream",
			zap.String("name", u.Name),
			zap.String("url", safeURLOrigin(u.URL)),
			zap.Int("priority", u.Priority),
			zap.String("proxy", safeProxyOrigin(u.Proxy)),
			zap.String("probe_mode", u.ProbeMode),
			zap.Duration("probe_interval", u.ProbeInterval),
		)
	}
	return pool, nil
}

// NewPoolFromRecords creates a pool from persisted upstream records.
func NewPoolFromRecords(records []db.UpstreamRecord) (*Pool, error) {
	return NewPoolFromRecordsWithOptions(records, PoolOptions{})
}

// PoolOptions configures optional upstream egress behavior.
type PoolOptions struct {
	// Peers resolves a record's Via name to a parent cache node. Nil means no
	// cascade transport is available: Via values are reported but ignored, and
	// the upstream keeps direct egress.
	Peers *PeerSet
	// Egress supplies declared private ranges, the default upstream proxy and
	// [egress] allow_fake_ip. The zero value is the default configuration:
	// the built-in guard, direct egress, and allow_fake_ip on, so the guarded
	// dialer of a direct upstream dials fake-IP answers. Pass the configured
	// policy, or allow_fake_ip = false is ignored.
	Egress egress.Policy
	// network is what the guarded dialer of a direct upstream resolves and
	// dials through; the zero value is this machine's. Tests stand in for it.
	network directNetwork
}

// directNetwork is the network that the guarded dialer of a direct upstream,
// extra index or cascade parent resolves host names and dials through. A nil
// field means this machine's: the system resolver, a net.Dialer, and the
// addresses that net.InterfaceAddrs lists.
type directNetwork struct {
	resolver       ipResolver
	dialContext    func(context.Context, string, string) (net.Conn, error)
	interfaceAddrs func() ([]net.Addr, error)
}

// NewPoolFromRecordsWithOptions creates a pool that can egress selected
// upstreams through a configured cascade peer.
func NewPoolFromRecordsWithOptions(records []db.UpstreamRecord, options PoolOptions) (*Pool, error) {
	next, err := buildPoolSnapshotWithOptions(records, nil, options)
	if err != nil {
		return nil, err
	}
	pool := &Pool{rank: newRankState()}
	pool.Replace(next)
	return pool, nil
}

func (p *Pool) load() *poolSnapshot {
	return p.snapshot.Load()
}

// Snapshot returns a caller-owned copy of the current upstream list.
func (p *Pool) Snapshot() []*Upstream {
	current := p.load()
	if current == nil {
		return nil
	}
	return append([]*Upstream(nil), current.upstreams...)
}

// Replace atomically publishes an immutable pool snapshot.
func (p *Pool) Replace(next *poolSnapshot) {
	p.snapshot.Store(next)
}

// Find returns an upstream from the currently published snapshot.
func (p *Pool) Find(id uint) (*Upstream, bool) {
	current := p.load()
	if current == nil {
		return nil, false
	}
	u, ok := current.byID[id]
	return u, ok
}

func buildPoolSnapshotWithOptions(records []db.UpstreamRecord, previous *poolSnapshot, options PoolOptions) (*poolSnapshot, error) {
	next := &poolSnapshot{
		upstreams: make([]*Upstream, 0, len(records)),
		byID:      make(map[uint]*Upstream, len(records)),
	}
	for _, record := range records {
		if previous != nil {
			if existing := previous.byID[record.ID]; existing != nil && existing.sameConfig(record) {
				next.upstreams = append(next.upstreams, existing)
				next.byID[record.ID] = existing
				continue
			}
		}
		u, err := newUpstreamFromRecord(record, options)
		if err != nil {
			return nil, err
		}
		next.upstreams = append(next.upstreams, u)
		next.byID[u.ID] = u
	}
	return next, nil
}

func normalizeRecordProbe(record db.UpstreamRecord) (string, time.Duration, error) {
	mode := record.ProbeMode
	if mode == "" {
		mode = "active"
	}
	if mode != "active" && mode != "passive" {
		return "", 0, fmt.Errorf("invalid probe mode %q", mode)
	}
	intervalText := record.ProbeInterval
	if intervalText == "" {
		intervalText = DefaultProbeInterval.String()
	}
	interval, err := time.ParseDuration(intervalText)
	if err != nil || interval <= 0 {
		return "", 0, fmt.Errorf("invalid probe interval %q", intervalText)
	}
	return mode, interval, nil
}

func newUpstreamFromRecord(record db.UpstreamRecord, options PoolOptions) (*Upstream, error) {
	mode, interval, err := normalizeRecordProbe(record)
	if err != nil {
		return nil, err
	}
	var client *http.Client
	proxy, proxySource := record.Proxy, ""
	if proxy != "" {
		proxySource = ProxyFromUpstream
	}
	if record.Via != "" && options.Peers != nil {
		peer, ok := options.Peers.Resolve(record.Via)
		if ok {
			client, err = buildPeerClient(record, peer, options)
		} else {
			zap.L().Warn("cascade peer is not configured; upstream keeps direct egress",
				zap.String("upstream", record.Name),
				zap.String("via", record.Via),
			)
		}
	} else if record.Via != "" {
		zap.L().Warn("cascade is disabled; upstream keeps direct egress",
			zap.String("upstream", record.Name),
			zap.String("via", record.Via),
		)
	}
	if client == nil {
		// Direct egress uses the instance's default proxy unless the upstream
		// has its own. It is chosen once per upstream, exactly as if the
		// upstream had configured that proxy itself.
		if proxy == "" {
			if proxy = options.Egress.UpstreamProxyFor(record.URL); proxy != "" {
				proxySource = ProxyFromDefault
			}
		}
		client, err = buildClient(proxy, record.URL, options)
	}
	if err != nil {
		return nil, fmt.Errorf("build client for %s: %w", record.Name, err)
	}
	repos, err := DecodeRepos(record.Repos)
	if err != nil {
		return nil, fmt.Errorf("decode repos for %s: %w", record.Name, err)
	}
	return &Upstream{
		ID: record.ID, AdapterType: record.AdapterType, Name: record.Name, URL: record.URL,
		Proxy: record.Proxy, Priority: record.Priority, ProbeMode: mode, ProbeInterval: interval,
		Via: record.Via, Repos: repos, ForwardCredentials: record.ForwardCredentials, Builtin: record.Builtin,
		CreatedAt: record.CreatedAt, UpdatedAt: record.UpdatedAt, client: client,
		probeClient:        newProbeClient(client),
		directNetworkGuard: proxy == "",
		egress:             options.Egress,
		proxySource:        proxySource,
		health: healthState{
			healthy: record.Healthy, avgLatency: time.Duration(record.AvgLatencyMs) * time.Millisecond,
			successRate: record.SuccessRate, lastCheckedAt: record.LastCheckedAt,
		},
		recheck:  make(chan struct{}, 1),
		probeNow: make(chan struct{}, 1),
	}, nil
}

// newProbeClient returns a client that opens a fresh connection for every
// probe. A cascade parent's transport relays each exchange and keeps its own
// connections, so its client is used as it is.
func newProbeClient(client *http.Client) *http.Client {
	transport, ok := client.Transport.(*http.Transport)
	if !ok || transport == nil {
		return client
	}
	probeTransport := transport.Clone()
	probeTransport.DisableKeepAlives = true
	return &http.Client{Transport: probeTransport, CheckRedirect: client.CheckRedirect}
}

// DecodeRepos reads the JSON array persisted in upstream_records.repos; an
// empty value serves every repository.
func DecodeRepos(raw string) ([]string, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var repos []string
	if err := json.Unmarshal([]byte(raw), &repos); err != nil {
		return nil, err
	}
	if len(repos) == 0 {
		return nil, nil
	}
	return repos, nil
}

// EncodeRepos is the persisted form of repos: "" serves every repository.
func EncodeRepos(repos []string) string {
	if len(repos) == 0 {
		return ""
	}
	encoded, _ := json.Marshal(repos)
	return string(encoded)
}

func (u *Upstream) sameConfig(record db.UpstreamRecord) bool {
	mode, interval, err := normalizeRecordProbe(record)
	return err == nil && u.ID == record.ID && u.AdapterType == record.AdapterType &&
		u.Name == record.Name && u.URL == record.URL && u.Proxy == record.Proxy &&
		u.Priority == record.Priority && u.ProbeMode == mode && u.ProbeInterval == interval &&
		u.Via == record.Via && EncodeRepos(u.Repos) == normalizedReposColumn(record.Repos) &&
		u.ForwardCredentials == record.ForwardCredentials && u.Builtin == record.Builtin
}

// normalizedReposColumn compares a persisted repos value with EncodeRepos.
func normalizedReposColumn(raw string) string {
	repos, err := DecodeRepos(raw)
	if err != nil {
		return raw
	}
	return EncodeRepos(repos)
}

// ServesRepo reports whether this Upstream serves the repository named by the
// first path segment of /apt/<repo>/.
func (u *Upstream) ServesRepo(repo string) bool {
	return len(u.Repos) == 0 || slices.Contains(u.Repos, repo)
}

// ErrOutOfScope is returned, before any network exchange, for a path in a
// repository this Upstream does not serve. Pool walks treat it like a member
// that cannot provide the content.
var ErrOutOfScope = errors.New("upstream does not serve this repository")

func (u *Upstream) checkScope(path string) error {
	if len(u.Repos) == 0 {
		return nil
	}
	repo, _, _ := strings.Cut(strings.TrimPrefix(path, "/"), "/")
	if slices.Contains(u.Repos, repo) {
		return nil
	}
	return fmt.Errorf("fetch from %s: %w", u.Name, ErrOutOfScope)
}

// buildPeerClient reaches the peer through its own transport, then rewrites
// every outbound exchange into an authenticated relay call. The guarded dialer
// pins the peer origin, so private LAN peers work while relayed target URLs
// never become direct dial targets on this hop.
//
// With DirectFallback, the client also holds the direct client this upstream
// would use without the peer, and falls back to it when the peer fails.
func buildPeerClient(record db.UpstreamRecord, peer PeerEgress, options PoolOptions) (*http.Client, error) {
	client, err := buildClient(record.Proxy, peer.URL.String(), options)
	if err != nil {
		return nil, err
	}
	base, ok := client.Transport.(*http.Transport)
	if !ok || base == nil {
		return nil, fmt.Errorf("build cascade client for %s: transport unavailable", peer.Name)
	}
	transport, err := newPeerTransport(base, peer, record.URL)
	if err != nil {
		return nil, err
	}
	client.Transport = transport
	if peer.DirectFallback {
		proxy := record.Proxy
		if proxy == "" {
			proxy = options.Egress.UpstreamProxyFor(record.URL)
		}
		direct, err := buildClient(proxy, record.URL, options)
		if err != nil {
			return nil, err
		}
		status := peer.status
		if status == nil {
			status = newPeerStatus()
		}
		client.Transport = &peerFallbackTransport{peer: transport, direct: direct.Transport, status: status}
	}
	return client, nil
}

// Fetch performs an HTTP GET to the upstream, joining the given path.
func (u *Upstream) Fetch(ctx context.Context, path string) (*FetchResult, error) {
	if err := u.checkScope(path); err != nil {
		return nil, err
	}
	reqURL, err := originRequestURL(u.URL, path)
	if err != nil {
		return nil, err
	}
	return u.do(ctx, reqURL, true)
}

// FetchURL performs an HTTP GET against an absolute URL using this
// upstream's client (including its per-upstream proxy). Used by
// adapters whose artifact downloads live on a different host than
// the metadata endpoint — e.g. Composer dists, which the p2
// metadata points at GitHub or a mirror's storage host.
//
// Latency/health are deliberately NOT reported: the target is a
// third-party host, and charging its latency or failures to this
// upstream would poison the mirror's health accounting.
func (u *Upstream) FetchURL(ctx context.Context, reqURL string) (*FetchResult, error) {
	return u.fetchURL(ctx, reqURL, false)
}

// FetchProvenanceURL fetches an artifact URL that was authenticated by
// metadata from this exact source. Configured origin credentials are restored
// only when the declared artifact target has the same HTTP origin. Redirects
// and targets on another origin remain credential-free.
func (u *Upstream) FetchProvenanceURL(
	ctx context.Context,
	sourceID string,
	reqURL string,
) (*FetchResult, error) {
	if u == nil || sourceID == "" || u.ProvenanceSourceID() != sourceID {
		return nil, errors.New("artifact provenance source is unavailable")
	}
	return u.fetchURL(ctx, reqURL, true)
}

func (u *Upstream) fetchURL(
	ctx context.Context,
	reqURL string,
	restoreOriginCredentials bool,
) (*FetchResult, error) {
	if !validHTTPURL(reqURL) {
		return nil, fmt.Errorf("create request for %s: invalid HTTP URL", safeURLOrigin(reqURL))
	}
	target, _ := url.Parse(reqURL)
	origin, _ := url.Parse(u.URL)
	if err := validateExternalTarget(origin, target, u.directNetworkGuard, u.egress); err != nil {
		return nil, fmt.Errorf("fetch %s: external target rejected", safeURLOrigin(reqURL))
	}
	if restoreOriginCredentials && sameHTTPOrigin(origin, target) && origin.User != nil {
		target.User = origin.User
		reqURL = target.String()
	}
	return u.do(ctx, reqURL, false)
}

func (u *Upstream) do(ctx context.Context, reqURL string, report bool) (*FetchResult, error) {
	return u.doWithHeaders(ctx, reqURL, report, nil)
}

func (u *Upstream) doWithHeaders(ctx context.Context, reqURL string, report bool, headers map[string]string) (*FetchResult, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, fmt.Errorf("create request for %s: invalid URL", safeURLOrigin(reqURL))
	}
	req.Header.Set("User-Agent", "depsilo/0.1")
	for key, value := range headers {
		req.Header.Set(key, value)
	}

	if u.client == nil {
		return nil, fmt.Errorf("fetch %s: upstream client unavailable", safeURLOrigin(reqURL))
	}
	client := *u.client
	client.CheckRedirect = u.secureRedirectCheck(client.CheckRedirect)
	recovery, err := u.admitExchange()
	if err != nil {
		return nil, fmt.Errorf("fetch %s: %w", safeURLOrigin(reqURL), err)
	}

	start := time.Now()
	resp, err := client.Do(req)
	latency := time.Since(start)

	if err != nil {
		u.finishExchange(latency, report, recovery, false)
		return nil, fmt.Errorf("fetch %s: %w", safeURLOrigin(reqURL), redactedTransportError{cause: err})
	}
	u.observeResponseBody(resp, latency, report, recovery, resp.StatusCode < 500)

	if resp.StatusCode >= 400 {
		// A client error still says the origin is reachable, but it only counts
		// as a successful exchange if its small response body is complete.
		if resp.StatusCode < 500 && (report || recovery) {
			drainErrorResponse(resp.Body)
		} else {
			_ = resp.Body.Close()
		}
		return nil, &ResponseError{Upstream: u.Name, Code: resp.StatusCode, Origin: safeURLOrigin(reqURL)}
	}

	MeterResponse(&client, req, resp)
	return &FetchResult{
		Body:            resp.Body,
		ContentType:     resp.Header.Get("Content-Type"),
		Size:            resp.ContentLength,
		StatusCode:      resp.StatusCode,
		ETag:            resp.Header.Get("ETag"),
		LastModified:    resp.Header.Get("Last-Modified"),
		ContentRange:    resp.Header.Get("Content-Range"),
		ContentEncoding: resp.Header.Get("Content-Encoding"),
		URL:             responseURL(resp, reqURL),
	}, nil
}

// FetchWithHeaders performs an HTTP GET with additional request headers.
func (u *Upstream) FetchWithHeaders(ctx context.Context, path string, headers map[string]string) (*FetchResult, error) {
	if err := u.checkScope(path); err != nil {
		return nil, err
	}
	reqURL, joinErr := originRequestURL(u.URL, path)
	if joinErr != nil {
		return nil, joinErr
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, fmt.Errorf("create request for %s: invalid URL", safeURLOrigin(reqURL))
	}
	req.Header.Set("User-Agent", "depsilo/0.1")

	for k, v := range headers {
		if v != "" {
			req.Header.Set(k, v)
		}
	}

	if u.client == nil {
		return nil, fmt.Errorf("fetch %s: upstream client unavailable", safeURLOrigin(reqURL))
	}
	client := *u.client
	client.CheckRedirect = u.secureRedirectCheck(client.CheckRedirect)
	recovery, err := u.admitExchange()
	if err != nil {
		return nil, fmt.Errorf("fetch %s: %w", safeURLOrigin(reqURL), err)
	}

	start := time.Now()
	resp, err := client.Do(req)
	latency := time.Since(start)

	if err != nil {
		u.finishExchange(latency, true, recovery, false)
		return nil, fmt.Errorf("fetch %s: %w", safeURLOrigin(reqURL), redactedTransportError{cause: err})
	}
	u.observeResponseBody(resp, latency, true, recovery, resp.StatusCode < 500)

	if resp.StatusCode >= 400 {
		if resp.StatusCode < 500 {
			drainErrorResponse(resp.Body)
		} else {
			_ = resp.Body.Close()
		}
		return nil, &ResponseError{Upstream: u.Name, Code: resp.StatusCode, Origin: safeURLOrigin(reqURL)}
	}

	MeterResponse(&client, req, resp)
	return &FetchResult{
		Body:            resp.Body,
		ContentType:     resp.Header.Get("Content-Type"),
		Size:            resp.ContentLength,
		StatusCode:      resp.StatusCode,
		ETag:            resp.Header.Get("ETag"),
		LastModified:    resp.Header.Get("Last-Modified"),
		ContentRange:    resp.Header.Get("Content-Range"),
		ContentEncoding: resp.Header.Get("Content-Encoding"),
		URL:             responseURL(resp, reqURL),
	}, nil
}

func responseURL(response *http.Response, fallback string) string {
	resolved := fallback
	if response != nil && response.Request != nil && response.Request.URL != nil {
		// The peer transport restores the caller's origin request, so this is
		// the origin URL even when the bytes arrived through a parent cache.
		resolved = response.Request.URL.String()
	}
	parsed, err := url.Parse(resolved)
	if err != nil {
		return ""
	}
	parsed.User = nil
	parsed.Fragment = ""
	parsed.RawFragment = ""
	return parsed.String()
}

// Report records a request result for latency/health tracking.
func (u *Upstream) Report(latency time.Duration, success bool) {
	u.mu.Lock()
	tripped := u.reportLocked(latency, success)
	u.mu.Unlock()
	if !tripped {
		return
	}
	zap.L().Warn("upstream stopped answering in time; routing around it until it answers again",
		zap.String("upstream", u.Name),
		zap.Duration("latency", latency),
	)
	select {
	case u.recheck <- struct{}{}:
	default:
	}
}

// reportLocked records one exchange and reports whether it tripped the
// slow-failure breaker. The cumulative success rate barely moves once a
// long-running instance has served many requests, so it cannot notice a link
// that starts dropping packets; consecutive slow failures can.
func (u *Upstream) reportLocked(latency time.Duration, success bool) (tripped bool) {
	u.health.totalReqs++
	if success {
		u.health.successReqs++
		u.health.succeededSinceProbe = true
		u.health.lastServedAt = time.Now()
	}
	u.health.successRate = float64(u.health.successReqs) / float64(u.health.totalReqs)

	// Request latency never changes the probe average that selection
	// compares: it includes a mirror's cold on-demand fills and would flip
	// the group's choice. A run of slow successes asks for a fresh probe.
	if success {
		if latency >= slowSuccessLatency(u.health.avgLatency) {
			u.health.slowSuccesses++
		} else {
			u.health.slowSuccesses = 0
		}
		if u.health.slowSuccesses >= slowSuccessLimit {
			u.health.slowSuccesses = 0
			select {
			case u.probeNow <- struct{}{}:
			default:
			}
		}
	}

	switch {
	case success:
		u.health.slowFailures = 0
	case latency >= slowFailureLatency:
		u.health.slowFailures++
	}
	// An active upstream rejoins when a probe passes; a passive one when a
	// half-open request admitted by PassiveRecoverySelector succeeds.
	breakerOpen := u.slowFailureBreakerOpenLocked()
	wasHealthy := u.health.healthy

	// Mark unhealthy if success rate drops too low. A protocol-integrity
	// failure is intentionally sticky for this runtime object: routine traffic
	// cannot re-admit it to selection.
	u.health.healthy = !u.health.criticalFailureLatched && u.health.successRate > 0.3 && !breakerOpen
	return wasHealthy && breakerOpen
}

func (u *Upstream) slowFailureBreakerOpenLocked() bool {
	return u.health.slowFailures >= slowFailureLimit
}

// slowFailureBreakerOpen reports whether consecutive slow failures, rather
// than a falling success rate, took the upstream out of selection.
func (u *Upstream) slowFailureBreakerOpen() bool {
	u.mu.RLock()
	defer u.mu.RUnlock()
	return u.slowFailureBreakerOpenLocked()
}

// ReportCriticalFailure records a failed exchange and immediately removes the
// upstream from selection, regardless of historical success volume. It is for
// protocol-integrity violations where retrying the same origin could serve
// bytes from the wrong immutable object. The failure stays latched for this
// runtime object; publishing a replacement configuration or restarting creates
// a fresh object and clears the latch.
func (u *Upstream) ReportCriticalFailure(latency time.Duration) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.health.criticalFailureLatched = true
	u.reportLocked(latency, false)
}

// admitExchange is the linearization point between a caller holding an older
// Upstream pointer and a concurrent protocol-integrity failure. Exchanges
// admitted before the latch are already in flight; every later exchange is
// rejected even when it bypasses Selector and reuses that pointer directly.
func (u *Upstream) admitExchange() (bool, error) {
	if u == nil {
		return false, errors.New("nil upstream")
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.health.criticalFailureLatched {
		return false, errCriticalFailureLatched
	}
	recovery := u.recovery.reserved
	if recovery {
		u.recovery.reserved = false
		u.recovery.inFlight = true
	}
	return recovery, nil
}

func (u *Upstream) finishPassiveRecovery() {
	u.mu.Lock()
	u.recovery.inFlight = false
	u.mu.Unlock()
}

func (u *Upstream) applyProbe(result ProbeResult) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.health.applyProbe(result)
}

// HealthSnapshot returns one locked sample of mutable health fields.
func (u *Upstream) HealthSnapshot() HealthSnapshot {
	u.mu.RLock()
	defer u.mu.RUnlock()
	var lastFailure *Failure
	if u.health.lastFailure != nil {
		copied := *u.health.lastFailure
		lastFailure = &copied
	}
	return HealthSnapshot{
		Healthy:            u.health.healthy,
		AvgLatency:         u.health.avgLatency,
		SuccessRate:        u.health.successRate,
		LastCheckedAt:      u.health.lastCheckedAt,
		HasObservations:    u.health.totalReqs > 0 || !u.health.lastCheckedAt.IsZero(),
		RuntimeSampleCount: u.health.totalReqs,
		LastFailure:        lastFailure,
		Measured:           u.health.avgLatency > 0,
		LastServedAt:       u.health.lastServedAt,
	}
}

// standingFailureCode returns the code of the newest failed probe while it
// still explains the upstream's state, and "" once an exchange has succeeded
// since: a later failure then has another, unrecorded cause.
func (u *Upstream) standingFailureCode() string {
	u.mu.RLock()
	defer u.mu.RUnlock()
	if u.health.lastFailure == nil || u.health.succeededSinceProbe {
		return ""
	}
	return u.health.lastFailure.Code
}

// AvgLatency returns the current average latency.
func (u *Upstream) AvgLatency() time.Duration {
	return u.HealthSnapshot().AvgLatency
}

// SuccessRate returns the current success rate.
func (u *Upstream) SuccessRate() float64 {
	return u.HealthSnapshot().SuccessRate
}

// IsHealthy returns the current health status (thread-safe).
func (u *Upstream) IsHealthy() bool {
	return u.HealthSnapshot().Healthy
}

// buildClient builds the client of an upstream or cascade parent at origin:
// through proxy when one is set, and otherwise through a guarded dialer that
// applies options.Egress on options.network.
//
// The origin check only guards the transport. The rule for an origin belongs
// to its owner, which applies it first: config.ValidateUpstreamURL for an
// Upstream, and the config section of a cascade parent or a data source.
func buildClient(proxy, origin string, options PoolOptions) (*http.Client, error) {
	originURL, err := url.Parse(origin)
	if err != nil || !originURL.IsAbs() || originURL.Opaque != "" || originURL.Host == "" ||
		(originURL.Scheme != "http" && originURL.Scheme != "https") ||
		originURL.RawQuery != "" || originURL.Fragment != "" {
		return nil, fmt.Errorf("parse origin URL %s: invalid URL", safeURLOrigin(origin))
	}
	transport := &http.Transport{
		MaxIdleConnsPerHost:   10,
		IdleConnTimeout:       90 * time.Second,
		ResponseHeaderTimeout: 60 * time.Second, // timeout for headers only, not body
		TLSHandshakeTimeout:   15 * time.Second,
		ForceAttemptHTTP2:     true,
	}

	if proxy != "" {
		proxyURL, err := url.Parse(proxy)
		if err != nil || !validHTTPURL(proxy) {
			return nil, fmt.Errorf("parse proxy URL %s: invalid URL", safeProxyOrigin(proxy))
		}
		transport.Proxy = http.ProxyURL(proxyURL)
		// Probes, Admin checks, fetches and a cascade parent's relay calls
		// all share this transport, so the hook covers each of them.
		transport.OnProxyConnectResponse = refuseProxyConnect
		zap.L().Info("using proxy", zap.String("proxy", safeProxyOrigin(proxy)))
	} else {
		network := options.network
		if network.resolver == nil {
			network.resolver = net.DefaultResolver
		}
		if network.dialContext == nil {
			dialer := &net.Dialer{
				Timeout:   30 * time.Second,
				KeepAlive: 30 * time.Second,
			}
			network.dialContext = dialer.DialContext
		}
		guard := &guardedDialer{
			origin:         originURL,
			resolver:       network.resolver,
			dialContext:    network.dialContext,
			policy:         options.Egress,
			interfaceAddrs: network.interfaceAddrs,
		}
		transport.DialContext = guard.DialContext
	}

	return &http.Client{
		Transport: transport,
		// No client-level Timeout — large files (torch ~2GB) need unlimited
		// body read time. Connection/header timeouts are handled by transport.
	}, nil
}
