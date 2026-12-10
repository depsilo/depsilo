package blocklist

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"depsilo/internal/db"
)

const (
	// replaceBatchRows bounds the row changes one ApplyAdvisories
	// transaction carries. An advisory's changes are never split, so a
	// transaction can exceed it by one advisory's rows.
	replaceBatchRows = 500
	// replaceBatchPause leaves the write lock free between transactions, so
	// writers queued in busy_timeout get it while a large import runs.
	replaceBatchPause = 20 * time.Millisecond
	// ledgerBatch bounds the advisory IDs of one IN query or deletion.
	ledgerBatch = 500
)

// rowKey identifies a row within an ecosystem, as the unique index does.
type rowKey struct{ sourceID, pkg string }

// rowUpdate rewrites the stored row id with the content of row.
type rowUpdate struct {
	id  uint
	row *db.MaliciousPackage
}

// applyOptions control ApplyAdvisories.
type applyOptions struct {
	// Force also applies an advisory whose version equals the ledger's, so a
	// parser change re-derives the rows of every advisory it sees again.
	Force bool
	// State, when set, is saved in the last transaction, so a resume point
	// commits together with the rows and ledger entries it covers.
	State *db.BlocklistFeed
}

// ApplyAdvisories makes the rows and the ledger entry of each advisory match
// it when it is newer than the version the ledger records, and returns how
// many advisories it applied. Versions never move backwards: an advisory at
// or below the ledger's version (a stale edge copy, or a revert) changes
// nothing, unless Force allows the equal version again.
//
// Only differences are written, in transactions of about replaceBatchRows row
// changes that each carry whole advisories together with their ledger
// entries, so a lookup sees an advisory entirely as it was or entirely as it
// is, and an interrupted run repeats at most the transaction it was in. The
// transactions pause between each other for other writers.
func (s *Store) ApplyAdvisories(ctx context.Context, ecosystem string, advisories []advisory, opts applyOptions) (int, error) {
	chunks := advisoryChunks(advisories, s.replaceBatch)
	if len(chunks) == 0 {
		if opts.State == nil {
			return 0, nil
		}
		return 0, s.SaveFeedState(ctx, *opts.State)
	}
	applied := 0
	for index, chunk := range chunks {
		if index > 0 {
			if err := sleepContext(ctx, s.replacePause); err != nil {
				return applied, err
			}
		}
		var state *db.BlocklistFeed
		if index == len(chunks)-1 {
			state = opts.State
		}
		n, err := s.applyChunk(ctx, ecosystem, chunk, opts.Force, state)
		if err != nil {
			return applied, fmt.Errorf("apply %s advisories: %w", ecosystem, err)
		}
		applied += n
	}
	return applied, nil
}

// advisoryChunks splits advisories into runs of about limit row changes (an
// advisory counts its rows and its ledger entry), never splitting one.
func advisoryChunks(advisories []advisory, limit int) [][]advisory {
	var chunks [][]advisory
	start, size := 0, 0
	for index := range advisories {
		next := len(advisories[index].Rows) + 1
		if index > start && size+next > limit {
			chunks = append(chunks, advisories[start:index])
			start, size = index, 0
		}
		size += next
	}
	if start < len(advisories) {
		chunks = append(chunks, advisories[start:])
	}
	return chunks
}

// applyChunk applies one run of advisories in one transaction.
func (s *Store) applyChunk(ctx context.Context, ecosystem string, chunk []advisory, force bool, state *db.BlocklistFeed) (int, error) {
	applied := 0
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		applied = 0
		ids := make([]string, 0, len(chunk))
		for index := range chunk {
			ids = append(ids, chunk[index].ID)
		}
		versions, err := ledgerVersions(tx, ecosystem, ids)
		if err != nil {
			return err
		}
		wanted := make(map[string]*advisory, len(chunk))
		order := make([]string, 0, len(chunk))
		for index := range chunk {
			candidate := &chunk[index]
			version := candidate.Modified.UnixNano()
			if current, known := versions[candidate.ID]; known && (version < current || version == current && !force) {
				continue
			}
			if _, seen := wanted[candidate.ID]; !seen {
				order = append(order, candidate.ID)
			}
			wanted[candidate.ID] = candidate
			versions[candidate.ID] = version
		}
		if len(order) > 0 {
			if err := writeAdvisories(tx, ecosystem, order, wanted); err != nil {
				return err
			}
		}
		applied = len(order)
		return saveFeedState(tx, state)
	})
	return applied, err
}

// writeAdvisories writes the rows and ledger entries of the advisories named
// by order.
func writeAdvisories(tx *gorm.DB, ecosystem string, order []string, wanted map[string]*advisory) error {
	stored := make(map[string][]db.MaliciousPackage, len(order))
	for start := 0; start < len(order); start += ledgerBatch {
		var page []db.MaliciousPackage
		if err := tx.Select("id", "source_id", "package", "versions", "aliases", "summary").
			Where("ecosystem = ? AND source_id IN ?", ecosystem, order[start:min(start+ledgerBatch, len(order))]).
			Find(&page).Error; err != nil {
			return fmt.Errorf("read stored rows: %w", err)
		}
		for _, row := range page {
			stored[row.SourceID] = append(stored[row.SourceID], row)
		}
	}
	var deletes []uint
	var inserts []db.MaliciousPackage
	var updates []rowUpdate
	ledger := make([]db.BlocklistAdvisory, 0, len(order))
	for _, id := range order {
		adv := wanted[id]
		rows := make([]db.MaliciousPackage, len(adv.Rows))
		for index, row := range adv.Rows {
			row.ID, row.SourceID, row.Ecosystem = 0, id, ecosystem
			rows[index] = row
		}
		merged := mergeRows(rows)
		pending := make(map[rowKey]bool, len(merged))
		for key := range merged {
			pending[key] = true
		}
		for _, row := range stored[id] {
			key := rowKey{sourceID: row.SourceID, pkg: row.Package}
			want, ok := merged[key]
			if !ok {
				deletes = append(deletes, row.ID)
				continue
			}
			delete(pending, key)
			if !sameContent(row, *want) {
				updates = append(updates, rowUpdate{id: row.ID, row: want})
			}
		}
		for key := range pending {
			inserts = append(inserts, *merged[key])
		}
		ledger = append(ledger, db.BlocklistAdvisory{
			Ecosystem: ecosystem, SourceID: id, Modified: adv.Modified.UnixNano(),
			Outcome: adv.Outcome, RowCount: len(merged),
		})
	}
	if len(deletes) > 0 {
		if err := tx.Where("id IN ?", deletes).Delete(&db.MaliciousPackage{}).Error; err != nil {
			return fmt.Errorf("delete rows: %w", err)
		}
	}
	for _, update := range updates {
		if err := updateRow(tx, update); err != nil {
			return fmt.Errorf("update row: %w", err)
		}
	}
	if len(inserts) > 0 {
		if err := tx.CreateInBatches(inserts, 200).Error; err != nil {
			return fmt.Errorf("insert rows: %w", err)
		}
	}
	if err := tx.Clauses(clause.OnConflict{UpdateAll: true}).CreateInBatches(ledger, 200).Error; err != nil {
		return fmt.Errorf("record advisory versions: %w", err)
	}
	return nil
}

// updateRow rewrites the content of one stored row.
func updateRow(tx *gorm.DB, update rowUpdate) error {
	return tx.Model(&db.MaliciousPackage{}).Where("id = ?", update.id).Updates(map[string]any{
		"versions": update.row.Versions,
		"aliases":  update.row.Aliases,
		"summary":  update.row.Summary,
	}).Error
}

// DeleteAdvisories removes the rows and ledger entries of advisories that
// left the dataset, together and in transactions of at most ledgerBatch
// advisories.
func (s *Store) DeleteAdvisories(ctx context.Context, ecosystem string, ids []string) error {
	for start := 0; start < len(ids); start += ledgerBatch {
		if start > 0 {
			if err := sleepContext(ctx, s.replacePause); err != nil {
				return err
			}
		}
		batch := ids[start:min(start+ledgerBatch, len(ids))]
		if err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			if err := tx.Where("ecosystem = ? AND source_id IN ?", ecosystem, batch).Delete(&db.MaliciousPackage{}).Error; err != nil {
				return err
			}
			return tx.Where("ecosystem = ? AND source_id IN ?", ecosystem, batch).Delete(&db.BlocklistAdvisory{}).Error
		}); err != nil {
			return fmt.Errorf("delete %s advisories: %w", ecosystem, err)
		}
	}
	return nil
}

// mergeRows keys rows by advisory and package. One advisory can list the same
// package twice; its version lists are joined so both stay blocked. Merging
// works on a copy, so rows are left as they were.
func mergeRows(rows []db.MaliciousPackage) map[rowKey]*db.MaliciousPackage {
	merged := make(map[rowKey]*db.MaliciousPackage, len(rows))
	copied := make(map[rowKey]bool)
	for index := range rows {
		row := &rows[index]
		key := rowKey{sourceID: row.SourceID, pkg: row.Package}
		existing, ok := merged[key]
		if !ok {
			merged[key] = row
			continue
		}
		if !copied[key] {
			duplicate := *existing
			existing = &duplicate
			merged[key] = existing
			copied[key] = true
		}
		existing.Versions = unionVersions(existing.Versions, row.Versions)
	}
	return merged
}

// unionVersions joins two affected-version lists. An empty list means every
// version, and so does a list that is not valid JSON (as Check reads it).
func unionVersions(first, second string) string {
	if allVersions(first) || allVersions(second) {
		return ""
	}
	var a, b []string
	if json.Unmarshal([]byte(first), &a) != nil || json.Unmarshal([]byte(second), &b) != nil {
		return ""
	}
	seen := make(map[string]bool, len(a)+len(b))
	union := make([]string, 0, len(a)+len(b))
	for _, version := range append(a, b...) {
		if !seen[version] {
			seen[version] = true
			union = append(union, version)
		}
	}
	encoded, err := json.Marshal(union)
	if err != nil {
		return ""
	}
	return string(encoded)
}

func allVersions(versions string) bool { return versions == "" || versions == "[]" }

// sameContent reports whether a stored row already says what want says. The
// advisory's modified time lives in the ledger, so a re-stamp that changes
// nothing else rewrites no row.
func sameContent(stored, want db.MaliciousPackage) bool {
	return stored.Versions == want.Versions && stored.Aliases == want.Aliases &&
		stored.Summary == want.Summary
}

// sleepContext waits for d or until ctx ends.
func sleepContext(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}
