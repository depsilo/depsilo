package blocklist

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"depsilo/internal/db"
	"depsilo/internal/packagepolicy"
)

// Store owns the blocklist tables: malicious_package (the request-time
// index), malware_override, blocklist_feed (each ecosystem's sync state) and
// blocklist_advisory (the ledger of applied advisory versions). Safe for
// concurrent use, except that writes of one ecosystem's advisories must not
// overlap; the Syncer works on one ecosystem at a time.
type Store struct {
	db  *gorm.DB
	now func() time.Time // injectable for tests
	// replaceBatch and replacePause pace ApplyAdvisories and
	// DeleteAdvisories.
	replaceBatch int
	replacePause time.Duration
}

func NewStore(database *gorm.DB) *Store {
	return &Store{
		db:           database,
		now:          func() time.Time { return time.Now().UTC() },
		replaceBatch: replaceBatchRows,
		replacePause: replaceBatchPause,
	}
}

// Match describes why a version was flagged. Returned to the checker
// so the 451 body and the audit event can cite the advisory.
type Match struct {
	SourceID string
	Summary  string
}

// Check reports whether (ecosystem, pkg, version) is known-malicious
// and whether an unexpired operator override exempts it. The package
// name is normalized internally — callers pass the raw request name.
//
// Errors are returned (not swallowed) so the checker can decide the
// degrade posture: a DB hiccup must not silently disable malware
// blocking without at least a warning log.
func (s *Store) Check(ctx context.Context, ecosystem, pkg, version string) (*Match, bool, error) {
	ecosystem = CanonicalEcosystem(ecosystem)
	name, err := normalizeNameStrict(ecosystem, pkg)
	if err != nil {
		return nil, false, fmt.Errorf("normalize blocklist package identity: %w", err)
	}

	var rows []db.MaliciousPackage
	if err := s.db.WithContext(ctx).
		Where("ecosystem = ? AND package = ?", ecosystem, name).
		Find(&rows).Error; err != nil {
		return nil, false, fmt.Errorf("blocklist query: %w", err)
	}
	if len(rows) == 0 {
		return nil, false, nil
	}

	match, err := matchVersion(rows, ecosystem, version)
	if err != nil {
		return nil, false, err
	}
	if match == nil {
		return nil, false, nil
	}

	overridden, err := s.hasOverride(ctx, ecosystem, name, version)
	if err != nil {
		// The match stands; the override state is what failed. Report
		// the error alongside the match so the checker can log it and
		// fail toward blocking (the safe direction for malware).
		return match, false, fmt.Errorf("override query: %w", err)
	}
	return match, overridden, nil
}

// matchVersion finds the first advisory row covering the exact
// version. An empty Versions list means the advisory covers every
// version of the package.
func matchVersion(rows []db.MaliciousPackage, ecosystem, version string) (*Match, error) {
	// All-version advisories do not need a parseable request version. Preserve
	// the existing fail-safe treatment of corrupt JSON as all-version data.
	for i := range rows {
		r := &rows[i]
		if r.Versions == "" || r.Versions == "[]" {
			return &Match{SourceID: r.SourceID, Summary: r.Summary}, nil
		}
		var versions []string
		if err := json.Unmarshal([]byte(r.Versions), &versions); err != nil {
			return &Match{SourceID: r.SourceID, Summary: r.Summary}, nil
		}
	}

	dialect, err := packagepolicy.DialectFor(ecosystem)
	if err != nil {
		return nil, fmt.Errorf("blocklist version dialect: %w", err)
	}
	requestVersion, err := normalizeVersionStrict(ecosystem, version)
	if err != nil {
		return nil, fmt.Errorf("normalize requested %s version %q: %w", ecosystem, version, err)
	}
	var firstIntegrityError error
	for i := range rows {
		r := &rows[i]
		var versions []string
		if err := json.Unmarshal([]byte(r.Versions), &versions); err != nil {
			continue // handled as all-version in the first pass
		}
		for _, advisoryVersion := range versions {
			canonical, err := normalizeVersionStrict(ecosystem, advisoryVersion)
			if err != nil {
				if firstIntegrityError == nil {
					firstIntegrityError = fmt.Errorf("blocklist row %d has invalid %s version %q: %w", r.ID, ecosystem, advisoryVersion, err)
				}
				continue
			}
			equal, err := dialect.CompareVersions(canonical, requestVersion)
			if err != nil {
				if firstIntegrityError == nil {
					firstIntegrityError = fmt.Errorf("compare blocklist row %d version: %w", r.ID, err)
				}
				continue
			}
			if equal == 0 {
				return &Match{SourceID: r.SourceID, Summary: r.Summary}, nil
			}
		}
	}
	return nil, firstIntegrityError
}

// hasOverride reports an unexpired override for the exact version or
// a package-wide (Version == "") one.
func (s *Store) hasOverride(ctx context.Context, ecosystem, name, version string) (bool, error) {
	var overrides []db.MalwareOverride
	if err := s.db.WithContext(ctx).
		Where("ecosystem = ? AND package = ? AND expires_at > ?", ecosystem, name, s.now()).
		Find(&overrides).Error; err != nil {
		return false, err
	}
	requestVersion, err := normalizeVersionStrict(ecosystem, version)
	if err != nil {
		return false, err
	}
	dialect, err := packagepolicy.DialectFor(ecosystem)
	if err != nil {
		return false, err
	}
	for index := range overrides {
		if overrides[index].Version == "" {
			return true, nil
		}
		overrideVersion, err := normalizeVersionStrict(ecosystem, overrides[index].Version)
		if err != nil {
			return false, fmt.Errorf("invalid override %d version: %w", overrides[index].ID, err)
		}
		comparison, err := dialect.CompareVersions(overrideVersion, requestVersion)
		if err != nil {
			return false, err
		}
		if comparison == 0 {
			return true, nil
		}
	}
	return false, nil
}

// CreateOverride records an audited exemption expiring OverrideTTL
// from now. Reason is validated at the handler layer; the store only
// guards against the empty string so programmatic misuse is loud.
func (s *Store) CreateOverride(ctx context.Context, ecosystem, pkg, version, reason string, actorID uint) (*db.MalwareOverride, error) {
	if reason == "" {
		return nil, errors.New("blocklist: override reason is mandatory")
	}
	ecosystem = CanonicalEcosystem(ecosystem)
	name, err := normalizeNameStrict(ecosystem, pkg)
	if err != nil {
		return nil, fmt.Errorf("normalize override package identity: %w", err)
	}
	normalizedVersion, err := normalizeVersionStrict(ecosystem, version)
	if err != nil {
		return nil, fmt.Errorf("normalize override version identity: %w", err)
	}
	ov := &db.MalwareOverride{
		Ecosystem: ecosystem,
		Package:   name,
		Version:   normalizedVersion,
		Reason:    reason,
		ActorID:   actorID,
		ExpiresAt: s.now().Add(OverrideTTL),
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(ov).Error; err != nil {
			return err
		}
		return tx.Create(&db.QuarantineEvent{
			Ecosystem: ecosystem,
			Package:   ov.Package,
			Version:   ov.Version,
			Action:    ActionOverrideCreated,
			Reason:    reason,
			ActorID:   actorID,
		}).Error
	})
	if err != nil {
		return nil, err
	}
	return ov, nil
}

// RevokeOverride deletes an override and records the audit event in
// the same transaction.
func (s *Store) RevokeOverride(ctx context.Context, id uint, reason string, actorID uint) error {
	if reason == "" {
		return errors.New("blocklist: revoke reason is mandatory")
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var ov db.MalwareOverride
		if err := tx.First(&ov, id).Error; err != nil {
			return err
		}
		if err := tx.Delete(&ov).Error; err != nil {
			return err
		}
		return tx.Create(&db.QuarantineEvent{
			Ecosystem: ov.Ecosystem,
			Package:   ov.Package,
			Version:   ov.Version,
			Action:    ActionOverrideRevoked,
			Reason:    reason,
			ActorID:   actorID,
		}).Error
	})
}

// ListOverrides returns every override, including recently expired
// ones (the UI shows them greyed-out so operators see what just
// lapsed); rows older than 7 days past expiry are pruned inline.
func (s *Store) ListOverrides(ctx context.Context) ([]db.MalwareOverride, error) {
	cutoff := s.now().Add(-7 * 24 * time.Hour)
	if err := s.db.WithContext(ctx).
		Where("expires_at < ?", cutoff).
		Delete(&db.MalwareOverride{}).Error; err != nil {
		return nil, err
	}
	var out []db.MalwareOverride
	err := s.db.WithContext(ctx).Order("expires_at DESC").Find(&out).Error
	return out, err
}

// HasEntries reports whether any advisory rows exist for the package —
// the admin API uses it to warn when an override can never match.
func (s *Store) HasEntries(ctx context.Context, ecosystem, pkg string) (bool, error) {
	ecosystem = CanonicalEcosystem(ecosystem)
	name, err := normalizeNameStrict(ecosystem, pkg)
	if err != nil {
		return false, err
	}
	var n int64
	err = s.db.WithContext(ctx).Model(&db.MaliciousPackage{}).
		Where("ecosystem = ? AND package = ?", ecosystem, name).
		Count(&n).Error
	return n > 0, err
}

// EntryCounts returns the row count per ecosystem for the status API.
func (s *Store) EntryCounts(ctx context.Context) (map[string]int64, int64, error) {
	type row struct {
		Ecosystem string
		N         int64
	}
	var rows []row
	if err := s.db.WithContext(ctx).Model(&db.MaliciousPackage{}).
		Select("ecosystem, COUNT(*) AS n").Group("ecosystem").Scan(&rows).Error; err != nil {
		return nil, 0, err
	}
	out := make(map[string]int64, len(rows))
	var total int64
	for _, r := range rows {
		out[r.Ecosystem] = r.N
		total += r.N
	}
	return out, total, nil
}

// AdvisoryCounts returns, per ecosystem, how many advisories hold at least
// one row.
func (s *Store) AdvisoryCounts(ctx context.Context) (map[string]int64, error) {
	type row struct {
		Ecosystem string
		N         int64
	}
	var rows []row
	if err := s.db.WithContext(ctx).Model(&db.BlocklistAdvisory{}).
		Select("ecosystem, COUNT(*) AS n").Where("row_count > 0").Group("ecosystem").Scan(&rows).Error; err != nil {
		return nil, err
	}
	out := make(map[string]int64, len(rows))
	for _, r := range rows {
		out[r.Ecosystem] = r.N
	}
	return out, nil
}

// FeedStates returns the sync state of every ecosystem that has one, by
// ecosystem.
func (s *Store) FeedStates(ctx context.Context) (map[string]db.BlocklistFeed, error) {
	var rows []db.BlocklistFeed
	if err := s.db.WithContext(ctx).Find(&rows).Error; err != nil {
		return nil, fmt.Errorf("read blocklist feed state: %w", err)
	}
	out := make(map[string]db.BlocklistFeed, len(rows))
	for _, row := range rows {
		out[row.Ecosystem] = row
	}
	return out, nil
}

// SaveFeedState writes one ecosystem's sync state.
func (s *Store) SaveFeedState(ctx context.Context, state db.BlocklistFeed) error {
	return saveFeedState(s.db.WithContext(ctx), &state)
}

// saveFeedState upserts state in tx; a nil state writes nothing.
func saveFeedState(tx *gorm.DB, state *db.BlocklistFeed) error {
	if state == nil {
		return nil
	}
	row := *state
	if err := tx.Clauses(clause.OnConflict{UpdateAll: true}).Create(&row).Error; err != nil {
		return fmt.Errorf("record %s blocklist feed state: %w", row.Ecosystem, err)
	}
	return nil
}

// ledgerVersions returns the recorded version (Unix nanoseconds) of each of
// ids that the ledger holds, reading at most ledgerBatch IDs per query.
func ledgerVersions(tx *gorm.DB, ecosystem string, ids []string) (map[string]int64, error) {
	versions := make(map[string]int64, len(ids))
	for start := 0; start < len(ids); start += ledgerBatch {
		var page []db.BlocklistAdvisory
		if err := tx.Model(&db.BlocklistAdvisory{}).Select("source_id", "modified").
			Where("ecosystem = ? AND source_id IN ?", ecosystem, ids[start:min(start+ledgerBatch, len(ids))]).
			Find(&page).Error; err != nil {
			return nil, fmt.Errorf("read %s advisory versions: %w", ecosystem, err)
		}
		for _, entry := range page {
			versions[entry.SourceID] = entry.Modified
		}
	}
	return versions, nil
}

// LedgerVersions is ledgerVersions in a read-only transaction.
func (s *Store) LedgerVersions(ctx context.Context, ecosystem string, ids []string) (map[string]int64, error) {
	var versions map[string]int64
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		versions, err = ledgerVersions(tx, ecosystem, ids)
		return err
	}, db.ReadOnlyTx())
	return versions, err
}

// LedgerIDs streams every advisory the ledger holds for ecosystem, with its
// row count, in one read-only transaction. fn must not use the database: an
// in-memory database has a single connection, which the read holds.
func (s *Store) LedgerIDs(ctx context.Context, ecosystem string, fn func(id string, rows int) error) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		rows, err := tx.Model(&db.BlocklistAdvisory{}).Select("source_id", "row_count").
			Where("ecosystem = ?", ecosystem).Rows()
		if err != nil {
			return fmt.Errorf("read %s advisories: %w", ecosystem, err)
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			var count int
			if err := rows.Scan(&id, &count); err != nil {
				return fmt.Errorf("read %s advisory: %w", ecosystem, err)
			}
			if err := fn(id, count); err != nil {
				return err
			}
		}
		return rows.Err()
	}, db.ReadOnlyTx())
}

// SyncState returns the singleton status row (zero value when the
// first sync hasn't happened yet).
func (s *Store) SyncState(ctx context.Context) (db.BlocklistSyncState, error) {
	var st db.BlocklistSyncState
	err := s.db.WithContext(ctx).First(&st, 1).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return db.BlocklistSyncState{ID: 1}, nil
	}
	return st, err
}

// ecosystemSyncKey names the control-plane row holding each ecosystem's own
// sync outcome as JSON, alongside the run-level blocklist_sync_state row.
const ecosystemSyncKey = "blocklist_ecosystem_sync"

// EcosystemSync is one ecosystem's own sync outcome. A failed attempt
// records LastError and keeps LastSuccessAt, because that ecosystem keeps
// blocking on the data it last imported.
type EcosystemSync struct {
	LastSuccessAt *time.Time `json:"last_success_at,omitempty"`
	LastError     string     `json:"last_error,omitempty"`
}

// EcosystemSyncStates returns every covered ecosystem's sync outcome.
func (s *Store) EcosystemSyncStates(ctx context.Context) (map[string]EcosystemSync, error) {
	return ecosystemSyncStates(s.db.WithContext(ctx))
}

// ecosystemSyncStates reads the per-ecosystem record. An ecosystem missing
// from it has never been attempted and reports the zero value: never synced.
func ecosystemSyncStates(tx *gorm.DB) (map[string]EcosystemSync, error) {
	var rows []db.ControlPlaneState
	if err := tx.Where("key = ?", ecosystemSyncKey).Limit(1).Find(&rows).Error; err != nil {
		return nil, fmt.Errorf("read blocklist ecosystem sync state: %w", err)
	}
	recorded := make(map[string]EcosystemSync)
	if len(rows) > 0 {
		if err := json.Unmarshal([]byte(rows[0].Value), &recorded); err != nil {
			return nil, fmt.Errorf("decode blocklist ecosystem sync state: %w", err)
		}
	}
	out := make(map[string]EcosystemSync, len(SyncedEcosystems()))
	for eco, state := range recorded {
		out[eco] = state
	}
	for _, eco := range SyncedEcosystems() {
		if _, ok := out[eco]; !ok {
			out[eco] = EcosystemSync{}
		}
	}
	return out, nil
}

// RecordSync persists the outcome of a sync run. Each ecosystem's own
// state is updated from the result. The run-level row keeps its original
// meaning for existing readers: LastSyncAt is the attempt, LastError is
// empty only when every ecosystem refreshed (otherwise it names each failed
// ecosystem), and LastSuccessAt/EntryCount move only when every covered
// ecosystem refreshed in the same run, so they never claim a fresher
// dataset than the stalest ecosystem holds.
func (s *Store) RecordSync(ctx context.Context, result SyncResult, took time.Duration) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var st db.BlocklistSyncState
		if err := tx.Limit(1).Find(&st, 1).Error; err != nil {
			return err
		}
		perEcosystem, err := ecosystemSyncStates(tx)
		if err != nil {
			return err
		}
		now := s.now()
		for eco := range result.Refreshed {
			perEcosystem[eco] = EcosystemSync{LastSuccessAt: &now}
		}
		for eco, failure := range result.Failed {
			state := perEcosystem[eco]
			state.LastError = failure.Error()
			perEcosystem[eco] = state
		}
		encoded, err := json.Marshal(perEcosystem)
		if err != nil {
			return err
		}
		if err := tx.Save(&db.ControlPlaneState{Key: ecosystemSyncKey, Value: string(encoded)}).Error; err != nil {
			return fmt.Errorf("record blocklist ecosystem sync state: %w", err)
		}

		st.ID = 1
		st.LastSyncAt = &now
		st.DurationMs = took.Milliseconds()
		if len(result.Failed) > 0 {
			failures := make([]string, 0, len(result.Failed))
			for _, eco := range sortedKeys(result.Failed) {
				failures = append(failures, eco+": "+result.Failed[eco].Error())
			}
			st.LastError = strings.Join(failures, "; ")
		} else {
			st.LastError = ""
			st.LastSuccessAt = &now
			st.EntryCount = result.Imported()
		}
		return tx.Save(&st).Error
	})
}
