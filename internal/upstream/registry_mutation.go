package upstream

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"depsilo/internal/config"
	"depsilo/internal/db"
	"depsilo/internal/ecosystem"
)

type MutationInput struct {
	AdapterType, Name, URL, Proxy string
	// Via optionally names a configured cascade peer. Empty means direct.
	Via                      string
	Priority                 int
	ProbeMode, ProbeInterval string
	// Repos lists the APT repositories the Upstream serves; empty serves all.
	Repos []string
	// ForwardCredentials trusts a Hugging Face Upstream with client tokens;
	// nil derives it from the URL (true only for https://huggingface.co).
	ForwardCredentials *bool
}

type preparedMutation struct {
	next     *poolSnapshot
	workers  workerPlan
	resultID uint
}

type workerPlan struct {
	stop  []uint
	start []*Upstream
}

// validPeerName mirrors the configuration-side peer name grammar so a DB
// mutation cannot introduce a reference the config validator would reject.
func validPeerName(name string) bool {
	if name == "" || len(name) > 64 {
		return false
	}
	for index, char := range name {
		switch {
		case char >= 'a' && char <= 'z':
		case char >= '0' && char <= '9':
		case char == '-' && index > 0:
		default:
			return false
		}
	}
	return true
}

// validatePeerReference keeps an Admin mutation from binding an upstream to a
// peer name that cannot resolve at runtime.
func (r *Registry) validatePeerReference(via string) error {
	if via == "" {
		return nil
	}
	if _, ok := r.options().Peers.Resolve(via); !ok {
		return fmt.Errorf("%w: cascade peer %q is not configured", ErrInvalidUpstream, via)
	}
	return nil
}

func validateMutation(input MutationInput) (MutationInput, error) {
	input.Name = strings.TrimSpace(input.Name)
	input.URL = strings.TrimSpace(input.URL)
	input.Proxy = strings.TrimSpace(input.Proxy)
	input.Via = strings.TrimSpace(input.Via)
	if input.Name == "" || len(input.Name) > 128 || input.Priority <= 0 {
		return input, fmt.Errorf("%w: name and positive priority are required", ErrInvalidUpstream)
	}
	if err := config.ValidateUpstreamURL(input.URL); err != nil {
		return input, fmt.Errorf("%w: %v", ErrInvalidUpstream, err)
	}
	if input.Proxy != "" && !validHTTPURL(input.Proxy) {
		return input, fmt.Errorf("%w: invalid proxy", ErrInvalidUpstream)
	}
	if input.Via != "" && !validPeerName(input.Via) {
		return input, fmt.Errorf("%w: invalid cascade peer name", ErrInvalidUpstream)
	}
	if input.ProbeMode != "active" && input.ProbeMode != "passive" {
		return input, fmt.Errorf("%w: probe_mode must be active or passive", ErrInvalidUpstream)
	}
	interval, err := time.ParseDuration(input.ProbeInterval)
	if err != nil || interval <= 0 {
		return input, fmt.Errorf("%w: probe_interval must be a positive Go duration", ErrInvalidUpstream)
	}
	input.ProbeInterval = interval.String()
	if input.Repos, err = config.NormalizeUpstreamRepos(input.AdapterType, input.Repos); err != nil {
		return input, fmt.Errorf("%w: %v", ErrInvalidUpstream, err)
	}
	forward, err := config.ResolveForwardCredentials(input.AdapterType, input.URL, input.ForwardCredentials)
	if err != nil {
		return input, fmt.Errorf("%w: %v", ErrInvalidUpstream, err)
	}
	input.ForwardCredentials = &forward
	return input, nil
}

// forwardsCredentials is the validated effective trust of an input.
func (input MutationInput) forwardsCredentials() bool {
	return input.ForwardCredentials != nil && *input.ForwardCredentials
}

func warnMutationCredentialForwarding(input MutationInput) {
	if config.ForwardsCredentialsToThirdParty(input.AdapterType, input.URL, input.forwardsCredentials()) {
		zap.L().Warn("upstream now receives client tokens although it is not https://huggingface.co; whoever runs it sees every client's Hugging Face token",
			zap.String("ecosystem", input.AdapterType),
			zap.String("upstream", input.Name),
			zap.String("host", safeURLOrigin(input.URL)),
		)
	}
}

func (r *Registry) runTransaction(ctx context.Context, apply func(*gorm.DB) error) (err error) {
	tx := r.db.WithContext(ctx).Begin()
	if tx.Error != nil {
		return tx.Error
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback().Error
		}
	}()
	if err := apply(tx); err != nil {
		return err
	}
	if err := r.commit(tx); err != nil {
		return err
	}
	committed = true
	return nil
}

func (r *Registry) prepareAndCommit(ctx context.Context, ecosystem string, apply func(*gorm.DB) (uint, error)) (preparedMutation, error) {
	pool := r.pools[ecosystem]
	previous := pool.load()
	var prepared preparedMutation
	err := r.runTransaction(ctx, func(tx *gorm.DB) error {
		id, err := apply(tx)
		if err != nil {
			return err
		}
		var records []db.UpstreamRecord
		if err := tx.Where("adapter_type = ?", ecosystem).Order("priority, id").Find(&records).Error; err != nil {
			return err
		}
		next, err := buildPoolSnapshotWithOptions(records, previous, r.options())
		if err != nil {
			return err
		}
		prepared = preparedMutation{next: next, workers: planWorkers(previous, next), resultID: id}
		return nil
	})
	return prepared, err
}

func (r *Registry) Create(ctx context.Context, input MutationInput) (RuntimeUpstream, error) {
	lock := r.mutationLocks[input.AdapterType]
	if lock == nil {
		return RuntimeUpstream{}, ErrEcosystemNotActive
	}
	input, err := validateMutation(input)
	if err != nil {
		return RuntimeUpstream{}, err
	}
	if err := r.validatePeerReference(input.Via); err != nil {
		return RuntimeUpstream{}, err
	}
	lock.Lock()
	defer lock.Unlock()
	prepared, err := r.prepareAndCommit(ctx, input.AdapterType, func(tx *gorm.DB) (uint, error) {
		var count int64
		if err := tx.Model(&db.UpstreamRecord{}).Where("adapter_type = ? AND name = ?", input.AdapterType, input.Name).Count(&count).Error; err != nil {
			return 0, err
		}
		if count != 0 {
			return 0, ErrConflict
		}
		record := db.UpstreamRecord{
			AdapterType:        input.AdapterType,
			Name:               input.Name,
			URL:                input.URL,
			Proxy:              input.Proxy,
			Priority:           input.Priority,
			ProbeMode:          input.ProbeMode,
			ProbeInterval:      input.ProbeInterval,
			Via:                input.Via,
			Repos:              EncodeRepos(input.Repos),
			ForwardCredentials: input.forwardsCredentials(),
			Healthy:            true,
			SuccessRate:        1,
		}
		if err := tx.Create(&record).Error; err != nil {
			return 0, err
		}
		return record.ID, nil
	})
	if err != nil {
		return RuntimeUpstream{}, err
	}
	if err := r.publish(input.AdapterType, prepared); err != nil {
		return RuntimeUpstream{}, err
	}
	warnMutationCredentialForwarding(input)
	return r.Get(prepared.resultID)
}

func (r *Registry) Update(ctx context.Context, id uint, input MutationInput) (RuntimeUpstream, error) {
	var current db.UpstreamRecord
	if err := r.db.WithContext(ctx).First(&current, id).Error; errors.Is(err, gorm.ErrRecordNotFound) {
		return RuntimeUpstream{}, ErrNotFound
	} else if err != nil {
		return RuntimeUpstream{}, err
	}
	if input.AdapterType != current.AdapterType {
		return RuntimeUpstream{}, ErrImmutableEcosystem
	}
	lock := r.mutationLocks[current.AdapterType]
	if lock == nil {
		return RuntimeUpstream{}, ErrEcosystemNotActive
	}
	input, err := validateMutation(input)
	if err != nil {
		return RuntimeUpstream{}, err
	}
	if err := r.validatePeerReference(input.Via); err != nil {
		return RuntimeUpstream{}, err
	}
	lock.Lock()
	defer lock.Unlock()
	prepared, err := r.prepareAndCommit(ctx, current.AdapterType, func(tx *gorm.DB) (uint, error) {
		var record db.UpstreamRecord
		if err := tx.First(&record, id).Error; errors.Is(err, gorm.ErrRecordNotFound) {
			return 0, ErrNotFound
		} else if err != nil {
			return 0, err
		}
		var count int64
		if err := tx.Model(&db.UpstreamRecord{}).Where("adapter_type = ? AND name = ? AND id <> ?", current.AdapterType, input.Name, id).Count(&count).Error; err != nil {
			return 0, err
		}
		if count != 0 {
			return 0, ErrConflict
		}
		repos := EncodeRepos(input.Repos)
		// A built-in row stays managed while the operator only changes how
		// Depsilo reaches it (proxy, via, probes). Changing where it points
		// or what it is trusted with makes it an operator row.
		builtin := record.Builtin && record.Name == input.Name && record.URL == input.URL &&
			record.Priority == input.Priority && normalizedReposColumn(record.Repos) == repos &&
			record.ForwardCredentials == input.forwardsCredentials()
		if record.Name != input.Name {
			if err := tombstoneBuiltinName(tx, record.AdapterType, record.Name); err != nil {
				return 0, err
			}
		}
		err := tx.Model(&record).Updates(map[string]any{
			"name":                input.Name,
			"url":                 input.URL,
			"proxy":               input.Proxy,
			"priority":            input.Priority,
			"probe_mode":          input.ProbeMode,
			"probe_interval":      input.ProbeInterval,
			"via":                 input.Via,
			"repos":               repos,
			"forward_credentials": input.forwardsCredentials(),
			"builtin":             builtin,
		}).Error
		if err != nil {
			return 0, err
		}
		return id, nil
	})
	if err != nil {
		return RuntimeUpstream{}, err
	}
	if err := r.publish(current.AdapterType, prepared); err != nil {
		return RuntimeUpstream{}, err
	}
	if !current.ForwardCredentials || current.URL != input.URL {
		warnMutationCredentialForwarding(input)
	}
	return r.Get(id)
}

func (r *Registry) Delete(ctx context.Context, id uint) (RuntimeUpstream, error) {
	before, err := r.Get(id)
	if err != nil {
		return RuntimeUpstream{}, err
	}
	lock := r.mutationLocks[before.AdapterType]
	if lock == nil {
		return RuntimeUpstream{}, ErrEcosystemNotActive
	}
	lock.Lock()
	defer lock.Unlock()
	current, err := r.Get(id)
	if err != nil {
		return RuntimeUpstream{}, err
	}
	prepared, err := r.prepareAndCommit(ctx, current.AdapterType, func(tx *gorm.DB) (uint, error) {
		var record db.UpstreamRecord
		if err := tx.First(&record, id).Error; errors.Is(err, gorm.ErrRecordNotFound) {
			return 0, ErrNotFound
		} else if err != nil {
			return 0, err
		}
		var count int64
		if err := tx.Model(&db.UpstreamRecord{}).Where("adapter_type = ?", record.AdapterType).Count(&count).Error; err != nil {
			return 0, err
		}
		if count <= 1 {
			return 0, ErrLastUpstream
		}
		result := tx.Delete(&db.UpstreamRecord{}, id)
		if result.Error != nil {
			return 0, result.Error
		}
		if result.RowsAffected == 0 {
			return 0, ErrNotFound
		}
		if err := tombstoneBuiltinName(tx, record.AdapterType, record.Name); err != nil {
			return 0, err
		}
		return id, nil
	})
	if err != nil {
		return RuntimeUpstream{}, err
	}
	if err := r.publish(current.AdapterType, prepared); err != nil {
		return RuntimeUpstream{}, err
	}
	return current, nil
}

// tombstoneBuiltinName records that the operator removed the built-in that
// a row deleted or renamed held the name of, so that no later start or
// release adds it again until the operator restores the built-ins. A row
// with a built-in's name is that built-in, managed or detached by an edit
// (see insertBuiltinRows), so its name leaving the ecosystem removes the
// built-in whatever the row's builtin flag says. Any other name records
// nothing.
func tombstoneBuiltinName(tx *gorm.DB, ecosystemName, name string) error {
	if !slices.ContainsFunc(builtinDefaults(ecosystemName), func(builtIn ecosystem.DefaultUpstream) bool {
		return builtIn.Name == name
	}) {
		return nil
	}
	removed, err := loadBuiltinTombstones(tx)
	if err != nil {
		return err
	}
	removed[tombstone(ecosystemName, name)] = true
	return saveBuiltinTombstones(tx, removed)
}

// RestoreBuiltin re-adds the running release's built-in Upstreams that an
// ecosystem lacks, skipping names an operator row already uses, and clears
// the ecosystem's removed built-ins so later releases keep them current.
// It returns the ecosystem's Upstreams.
func (r *Registry) RestoreBuiltin(ctx context.Context, ecosystemName string) ([]RuntimeUpstream, error) {
	lock := r.mutationLocks[ecosystemName]
	if lock == nil {
		return nil, ErrEcosystemNotActive
	}
	if len(builtinDefaults(ecosystemName)) == 0 {
		return nil, fmt.Errorf("%w: %s has no built-in upstreams", ErrInvalidUpstream, ecosystemName)
	}
	lock.Lock()
	defer lock.Unlock()
	prepared, err := r.prepareAndCommit(ctx, ecosystemName, func(tx *gorm.DB) (uint, error) {
		removed, err := loadBuiltinTombstones(tx)
		if err != nil {
			return 0, err
		}
		for entry := range removed {
			if strings.HasPrefix(entry, ecosystemName+"/") {
				delete(removed, entry)
			}
		}
		if err := saveBuiltinTombstones(tx, removed); err != nil {
			return 0, err
		}
		_, err = insertBuiltinRows(tx, ecosystemName)
		return 0, err
	})
	if err != nil {
		return nil, err
	}
	if err := r.publish(ecosystemName, prepared); err != nil {
		return nil, err
	}
	out := make([]RuntimeUpstream, 0)
	for _, upstream := range r.List() {
		if upstream.AdapterType == ecosystemName {
			out = append(out, upstream)
		}
	}
	return out, nil
}

func (r *Registry) Check(ctx context.Context, id uint) (RuntimeUpstream, ProbeResult, error) {
	resource, err := r.Get(id)
	if err != nil {
		return RuntimeUpstream{}, ProbeResult{}, err
	}
	lock := r.mutationLocks[resource.AdapterType]
	if lock == nil {
		return RuntimeUpstream{}, ProbeResult{}, ErrEcosystemNotActive
	}
	lock.Lock()
	defer lock.Unlock()
	u, ok := r.pools[resource.AdapterType].Find(id)
	if !ok {
		return RuntimeUpstream{}, ProbeResult{}, ErrNotFound
	}
	result := probe(ctx, u)
	if err := persistCheckedProbe(r.db.WithContext(ctx), u, result); err != nil {
		return RuntimeUpstream{}, ProbeResult{}, err
	}
	updated, err := r.Get(id)
	return updated, result, err
}

func persistCheckedProbe(database *gorm.DB, u *Upstream, result ProbeResult) error {
	u.mu.Lock()
	defer u.mu.Unlock()

	next := u.health
	next.applyProbe(result)

	err := database.Transaction(func(tx *gorm.DB) error {
		if err := persistHealthSnapshot(tx, u, HealthSnapshot{
			Healthy:       next.healthy,
			AvgLatency:    next.avgLatency,
			SuccessRate:   next.successRate,
			LastCheckedAt: next.lastCheckedAt,
		}); err != nil {
			return err
		}
		return tx.Create(&db.UpstreamLatencyLog{
			UpstreamID: u.ID,
			Name:       u.Name,
			LatencyMs:  LatencyMilliseconds(result.Latency),
			Healthy:    result.Healthy,
			CreatedAt:  result.CheckedAt,
		}).Error
	})
	if err != nil {
		return err
	}
	u.health = next
	return nil
}

func planWorkers(previous, next *poolSnapshot) workerPlan {
	plan := workerPlan{}
	if previous != nil {
		for id, old := range previous.byID {
			current := next.byID[id]
			if current != old {
				plan.stop = append(plan.stop, id)
			}
		}
	}
	for id, current := range next.byID {
		var old *Upstream
		if previous != nil {
			old = previous.byID[id]
		}
		if current.ProbeMode == "active" && current != old {
			plan.start = append(plan.start, current)
		}
	}
	sort.Slice(plan.stop, func(i, j int) bool { return plan.stop[i] < plan.stop[j] })
	sort.Slice(plan.start, func(i, j int) bool { return plan.start[i].ID < plan.start[j].ID })
	return plan
}

// publish serializes snapshot and worker publication with Start and Close.
func (r *Registry) publish(ecosystem string, prepared preparedMutation) error {
	r.lifecycleMu.Lock()
	defer r.lifecycleMu.Unlock()

	r.pools[ecosystem].Replace(prepared.next)
	r.applyWorkerPlanLocked(prepared.workers)
	if err := r.verify(ecosystem); err == nil {
		return nil
	}
	if err := r.reloadEcosystemLocked(ecosystem); err != nil {
		zap.L().Error("upstream registry ecosystem degraded", zap.String("ecosystem", ecosystem), zap.Error(err))
		return fmt.Errorf("%w: %v", ErrReconcileFailed, err)
	}
	return nil
}

func (r *Registry) applyWorkerPlanLocked(plan workerPlan) {
	r.workersMu.Lock()
	stopped := make([]workerHandle, 0, len(plan.stop))
	for _, id := range plan.stop {
		if handle, ok := r.workers[id]; ok {
			handle.cancel()
			stopped = append(stopped, handle)
			delete(r.workers, id)
		}
	}
	r.workersMu.Unlock()
	for _, handle := range stopped {
		<-handle.done
	}
	r.workersMu.Lock()
	defer r.workersMu.Unlock()
	for _, current := range plan.start {
		r.startWorkerLocked(current)
	}
}

func snapshotMatches(snapshot *poolSnapshot, records []db.UpstreamRecord) bool {
	if snapshot == nil || len(snapshot.upstreams) != len(records) {
		return false
	}
	for i, record := range records {
		if !snapshot.upstreams[i].sameConfig(record) {
			return false
		}
	}
	return true
}

func (r *Registry) verify(ecosystem string) error {
	var records []db.UpstreamRecord
	if err := r.db.Where("adapter_type = ?", ecosystem).Order("priority, id").Find(&records).Error; err != nil {
		return err
	}
	if len(records) == 0 {
		return fmt.Errorf("active ecosystem %s has no upstreams", ecosystem)
	}
	if !snapshotMatches(r.pools[ecosystem].load(), records) {
		return fmt.Errorf("runtime snapshot differs from committed %s records", ecosystem)
	}
	return nil
}

func (r *Registry) reloadEcosystemLocked(ecosystem string) error {
	var records []db.UpstreamRecord
	if err := r.db.Where("adapter_type = ?", ecosystem).Order("priority, id").Find(&records).Error; err != nil {
		return err
	}
	if len(records) == 0 {
		return fmt.Errorf("active ecosystem %s has no upstreams", ecosystem)
	}
	pool := r.pools[ecosystem]
	previous := pool.load()
	next, err := buildPoolSnapshotWithOptions(records, previous, r.options())
	if err != nil {
		return err
	}
	workers := planWorkers(previous, next)
	pool.Replace(next)
	r.applyWorkerPlanLocked(workers)
	return r.verify(ecosystem)
}
