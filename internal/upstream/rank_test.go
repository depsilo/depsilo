package upstream

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"depsilo/internal/db"
)

func rankPool(t *testing.T, records ...db.UpstreamRecord) *Pool {
	t.Helper()
	for index := range records {
		if records[index].ID == 0 {
			records[index].ID = uint(index + 1)
		}
		if records[index].Priority == 0 {
			records[index].Priority = 10
		}
		if records[index].AdapterType == "" {
			records[index].AdapterType = "pypi"
		}
		if records[index].URL == "" {
			records[index].URL = "https://" + records[index].Name + ".example"
		}
		records[index].Healthy = true
		records[index].SuccessRate = 1
	}
	pool, err := NewPoolFromRecords(records)
	if err != nil {
		t.Fatal(err)
	}
	return pool
}

func member(pool *Pool, name string) *Upstream {
	for _, u := range pool.Snapshot() {
		if u.Name == name {
			return u
		}
	}
	panic("no member " + name)
}

// measure sets a member's health and probe average as a probe would.
func measure(u *Upstream, healthy bool, latency time.Duration) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.health.healthy = healthy
	u.health.avgLatency = latency
}

func names(upstreams []*Upstream) []string {
	out := make([]string, 0, len(upstreams))
	for _, u := range upstreams {
		out = append(out, u.Name)
	}
	return out
}

func firstOf(t *testing.T, pool *Pool) string {
	t.Helper()
	selected, err := NewPassiveRecoverySelector(pool).Select(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return selected.Name
}

func TestGroupIncumbentStartsAsTheFirstDeclaredMember(t *testing.T) {
	// Built-ins follow catalog order (tuna before official) whatever their
	// IDs; operator rows follow by ID.
	pool := rankPool(t,
		db.UpstreamRecord{ID: 7, Name: "official", Builtin: true},
		db.UpstreamRecord{ID: 9, Name: "tuna", Builtin: true},
		db.UpstreamRecord{ID: 3, Name: "campus"},
	)
	if got := names(pool.order(nil, nil)); !slices.Equal(got, []string{"tuna", "official", "campus"}) {
		t.Fatalf("unmeasured order = %v, want built-ins in catalog order, then operator rows", got)
	}
}

func TestGroupLeadChangesOnlyAtTwiceAsFastAndFiftyMillisecondsFaster(t *testing.T) {
	pool := rankPool(t, db.UpstreamRecord{Name: "mirror"}, db.UpstreamRecord{Name: "official"})
	mirror, official := member(pool, "mirror"), member(pool, "official")

	measure(mirror, true, 200*time.Millisecond)
	measure(official, true, 110*time.Millisecond) // 0.55x: not enough
	if got := firstOf(t, pool); got != "mirror" {
		t.Fatalf("0.55x challenger took the lead: %s", got)
	}
	measure(mirror, true, 80*time.Millisecond)
	measure(official, true, 35*time.Millisecond) // under half but only 45 ms lower
	if got := firstOf(t, pool); got != "mirror" {
		t.Fatalf("a challenger 45 ms faster took the lead: %s", got)
	}
	measure(mirror, true, 200*time.Millisecond)
	measure(official, true, 100*time.Millisecond) // exactly half and 100 ms lower
	if got := firstOf(t, pool); got != "official" {
		t.Fatalf("a twice-as-fast challenger did not take the lead: %s", got)
	}
	// The new incumbent keeps the lead under the same rule.
	measure(mirror, true, 60*time.Millisecond)
	if got := firstOf(t, pool); got != "official" {
		t.Fatalf("the old member took the lead back without being twice as fast: %s", got)
	}
	measure(mirror, true, 40*time.Millisecond)
	measure(official, true, 100*time.Millisecond)
	if got := firstOf(t, pool); got != "mirror" {
		t.Fatalf("a twice-as-fast mirror did not take the lead back: %s", got)
	}
	if got := names(pool.order(nil, nil)); !slices.Equal(got, []string{"mirror", "official"}) {
		t.Fatalf("order = %v", got)
	}
}

func TestUnhealthyIncumbentIsSkippedAndRegainsTraffic(t *testing.T) {
	pool := rankPool(t, db.UpstreamRecord{Name: "mirror"}, db.UpstreamRecord{Name: "official"}, db.UpstreamRecord{Name: "third"})
	measure(member(pool, "mirror"), false, 100*time.Millisecond)
	measure(member(pool, "official"), true, 90*time.Millisecond)
	measure(member(pool, "third"), true, 60*time.Millisecond)
	if got := names(pool.order(nil, nil)); !slices.Equal(got, []string{"third", "official", "mirror"}) {
		t.Fatalf("order with an unhealthy incumbent = %v, want the healthy members by latency, then it", got)
	}
	measure(member(pool, "mirror"), true, 100*time.Millisecond)
	if got := firstOf(t, pool); got != "mirror" {
		t.Fatalf("a recovered incumbent did not regain traffic: %s", got)
	}
}

func TestUnmeasuredIncumbentYieldsWithoutLosingTheLead(t *testing.T) {
	pool := rankPool(t, db.UpstreamRecord{Name: "mirror"}, db.UpstreamRecord{Name: "official"})
	measure(member(pool, "official"), true, 300*time.Millisecond)
	if got := firstOf(t, pool); got != "official" {
		t.Fatalf("the measured member did not serve while the incumbent is unmeasured: %s", got)
	}
	measure(member(pool, "mirror"), true, 250*time.Millisecond)
	if got := firstOf(t, pool); got != "mirror" {
		t.Fatalf("the incumbent did not lead once measured: %s", got)
	}
}

func TestPassiveMembersFollowMeasuredOnesAndPrioritiesStayStrict(t *testing.T) {
	pool := rankPool(t,
		db.UpstreamRecord{Name: "passive", ProbeMode: "passive"},
		db.UpstreamRecord{Name: "active"},
		db.UpstreamRecord{Name: "pinned", Priority: 1},
		db.UpstreamRecord{Name: "fallback", Priority: 20},
	)
	measure(member(pool, "active"), true, 900*time.Millisecond)
	measure(member(pool, "pinned"), true, 5*time.Second)
	measure(member(pool, "fallback"), true, time.Millisecond)
	if got := names(pool.order(nil, nil)); !slices.Equal(got, []string{"pinned", "active", "passive", "fallback"}) {
		t.Fatalf("order = %v, want strict priorities with the passive member after the measured one", got)
	}
}

func TestAPTRepositoriesElectTheirIncumbentsApart(t *testing.T) {
	pool := rankPool(t,
		db.UpstreamRecord{AdapterType: "apt", Name: "tuna", Builtin: true},
		db.UpstreamRecord{AdapterType: "apt", Name: "aliyun", Builtin: true},
		db.UpstreamRecord{AdapterType: "apt", Name: "debian", Builtin: true, Repos: `["debian","debian-security"]`},
		db.UpstreamRecord{AdapterType: "apt", Name: "ubuntu", Builtin: true, Repos: `["ubuntu"]`},
	)
	measure(member(pool, "tuna"), true, 300*time.Millisecond)
	measure(member(pool, "aliyun"), true, 280*time.Millisecond)
	measure(member(pool, "debian"), true, 100*time.Millisecond)
	measure(member(pool, "ubuntu"), true, 250*time.Millisecond)
	selector := NewPassiveRecoverySelector(pool)
	view := func(repo string) *PassiveRecoverySelector {
		return selector.View(func(u *Upstream) bool { return u.ServesRepo(repo) }, nil)
	}
	debian, err := view("debian").Select(context.Background())
	if err != nil || debian.Name != "debian" {
		t.Fatalf("/apt/debian selected %v, %v; want the twice-as-fast debian source", debian, err)
	}
	ubuntu, err := view("ubuntu").Select(context.Background())
	if err != nil || ubuntu.Name != "tuna" {
		t.Fatalf("/apt/ubuntu selected %v, %v; want tuna, whose group the ubuntu source does not lead", ubuntu, err)
	}
	if got := names(pool.order(func(u *Upstream) bool { return u.ServesRepo("ubuntu") }, nil)); slices.Contains(got, "debian") {
		t.Fatalf("the ubuntu order includes a debian-scoped member: %v", got)
	}
}

func TestViewsFilterSelectionAndExplainAnIneligibleRequest(t *testing.T) {
	pool := rankPool(t,
		db.UpstreamRecord{AdapterType: "huggingface", Name: "hf-mirror", Builtin: true},
		db.UpstreamRecord{AdapterType: "huggingface", Name: "official", Builtin: true, ForwardCredentials: true},
	)
	mirror, official := member(pool, "hf-mirror"), member(pool, "official")
	measure(mirror, true, 50*time.Millisecond)
	measure(official, true, 400*time.Millisecond)
	selector := NewPassiveRecoverySelector(pool)
	trusted := selector.View(func(u *Upstream) bool { return u.ForwardCredentials }, nil)
	prefer := selector.View(nil, func(u *Upstream) bool { return u.ForwardCredentials })

	if got, err := trusted.Select(context.Background()); err != nil || got != official {
		t.Fatalf("trusted view selected %v, %v", got, err)
	}
	if got, err := trusted.SelectExcluding(context.Background(), official); err == nil || got != nil {
		t.Fatalf("trusted view without the official member selected %v, %v", got, err)
	}
	if got, err := trusted.SelectExcludingAll(context.Background(), official); err == nil || got != nil {
		t.Fatalf("trusted view SelectExcludingAll selected %v, %v", got, err)
	}
	if got, err := prefer.Select(context.Background()); err != nil || got != official {
		t.Fatalf("prefer view selected %v, %v; want the healthy trusted member first", got, err)
	}
	if got, err := prefer.SelectExcludingAll(context.Background(), official); err != nil || got != mirror {
		t.Fatalf("prefer view after the trusted member = %v, %v; want the mirror", got, err)
	}
	measure(official, false, 400*time.Millisecond)
	if got, err := prefer.Select(context.Background()); err != nil || got != mirror {
		t.Fatalf("prefer view with the trusted member down = %v, %v; want the mirror", got, err)
	}
	if _, err := trusted.Select(context.Background()); err == nil || errors.Is(err, ErrNoEligibleUpstream) || !strings.Contains(err.Error(), "unhealthy") {
		t.Fatalf("trusted view with its only member down = %v, want the unhealthy error over eligible members", err)
	}

	none := selector.View(func(*Upstream) bool { return false }, nil)
	if _, err := none.Select(context.Background()); !errors.Is(err, ErrNoEligibleUpstream) {
		t.Fatalf("empty view = %v, want ErrNoEligibleUpstream", err)
	}
}

func TestInUseIsTheFirstMemberOrOneThatServedWithinTheHour(t *testing.T) {
	pool := rankPool(t, db.UpstreamRecord{Name: "mirror"}, db.UpstreamRecord{Name: "official"}, db.UpstreamRecord{Name: "spare"})
	measure(member(pool, "mirror"), true, 100*time.Millisecond)
	measure(member(pool, "official"), true, 150*time.Millisecond)
	measure(member(pool, "spare"), false, 0)
	now := time.Now()
	if got := pool.InUse(now); !got[1] || got[2] || got[3] {
		t.Fatalf("InUse = %v, want only the first member", got)
	}
	member(pool, "official").Report(100*time.Millisecond, true)
	if got := pool.InUse(now); !got[1] || !got[2] || got[3] {
		t.Fatalf("InUse after official served = %v", got)
	}
	if got := pool.InUse(now.Add(2 * time.Hour)); got[2] {
		t.Fatalf("a member that served two hours ago is still in use: %v", got)
	}
}

func TestSelectionChangeIsLoggedOnce(t *testing.T) {
	core, logs := observer.New(zap.InfoLevel)
	restore := zap.ReplaceGlobals(zap.New(core))
	defer restore()
	pool := rankPool(t, db.UpstreamRecord{Name: "mirror"}, db.UpstreamRecord{Name: "official"})
	measure(member(pool, "mirror"), true, 400*time.Millisecond)
	measure(member(pool, "official"), true, 100*time.Millisecond)
	for range 5 {
		_ = firstOf(t, pool)
	}
	changes := logs.FilterMessage("upstream selection changed").All()
	if len(changes) != 1 {
		t.Fatalf("logged %d selection changes, want 1", len(changes))
	}
	fields := changes[0].ContextMap()
	if fields["from"] != "mirror" || fields["to"] != "official" || fields["ecosystem"] != "pypi" || fields["priority"] != int64(10) {
		t.Fatalf("selection change fields = %v", fields)
	}
}

func TestIncumbentsSurviveAPoolReplacement(t *testing.T) {
	pool := rankPool(t, db.UpstreamRecord{Name: "mirror"}, db.UpstreamRecord{Name: "official"})
	measure(member(pool, "mirror"), true, 400*time.Millisecond)
	measure(member(pool, "official"), true, 100*time.Millisecond)
	if got := firstOf(t, pool); got != "official" {
		t.Fatalf("lead = %s", got)
	}
	// The official member gets slower but not twice as slow; a replacement
	// snapshot (an Admin edit elsewhere) must not reset the lead.
	measure(member(pool, "official"), true, 300*time.Millisecond)
	pool.Replace(pool.load())
	if got := firstOf(t, pool); got != "official" {
		t.Fatalf("lead after a replacement = %s, want official kept", got)
	}
}
