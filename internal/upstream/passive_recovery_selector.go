package upstream

import (
	"context"
	"fmt"
	"slices"
	"time"
)

// DefaultPassiveRecoveryCooldown limits half-open attempts for an unhealthy
// passive upstream when no active health probe can restore it.
const DefaultPassiveRecoveryCooldown = time.Minute

// PassiveRecoverySelector preserves normal priority selection while allowing
// an unhealthy passive upstream to receive a recovery exchange when no healthy
// upstream remains.
type PassiveRecoverySelector struct {
	pool     *Pool
	cooldown time.Duration
	now      func() time.Time
	// include admits the members a request may use; nil admits all. prefer
	// moves the healthy members it admits ahead of the others. View sets
	// both, so the filter survives the cache's detached fill context.
	include, prefer func(*Upstream) bool
}

// NewPassiveRecoverySelector creates a selector that gives passive upstreams
// a bounded request-time path back to healthy state.
func NewPassiveRecoverySelector(pool *Pool) *PassiveRecoverySelector {
	return newPassiveRecoverySelector(pool, DefaultPassiveRecoveryCooldown, time.Now)
}

func newPassiveRecoverySelector(pool *Pool, cooldown time.Duration, now func() time.Time) *PassiveRecoverySelector {
	return &PassiveRecoverySelector{
		pool:     pool,
		cooldown: cooldown,
		now:      now,
	}
}

// View returns a selector over the same pool, cooldown and clock that admits
// only the members include admits (nil admits all) and tries the healthy
// members prefer admits first (nil keeps the normal order). A request that
// must stay on some members, such as an APT repository or a Hugging Face
// request that carries a client token, selects through a view.
func (s *PassiveRecoverySelector) View(include, prefer func(*Upstream) bool) *PassiveRecoverySelector {
	return &PassiveRecoverySelector{pool: s.pool, cooldown: s.cooldown, now: s.now, include: include, prefer: prefer}
}

// Select returns the first healthy upstream in selection order, or an
// unhealthy passive upstream when the pool has no healthy member.
func (s *PassiveRecoverySelector) Select(ctx context.Context) (*Upstream, error) {
	return s.selectCandidate(ctx)
}

// ResolveProvenanceSource returns the exact source named by authenticated
// metadata instead of applying health-based failover again.
func (s *PassiveRecoverySelector) ResolveProvenanceSource(sourceID string) (*Upstream, error) {
	if s == nil {
		return nil, fmt.Errorf("artifact provenance source is unavailable")
	}
	return resolveProvenanceSource(s.pool, sourceID)
}

// SelectExcluding keeps request-local retries away from the source that just
// failed. Healthy alternatives remain preferred; an unhealthy passive
// alternative may enter half-open recovery only when no healthy one exists.
func (s *PassiveRecoverySelector) SelectExcluding(ctx context.Context, excluded *Upstream) (*Upstream, error) {
	return s.selectCandidate(ctx, excluded)
}

// SelectExcludingAll is SelectExcluding for every source that already failed
// the current request, so one request tries each pool member at most once.
func (s *PassiveRecoverySelector) SelectExcludingAll(ctx context.Context, excluded ...*Upstream) (*Upstream, error) {
	return s.selectCandidate(ctx, excluded...)
}

func (s *PassiveRecoverySelector) selectCandidate(_ context.Context, excluded ...*Upstream) (*Upstream, error) {
	upstreams := s.pool.order(s.include, s.prefer)
	if len(upstreams) == 0 && s.include != nil {
		return nil, ErrNoEligibleUpstream
	}

	for _, candidate := range upstreams {
		if slices.Contains(excluded, candidate) {
			continue
		}
		if candidate.IsHealthy() {
			return candidate, nil
		}
		// A passive upstream that left selection after slow failures has no
		// probe to readmit it, so while a lower-priority member serves it gets
		// one half-open request per cooldown; otherwise traffic would never
		// return to it once it answers again.
		if candidate.slowFailureBreakerOpen() && candidate.reservePassiveRecovery(s.now(), s.cooldown) {
			return candidate, nil
		}
	}
	for _, candidate := range upstreams {
		if !slices.Contains(excluded, candidate) && candidate.reservePassiveRecovery(s.now(), s.cooldown) {
			return candidate, nil
		}
	}
	if excludesAny(excluded) {
		return nil, fmt.Errorf("no healthy alternate upstream")
	}
	return nil, allUnhealthyError(upstreams)
}

func (u *Upstream) reservePassiveRecovery(now time.Time, cooldown time.Duration) bool {
	u.mu.Lock()
	defer u.mu.Unlock()

	if u.ProbeMode != "passive" || u.health.healthy || u.health.criticalFailureLatched || u.recovery.inFlight {
		return false
	}
	if now.Before(u.recovery.nextAttempt) {
		return false
	}
	u.recovery.reserved = true
	u.recovery.nextAttempt = now.Add(cooldown)
	return true
}
