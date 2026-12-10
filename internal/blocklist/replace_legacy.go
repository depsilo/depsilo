package blocklist

import (
	"context"
	"fmt"
	"sort"
	"time"

	"gorm.io/gorm"

	"depsilo/internal/db"
)

// ReplaceEcosystem makes the stored rows of one ecosystem equal rows and
// returns how many rows the ecosystem now holds. The dataset is
// authoritative, so rows the archive no longer carries (retracted advisories)
// are deleted. Rows of one advisory and package are merged into one.
//
// Only the difference is written, in transactions of about replaceBatchRows
// changes: one transaction for a whole ecosystem (npm holds over 100,000 rows)
// would hold the write lock past busy_timeout and fail other writers. A lookup
// reads one package (Check), and a transaction carries every change of each
// package it covers, so a lookup sees a package entirely as it was before the
// sync or entirely as it is after. A failed batch leaves the packages before
// it updated and the rest as they were; the next sync applies what is left.
func (s *Store) ReplaceEcosystem(ctx context.Context, ecosystem string, rows []db.MaliciousPackage) (int64, error) {
	wanted := mergeRows(rows)
	stored := int64(len(wanted))
	changes, err := s.ecosystemChanges(ctx, ecosystem, wanted)
	if err != nil {
		return 0, err
	}
	for start := 0; start < len(changes); {
		end := nextBatchEnd(changes, start, s.replaceBatch)
		if err := s.applyChanges(ctx, changes[start:end]); err != nil {
			return 0, fmt.Errorf("apply %s blocklist changes: %w", ecosystem, err)
		}
		start = end
		if start == len(changes) {
			break
		}
		timer := time.NewTimer(s.replacePause)
		select {
		case <-ctx.Done():
			timer.Stop()
			return 0, ctx.Err()
		case <-timer.C:
		}
	}
	return stored, nil
}

// packageChanges is everything a sync changes for one package. Rows point at
// the dataset passed to ReplaceEcosystem, so the changes add no copy of it.
type packageChanges struct {
	pkg     string
	inserts []*db.MaliciousPackage
	updates []rowUpdate
	deletes []uint
}

func (c packageChanges) size() int { return len(c.inserts) + len(c.updates) + len(c.deletes) }

// ecosystemChanges compares the stored rows of the ecosystem with wanted and
// returns the changes per package, ordered by package name. It streams the
// stored rows, so memory holds wanted and the changes, not a second dataset.
func (s *Store) ecosystemChanges(ctx context.Context, ecosystem string, wanted map[rowKey]*db.MaliciousPackage) ([]packageChanges, error) {
	byPackage := make(map[string]*packageChanges)
	changesOf := func(pkg string) *packageChanges {
		changes := byPackage[pkg]
		if changes == nil {
			changes = &packageChanges{pkg: pkg}
			byPackage[pkg] = changes
		}
		return changes
	}
	pending := make(map[rowKey]bool, len(wanted))
	for key := range wanted {
		pending[key] = true
	}
	// One pass in storage order: paging by id under the ecosystem filter would
	// make SQLite sort the whole ecosystem again for every page.
	stored, err := s.db.WithContext(ctx).Model(&db.MaliciousPackage{}).
		Select("id", "source_id", "package", "versions", "aliases", "summary").
		Where("ecosystem = ?", ecosystem).Rows()
	if err != nil {
		return nil, fmt.Errorf("read stored %s blocklist rows: %w", ecosystem, err)
	}
	defer stored.Close()
	for stored.Next() {
		var row db.MaliciousPackage
		if err := stored.Scan(&row.ID, &row.SourceID, &row.Package, &row.Versions, &row.Aliases, &row.Summary); err != nil {
			return nil, fmt.Errorf("read stored %s blocklist row: %w", ecosystem, err)
		}
		key := rowKey{sourceID: row.SourceID, pkg: row.Package}
		want, ok := wanted[key]
		if !ok || !pending[key] {
			changes := changesOf(row.Package)
			changes.deletes = append(changes.deletes, row.ID)
			continue
		}
		delete(pending, key)
		if sameContent(row, *want) {
			continue
		}
		changes := changesOf(row.Package)
		changes.updates = append(changes.updates, rowUpdate{id: row.ID, row: want})
	}
	if err := stored.Err(); err != nil {
		return nil, fmt.Errorf("read stored %s blocklist rows: %w", ecosystem, err)
	}
	for key := range pending {
		changes := changesOf(key.pkg)
		changes.inserts = append(changes.inserts, wanted[key])
	}
	changes := make([]packageChanges, 0, len(byPackage))
	for _, packageChange := range byPackage {
		changes = append(changes, *packageChange)
	}
	sort.Slice(changes, func(i, j int) bool { return changes[i].pkg < changes[j].pkg })
	return changes, nil
}

// nextBatchEnd returns where the batch starting at start ends: packages are
// added while the batch stays within limit row changes, and a batch always
// holds at least one package.
func nextBatchEnd(changes []packageChanges, start, limit int) int {
	end, size := start, 0
	for end < len(changes) {
		next := changes[end].size()
		if size > 0 && size+next > limit {
			break
		}
		size += next
		end++
	}
	return end
}

// applyChanges writes the changes of a batch of packages in one transaction.
func (s *Store) applyChanges(ctx context.Context, batch []packageChanges) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var deletes []uint
		var inserts []db.MaliciousPackage
		for _, changes := range batch {
			deletes = append(deletes, changes.deletes...)
			for _, row := range changes.inserts {
				insert := *row
				insert.ID = 0
				inserts = append(inserts, insert)
			}
			for _, update := range changes.updates {
				if err := updateRow(tx, update); err != nil {
					return err
				}
			}
		}
		if len(deletes) > 0 {
			if err := tx.Where("id IN ?", deletes).Delete(&db.MaliciousPackage{}).Error; err != nil {
				return err
			}
		}
		if len(inserts) > 0 {
			return tx.CreateInBatches(inserts, 200).Error
		}
		return nil
	})
}
