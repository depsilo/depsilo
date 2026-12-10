package upstream

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"depsilo/internal/db"
)

func onlyUpstream(t *testing.T, record db.UpstreamRecord) *Upstream {
	t.Helper()
	if record.ID == 0 {
		record.ID = 1
	}
	if record.Priority == 0 {
		record.Priority = 1
	}
	pool, err := NewPoolFromRecords([]db.UpstreamRecord{record})
	if err != nil {
		t.Fatal(err)
	}
	return pool.Snapshot()[0]
}

func TestProbeURLUsesTheCatalogProtocolPath(t *testing.T) {
	for _, test := range []struct {
		record db.UpstreamRecord
		want   string
	}{
		{db.UpstreamRecord{AdapterType: "pypi", URL: "https://pypi.example"}, "https://pypi.example/simple/pip/"},
		{db.UpstreamRecord{AdapterType: "cargo", URL: "https://rsproxy.example/index/"}, "https://rsproxy.example/index/config.json"},
		{db.UpstreamRecord{AdapterType: "huggingface", URL: "https://hf.example"}, "https://hf.example/api/models/google-bert/bert-base-uncased"},
		{db.UpstreamRecord{AdapterType: "apt", URL: "https://apt.example"}, "https://apt.example/debian/dists/"},
		{db.UpstreamRecord{AdapterType: "apt", URL: "https://ports.example", Repos: `["ubuntu-ports"]`}, "https://ports.example/ubuntu-ports/dists/"},
		// An extra index has no ecosystem and probes its directory base.
		{db.UpstreamRecord{URL: "https://download.example/whl"}, "https://download.example/whl/"},
	} {
		test.record.Name = "probe"
		if got := onlyUpstream(t, test.record).probeURL(); got != test.want {
			t.Errorf("probeURL(%s %s) = %q, want %q", test.record.AdapterType, test.record.URL, got, test.want)
		}
	}
}

func TestProbesOpenAFreshConnectionEachTime(t *testing.T) {
	var connections atomic.Int32
	origin := httptest.NewUnstartedServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	origin.Config.ConnState = func(_ net.Conn, state http.ConnState) {
		if state == http.StateNew {
			connections.Add(1)
		}
	}
	origin.Start()
	defer origin.Close()
	u := onlyUpstream(t, db.UpstreamRecord{AdapterType: "pypi", Name: "fresh", URL: origin.URL})
	if transport := u.probeClient.Transport.(*http.Transport); !transport.DisableKeepAlives {
		t.Fatal("the probe transport keeps connections alive")
	}
	for range 3 {
		if result := probe(context.Background(), u); !result.Healthy {
			t.Fatalf("probe = %+v", result)
		}
	}
	if got := connections.Load(); got != 3 {
		t.Fatalf("three probes opened %d connections, want 3", got)
	}
}

func TestProbeAverageMovesOnlyOnHealthyProbes(t *testing.T) {
	u := onlyUpstream(t, db.UpstreamRecord{AdapterType: "pypi", Name: "m", URL: "https://m.example", Healthy: true})
	now := time.Now().UTC()
	u.applyProbe(ProbeResult{Healthy: true, Latency: 100 * time.Millisecond, CheckedAt: now})
	if got := u.AvgLatency(); got != 100*time.Millisecond {
		t.Fatalf("first healthy probe = %v, want 100ms", got)
	}
	u.applyProbe(ProbeResult{Healthy: false, Latency: 10 * time.Second, CheckedAt: now.Add(time.Second), Err: errors.New("timeout")})
	if got := u.AvgLatency(); got != 100*time.Millisecond {
		t.Fatalf("a failed probe moved the average to %v", got)
	}
	u.applyProbe(ProbeResult{Healthy: true, Latency: 200 * time.Millisecond, CheckedAt: now.Add(2 * time.Second)})
	if got := u.AvgLatency(); got != 130*time.Millisecond {
		t.Fatalf("EMA after 200ms = %v, want 130ms (alpha 0.3)", got)
	}
	for range 20 {
		u.Report(5*time.Second, true)
		u.Report(time.Millisecond, false)
	}
	if got := u.AvgLatency(); got != 130*time.Millisecond {
		t.Fatalf("request exchanges moved the probe average to %v", got)
	}
	if snapshot := u.HealthSnapshot(); !snapshot.Measured || snapshot.LastServedAt.IsZero() {
		t.Fatalf("snapshot = %+v, want measured and served", snapshot)
	}
}

func TestWarmupReplacesThePersistedAverageWithTheMedian(t *testing.T) {
	delays := []time.Duration{40 * time.Millisecond, 5 * time.Millisecond, 20 * time.Millisecond}
	var probes atomic.Int32
	origin := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		index := int(probes.Add(1)) - 1
		if index < len(delays) {
			time.Sleep(delays[index])
		}
	}))
	defer origin.Close()
	u := onlyUpstream(t, db.UpstreamRecord{AdapterType: "pypi", Name: "m", URL: origin.URL, Healthy: true, AvgLatencyMs: 5000})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		runUpstreamHealthCheckWithTiming(ctx, u, nil, time.Hour, healthWorkerTiming{
			warmupSpacing: time.Millisecond, recheckInitial: time.Hour, recheckMax: time.Hour, probeNowSpacing: time.Hour,
		})
	}()
	waitFor(t, "three warm-up probes", func() bool { return probes.Load() >= 3 && u.AvgLatency() < time.Second })
	cancel()
	<-done
	// The median sample is the 20 ms one; the persisted 5 s is gone.
	if got := u.AvgLatency(); got < 20*time.Millisecond || got > 40*time.Millisecond {
		t.Fatalf("average after warm-up = %v, want the median sample (about 20ms)", got)
	}
}

func TestSlowSuccessesAskForOneProbeAtMostOncePerSpacing(t *testing.T) {
	var probes atomic.Int32
	origin := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { probes.Add(1) }))
	defer origin.Close()
	u := onlyUpstream(t, db.UpstreamRecord{AdapterType: "pypi", Name: "m", URL: origin.URL, Healthy: true, AvgLatencyMs: 100})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go runUpstreamHealthCheckWithTiming(ctx, u, nil, time.Hour, healthWorkerTiming{
		warmupSpacing: time.Millisecond, recheckInitial: time.Hour, recheckMax: time.Hour, probeNowSpacing: time.Hour,
	})
	waitFor(t, "warm-up", func() bool { return probes.Load() >= warmupProbes })
	time.Sleep(20 * time.Millisecond)
	before := probes.Load()

	// Without a worker the request stays queued: four slow successes are
	// not enough, a fast one resets the run, and the fifth in a row asks.
	idle := onlyUpstream(t, db.UpstreamRecord{AdapterType: "pypi", Name: "idle", URL: origin.URL, Healthy: true, AvgLatencyMs: 100})
	for range 4 {
		idle.Report(3*time.Second, true)
	}
	idle.Report(10*time.Millisecond, true)
	for range 4 {
		idle.Report(3*time.Second, true)
	}
	if len(idle.probeNow) != 0 {
		t.Fatal("fewer than five consecutive slow successes asked for a probe")
	}
	idle.Report(3*time.Second, true)
	if len(idle.probeNow) != 1 {
		t.Fatal("five consecutive slow successes did not ask for a probe")
	}

	// The worker honours the request only once the newest probe is older
	// than the spacing.
	for range slowSuccessLimit {
		u.Report(3*time.Second, true)
	}
	time.Sleep(50 * time.Millisecond)
	if got := probes.Load(); got != before {
		t.Fatalf("a probe ran %d times within the spacing", got-before)
	}
}

func TestSlowSuccessProbeRunsOnceTheSpacingHasPassed(t *testing.T) {
	var probes atomic.Int32
	origin := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { probes.Add(1) }))
	defer origin.Close()
	u := onlyUpstream(t, db.UpstreamRecord{AdapterType: "pypi", Name: "m", URL: origin.URL, Healthy: true, AvgLatencyMs: 100})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go runUpstreamHealthCheckWithTiming(ctx, u, nil, time.Hour, healthWorkerTiming{
		warmupSpacing: time.Millisecond, recheckInitial: time.Hour, recheckMax: time.Hour, probeNowSpacing: time.Millisecond,
	})
	waitFor(t, "warm-up", func() bool { return probes.Load() >= warmupProbes })
	time.Sleep(10 * time.Millisecond)
	before := probes.Load()
	for range slowSuccessLimit {
		u.Report(3*time.Second, true)
	}
	waitFor(t, "the out-of-band probe", func() bool { return probes.Load() == before+1 })
}

func TestOutOfScopeFetchesNeverReachTheNetwork(t *testing.T) {
	var requests atomic.Int32
	origin := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { requests.Add(1) }))
	defer origin.Close()
	u := onlyUpstream(t, db.UpstreamRecord{AdapterType: "apt", Name: "debian", URL: origin.URL, Repos: `["debian","debian-security"]`, Healthy: true})
	if _, err := u.Fetch(context.Background(), "/ubuntu/dists/noble/InRelease"); !errors.Is(err, ErrOutOfScope) {
		t.Fatalf("Fetch out of scope = %v, want ErrOutOfScope", err)
	}
	if _, err := u.FetchWithHeaders(context.Background(), "ubuntu-ports/dists/noble/InRelease", nil); !errors.Is(err, ErrOutOfScope) {
		t.Fatalf("FetchWithHeaders out of scope = %v, want ErrOutOfScope", err)
	}
	if got := requests.Load(); got != 0 {
		t.Fatalf("out-of-scope fetches made %d requests", got)
	}
	if snapshot := u.HealthSnapshot(); snapshot.RuntimeSampleCount != 0 {
		t.Fatalf("out-of-scope fetches were counted as exchanges: %+v", snapshot)
	}
	result, err := u.Fetch(context.Background(), "/debian-security/dists/trixie-security/InRelease")
	if err != nil {
		t.Fatalf("in-scope fetch: %v", err)
	}
	_ = result.Body.Close()
	if !u.ServesRepo("debian") || u.ServesRepo("ubuntu") {
		t.Fatal("ServesRepo disagrees with repos")
	}
}

func TestSameConfigComparesScopesTrustAndBuiltin(t *testing.T) {
	record := db.UpstreamRecord{ID: 1, AdapterType: "apt", Name: "m", URL: "https://m.example", Priority: 1, Repos: `["debian"]`, Builtin: true}
	u := onlyUpstream(t, record)
	if !u.sameConfig(record) {
		t.Fatal("an unchanged record differs")
	}
	for name, change := range map[string]func(*db.UpstreamRecord){
		"repos":               func(r *db.UpstreamRecord) { r.Repos = `["ubuntu"]` },
		"forward_credentials": func(r *db.UpstreamRecord) { r.ForwardCredentials = true },
		"builtin":             func(r *db.UpstreamRecord) { r.Builtin = false },
	} {
		changed := record
		change(&changed)
		if u.sameConfig(changed) {
			t.Errorf("a %s change kept the runtime object", name)
		}
	}
}
