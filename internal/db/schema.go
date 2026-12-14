package db

import (
	_ "embed"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
)

// schemaSQL is the complete schema of a new database, one statement per line.
// It is frozen: a later model change adds a numbered migration instead of
// editing this file, so every database built from it stays comparable.
//
//go:embed schema.sql
var schemaSQL string

// baselineVersion and baselineName identify the schema baseline in the
// migration ledger. The baseline replaced migrations 1 through 19, and its
// number follows them: a binary from before the baseline reads version 20 as
// newer than it supports and refuses the database instead of applying its own
// migrations to it. A database created before the baseline has no baseline
// entry and is refused rather than upgraded. Development builds before 0.16.0
// recorded the same number as "baseline 2026-12" with other tables; the name
// tells their databases apart, so they are refused too.
const (
	baselineVersion = 20
	baselineName    = "baseline 0.16.0"
)

// OriginTrafficCoverageKey records when origin metering began, which is when
// the database was created. No recorded request predates it, so the upstream
// totals of a range that starts earlier are still complete.
const OriginTrafficCoverageKey = "origin_traffic_since"

// AccessLogArchiveFirstDateKey records the earliest UTC hour (RFC 3339) folded
// into the access log archive. Together with the oldest retained rollup hour,
// it bounds the period an all-time total covers.
const AccessLogArchiveFirstDateKey = "access_log_archive_first_date"

// AccessLogArchiveThroughDateKey records the latest cutoff (YYYY-MM-DD)
// applied to the archive: every day before it has been folded in. Rebuilding
// rollups from raw logs must start at this date, or archived days would be
// counted twice.
const AccessLogArchiveThroughDateKey = "access_log_archive_through_date"

// migrateBaseline creates every table and index of a new database and the two
// records a new instance starts with.
func migrateBaseline(database *gorm.DB) error {
	for _, statement := range strings.Split(strings.TrimSpace(schemaSQL), "\n") {
		if err := database.Exec(statement).Error; err != nil {
			return fmt.Errorf("create schema: %w", err)
		}
	}
	if err := database.Create(&ControlPlaneState{
		Key:   OriginTrafficCoverageKey,
		Value: time.Now().UTC().Format(time.RFC3339),
	}).Error; err != nil {
		return fmt.Errorf("record origin traffic coverage: %w", err)
	}
	return writeDependencyUsageRecord(database, dependencyUsageRecord{DependencyUsage: DependencyUsage{State: DependencyNeverUsed}})
}
