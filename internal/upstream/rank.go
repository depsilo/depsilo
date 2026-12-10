package upstream

import (
	"errors"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"go.uber.org/zap"

	"depsilo/internal/ecosystem"
)

// Selection order. Distinct priorities are tried strictly in ascending
// order. Members of equal priority form a group that keeps using its
// incumbent, which starts as the first-declared member, unless another
// healthy member's probe average is at most leadRatio of the incumbent's and
// at least leadFloor lower. The rule has no timers: probe averages change
// only when a probe lands, and the 2x margin keeps noise from flipping the
// lead, while a mainland instance keeps its domestic mirror unless the
// official source is much faster.
const (
	leadRatio = 0.5
	leadFloor = 50 * time.Millisecond
	// inUseWindow keeps a member that served traffic in use for status.
	inUseWindow = time.Hour
	// maxRankGroups bounds the remembered incumbents; the eligible member
	// sets of one pool are few, so this only drops sets of removed members.
	maxRankGroups = 256
)

// ErrNoEligibleUpstream means no member of the pool may serve the request at
// all, such as an APT repository that no member serves. It is not a health
// failure.
var ErrNoEligibleUpstream = errors.New("no upstream serves this request")

// rankState holds each group's incumbent, keyed by the group's priority and
// its eligible member IDs, so APT's /debian and /ubuntu groups elect apart.
type rankState struct {
	mu         sync.Mutex
	incumbents map[string]uint
}

func newRankState() *rankState {
	return &rankState{incumbents: make(map[string]uint)}
}

// rankedMember is one member with the health sample the order is built from.
type rankedMember struct {
	upstream *Upstream
	health   HealthSnapshot
	position int
}

func (m rankedMember) usable() bool   { return m.health.Healthy }
func (m rankedMember) measured() bool { return m.health.Measured }

// order returns the pool members that include admits (nil admits all), in
// the order a request tries them. Members that prefer admits and that are
// healthy come first, so a request that should stay on them reaches the
// others only when none of them can serve. Within that, distinct priorities
// are strict and each equal-priority group starts with its incumbent: see
// orderTier.
func (p *Pool) order(include, prefer func(*Upstream) bool) []*Upstream {
	members := p.Snapshot()
	eligible := make([]rankedMember, 0, len(members))
	for _, u := range members {
		if include != nil && !include(u) {
			continue
		}
		eligible = append(eligible, rankedMember{upstream: u, health: u.HealthSnapshot(), position: declaredPosition(u)})
	}
	if prefer == nil {
		return p.orderTiers(eligible)
	}
	var preferred, rest []rankedMember
	for _, member := range eligible {
		if member.usable() && prefer(member.upstream) {
			preferred = append(preferred, member)
		} else {
			rest = append(rest, member)
		}
	}
	return append(p.orderTiers(preferred), p.orderTiers(rest)...)
}

// declaredPosition orders a group's members as they were declared: built-in
// rows in catalog order first, then every other row by ID.
func declaredPosition(u *Upstream) int {
	if u.Builtin {
		if position, ok := ecosystem.BuiltinPosition(u.AdapterType, u.Name); ok {
			return position
		}
	}
	return 1 << 20
}

func (p *Pool) orderTiers(members []rankedMember) []*Upstream {
	sort.SliceStable(members, func(i, j int) bool {
		left, right := members[i], members[j]
		if left.upstream.Priority != right.upstream.Priority {
			return left.upstream.Priority < right.upstream.Priority
		}
		if left.position != right.position {
			return left.position < right.position
		}
		return left.upstream.ID < right.upstream.ID
	})
	out := make([]*Upstream, 0, len(members))
	for start := 0; start < len(members); {
		end := start + 1
		for end < len(members) && members[end].upstream.Priority == members[start].upstream.Priority {
			end++
		}
		out = append(out, p.orderTier(members[start:end])...)
		start = end
	}
	return out
}

// orderTier orders one group of equal priority, given in declared order:
// the incumbent while it is healthy and measured, otherwise the fastest
// measured healthy member; then the other healthy members by probe average;
// then healthy members not measured yet, in declared order; then unhealthy
// members, in declared order.
func (p *Pool) orderTier(members []rankedMember) []*Upstream {
	if len(members) == 1 {
		return []*Upstream{members[0].upstream}
	}
	var measured, unmeasured, unhealthy []rankedMember
	for _, member := range members {
		switch {
		case !member.usable():
			unhealthy = append(unhealthy, member)
		case member.measured():
			measured = append(measured, member)
		default:
			unmeasured = append(unmeasured, member)
		}
	}
	sort.SliceStable(measured, func(i, j int) bool { return measured[i].health.AvgLatency < measured[j].health.AvgLatency })

	incumbent := p.incumbent(members, measured)
	var first *rankedMember
	switch {
	case incumbent.usable() && incumbent.measured():
		first = &incumbent
	case len(measured) > 0:
		first = &measured[0]
	case incumbent.usable():
		first = &incumbent
	case len(unmeasured) > 0:
		first = &unmeasured[0]
	}
	out := make([]*Upstream, 0, len(members))
	if first != nil {
		out = append(out, first.upstream)
	}
	for _, list := range [][]rankedMember{measured, unmeasured, unhealthy} {
		for _, member := range list {
			if first == nil || member.upstream != first.upstream {
				out = append(out, member.upstream)
			}
		}
	}
	return out
}

// incumbent returns the group's incumbent after applying the lead rule: the
// fastest healthy measured member takes the lead from a healthy, measured
// incumbent only when its probe average is at most leadRatio of the
// incumbent's and at least leadFloor lower. An unhealthy or unmeasured
// incumbent keeps the lead; traffic skips it until it can serve again.
func (p *Pool) incumbent(members, measured []rankedMember) rankedMember {
	key := rankKey(members)
	rank := p.rank
	if rank == nil {
		return members[0]
	}
	rank.mu.Lock()
	defer rank.mu.Unlock()
	current := members[0]
	if id, ok := rank.incumbents[key]; ok {
		for _, member := range members {
			if member.upstream.ID == id {
				current = member
				break
			}
		}
	}
	if current.usable() && current.measured() && len(measured) > 0 {
		challenger := measured[0]
		if challenger.upstream != current.upstream &&
			float64(challenger.health.AvgLatency) <= leadRatio*float64(current.health.AvgLatency) &&
			current.health.AvgLatency-challenger.health.AvgLatency >= leadFloor {
			zap.L().Info("upstream selection changed",
				zap.String("ecosystem", current.upstream.AdapterType),
				zap.Int("priority", current.upstream.Priority),
				zap.String("from", current.upstream.Name),
				zap.String("to", challenger.upstream.Name),
				zap.Duration("from_latency", current.health.AvgLatency),
				zap.Duration("to_latency", challenger.health.AvgLatency),
			)
			current = challenger
		}
	}
	if len(rank.incumbents) >= maxRankGroups {
		if _, known := rank.incumbents[key]; !known {
			clear(rank.incumbents)
		}
	}
	rank.incumbents[key] = current.upstream.ID
	return current
}

func rankKey(members []rankedMember) string {
	ids := make([]uint, 0, len(members))
	for _, member := range members {
		ids = append(ids, member.upstream.ID)
	}
	slices.Sort(ids)
	var key strings.Builder
	key.WriteString(strconv.Itoa(members[0].upstream.Priority))
	key.WriteByte(':')
	for index, id := range ids {
		if index > 0 {
			key.WriteByte(',')
		}
		key.WriteString(strconv.FormatUint(uint64(id), 10))
	}
	return key.String()
}

// InUse reports the members that carry traffic: the first member of the
// pool's order for requests without a repository or credential constraint,
// and every member that completed a successful origin exchange within the
// last hour. Every other member is standby: its health does not affect the
// service status.
func (p *Pool) InUse(now time.Time) map[uint]bool {
	inUse := make(map[uint]bool)
	ordered := p.order(nil, nil)
	if len(ordered) > 0 {
		inUse[ordered[0].ID] = true
	}
	for _, u := range ordered {
		if served := u.HealthSnapshot().LastServedAt; !served.IsZero() && now.Sub(served) < inUseWindow {
			inUse[u.ID] = true
		}
	}
	return inUse
}
