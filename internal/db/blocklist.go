package db

import "time"

// Models for the known-malicious blocklist (DIRECTION Task 2). Domain
// helpers (Store, Syncer) live in internal/blocklist; only the GORM
// types live here, matching the quarantine convention.

// MaliciousPackage is one (advisory, ecosystem, package) row imported
// from the OSV malicious-packages dataset (MAL-* entries, which may
// carry GHSA aliases). Package
// names are stored in their ecosystem-normalized form (npm preserves legacy
// case identity; PyPI uses PEP 503) so request-time lookups are a single
// indexed equality.
type MaliciousPackage struct {
	ID        uint   `gorm:"primarykey" json:"id"`
	SourceID  string `gorm:"size:64;uniqueIndex:idx_mal_src_eco_pkg,priority:1" json:"source_id"` // e.g. MAL-2026-1234
	Ecosystem string `gorm:"size:32;uniqueIndex:idx_mal_src_eco_pkg,priority:2;index:idx_mal_eco_pkg,priority:1" json:"ecosystem"`
	Package   string `gorm:"size:256;uniqueIndex:idx_mal_src_eco_pkg,priority:3;index:idx_mal_eco_pkg,priority:2" json:"package"`

	// Versions is a JSON array of exact affected versions. Empty means
	// EVERY version is malicious — the dataset's overwhelmingly common
	// case (introduced: "0" with no fixed event).
	Versions string `gorm:"type:text" json:"versions"`

	Aliases string `gorm:"size:512" json:"aliases"` // comma-joined advisory aliases (GHSA-…)
	Summary string `gorm:"size:512" json:"summary"`
}

func (MaliciousPackage) TableName() string { return "malicious_package" }

// BlocklistFeed is one dataset ecosystem's sync state: activation, the
// change-feed validators and cursor, a resumable import of the archive's
// MAL- members, the last outcome and byte counters. A missing row is an
// ecosystem that was never activated.
type BlocklistFeed struct {
	Ecosystem string `gorm:"primaryKey;size:32"`
	// SourceKey is the hex SHA-256 of the normalized source URL, never the
	// URL itself, which may carry credentials. A different key means the
	// source changed: validators and the import restart, rows stay.
	SourceKey     string `gorm:"size:64"`
	ParserVersion int

	// ActivatedAt is the ecosystem's first use or an Admin sync; ImportedAt
	// is when its first import completed, from which on its data blocks.
	ActivatedAt *time.Time
	ImportedAt  *time.Time
	// DataAsOf is the cursor: every advisory change before it is applied.
	DataAsOf      *time.Time
	CheckedAt     *time.Time
	LastAttemptAt *time.Time
	NextCheckAt   *time.Time
	LastFullAt    *time.Time

	Failures   int
	LastError  string `gorm:"size:512"`
	ErrorKind  string `gorm:"size:32"`
	HTTPStatus int
	// Layout is full, archive_only (no change feed) or records_only (no
	// archive).
	Layout string `gorm:"size:16"`

	// FeedETag and FeedLastModified validate the change feed, or the archive
	// for an archive_only source. FeedNewestSeen is the newest Last-Modified
	// seen from this source: an older answer is a stale edge copy.
	// FeedReadBytes is how much of the feed the last head check needed.
	FeedETag         string `gorm:"column:feed_etag;size:128"`
	FeedLastModified *time.Time
	FeedNewestSeen   *time.Time
	FeedReadBytes    int64

	// Bulk* describe an import in progress: the archive version it streams,
	// the Last-Modified of the first version it used, the MAL- block
	// [BulkStart, BulkEnd), the next member's offset and the last member
	// applied. BulkForce re-applies equal versions (a parser change).
	// BlockBytes is the size of the last located block.
	BulkState     string `gorm:"size:16"`
	BulkETag      string `gorm:"column:bulk_etag;size:128"`
	BulkVersionAt *time.Time
	BulkStart     int64
	BulkEnd       int64
	BulkOffset    int64
	BulkLastName  string `gorm:"size:96"`
	BulkForce     bool
	BlockBytes    int64

	// RecordBytes is the moving average size of one advisory record.
	RecordBytes   int64
	HeldDeletions int64
	BytesLastRun  int64
	BytesTotal    int64
}

func (BlocklistFeed) TableName() string { return "blocklist_feed" }

// BlocklistAdvisory is the ledger: the version of each MAL advisory of an
// ecosystem that the rows reflect, including advisories that yield no row.
// It never records a version that was not applied.
type BlocklistAdvisory struct {
	Ecosystem string `gorm:"primaryKey;size:32"`
	SourceID  string `gorm:"primaryKey;size:64"`
	// Modified is the advisory's modified time in Unix nanoseconds.
	Modified int64
	// Outcome is imported, withdrawn, unmatched or invalid.
	Outcome  string `gorm:"size:16"`
	RowCount int
}

func (BlocklistAdvisory) TableName() string { return "blocklist_advisory" }

// MalwareOverride is an operator's explicit, audited exemption for a
// false positive. Unlike quarantine's permanent ApprovedVersion, an
// override EXPIRES 24h after creation and cannot be extended — only
// re-created (each re-creation is a fresh audited decision). Malware
// exemptions are emergency valves, not standing configuration.
type MalwareOverride struct {
	ID        uint   `gorm:"primarykey" json:"id"`
	Ecosystem string `gorm:"size:32;index:idx_override_eco_pkg,priority:1" json:"ecosystem"`
	Package   string `gorm:"size:256;index:idx_override_eco_pkg,priority:2" json:"package"`

	// Version empty means the override covers every version of the
	// package (matching the dataset's all-versions advisories).
	Version string `gorm:"size:128" json:"version"`

	Reason    string    `gorm:"size:512" json:"reason"` // mandatory at the handler layer
	ActorID   uint      `gorm:"index" json:"actor_id"`
	CreatedAt time.Time `json:"created_at"`
	ExpiresAt time.Time `gorm:"index" json:"expires_at"`
}

func (MalwareOverride) TableName() string { return "malware_override" }

// BlocklistSyncState is a single-row record of the last sync run,
// powering the admin status card. Ecosystems sync independently: a run
// with any failed ecosystem updates LastSyncAt/LastError but leaves
// LastSuccessAt untouched, and each failed ecosystem keeps its imported
// rows. Each ecosystem's own outcome lives in control_plane_state under
// blocklist_ecosystem_sync.
type BlocklistSyncState struct {
	ID            uint       `gorm:"primarykey" json:"id"` // always 1
	LastSyncAt    *time.Time `json:"last_sync_at"`
	LastSuccessAt *time.Time `json:"last_success_at"`
	LastError     string     `gorm:"size:512" json:"last_error"`
	EntryCount    int64      `json:"entry_count"`
	DurationMs    int64      `json:"duration_ms"`
}

func (BlocklistSyncState) TableName() string { return "blocklist_sync_state" }
