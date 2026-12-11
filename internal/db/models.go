package db

import "time"

const (
	CacheKindMetadata = "metadata"
	CacheKindArtifact = "artifact"
)

// CacheEntry is one stored representation. ContentSHA256 is the SHA-256
// computed while the object was written and checked again each time it is
// served. ExpiresAt is when a revalidated entry must next be validated; NULL
// means it never expires. packagekey.Classify decides freshness when the row
// is read, so an immutable key ignores any stored ExpiresAt. SourceID names
// the Upstream source a copy was prepared for when the copy depends on it,
// such as an npm packument whose tarball references name that source; its
// ETag and LastModified are then sent to that source only.
type CacheEntry struct {
	ID              uint       `gorm:"primarykey" json:"id"`
	Key             string     `gorm:"uniqueIndex;size:512" json:"key"`
	AdapterType     string     `gorm:"size:16;index" json:"adapter_type"`
	CacheKind       string     `gorm:"size:16;index" json:"cache_kind"` // CacheKindMetadata | CacheKindArtifact
	PackageName     string     `gorm:"size:256;index" json:"package_name"`
	StoragePath     string     `gorm:"size:512" json:"storage_path"`
	Size            int64      `json:"size"`
	ContentSHA256   string     `gorm:"column:content_sha256;size:64" json:"content_sha256"`
	HitCount        int64      `gorm:"default:0" json:"hit_count"`
	ContentType     string     `gorm:"size:128" json:"content_type"`
	ETag            string     `gorm:"column:etag;size:512" json:"etag"`
	LastModified    string     `gorm:"size:128" json:"last_modified"`
	SourceID        string     `gorm:"size:128" json:"-"`
	ResponseHeaders string     `gorm:"type:text" json:"-"`
	ExpiresAt       *time.Time `gorm:"index" json:"expires_at"`
	LastAccessed    time.Time  `gorm:"index" json:"last_accessed"`
	CreatedAt       time.Time  `json:"created_at"`
	UpdatedAt       time.Time  `json:"updated_at"`
}

// HuggingFaceRefPin leases a mutable Hub ref (branch/tag) to one canonical
// commit. Bodies remain normal CacheEntry objects keyed by that commit; this
// table only keeps HEAD and subsequent GET requests on the same snapshot.
type HuggingFaceRefPin struct {
	Key       string    `gorm:"primaryKey;size:512" json:"key"`
	Commit    string    `gorm:"size:40;not null" json:"commit"`
	ExpiresAt time.Time `gorm:"index;not null" json:"expires_at"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// HuggingFaceRepositoryRevocation is a durable fail-closed marker for one
// model or dataset repository. Row existence means public requests must not
// consult package cache. CleanupSafe only records whether both cache metadata
// and object cleanup reached a safe state; it does not revoke the marker by
// itself. Token provides compare-and-swap ordering between concurrent
// revocation generations.
type HuggingFaceRepositoryRevocation struct {
	Repository  string    `gorm:"primaryKey;size:256" json:"repository"`
	EscapedRepo string    `gorm:"size:512;not null" json:"escaped_repo"`
	Token       string    `gorm:"size:32;not null" json:"-"`
	CleanupSafe bool      `gorm:"not null;default:false" json:"cleanup_safe"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// UpstreamUpdateEvent records proactive metadata checks for cached packages.
// It is intentionally separate from access/audit logs: the actor is the
// scheduler, not an end user.
type UpstreamUpdateEvent struct {
	ID              uint      `gorm:"primarykey;index:idx_upstream_update_subject_order,priority:2,sort:desc;index:idx_upstream_update_order,priority:2,sort:desc" json:"id"`
	CacheEntryID    uint      `gorm:"index:idx_upstream_update_subject_order,priority:1" json:"cache_entry_id"`
	Ecosystem       string    `gorm:"size:32;index" json:"ecosystem"`
	Upstream        string    `gorm:"size:128;index" json:"upstream"`
	Package         string    `gorm:"size:256" json:"package"`
	Result          string    `gorm:"size:24;index" json:"result"`
	Detail          string    `gorm:"size:512" json:"detail"`
	LatencyMs       int64     `json:"latency_ms"`
	OccurrenceCount uint64    `gorm:"not null;default:1" json:"occurrence_count"`
	LastSeenAt      time.Time `json:"last_seen_at"`
	CreatedAt       time.Time `gorm:"index:idx_upstream_update_order,priority:1,sort:desc" json:"created_at"`
}

type AccessLog struct {
	ID             uint      `gorm:"primarykey" json:"id"`
	AdapterType    string    `gorm:"size:16;index" json:"adapter_type"`
	Method         string    `gorm:"size:8" json:"method"`
	CacheKey       string    `gorm:"size:512" json:"cache_key"`
	PackageName    string    `gorm:"size:256;index" json:"package_name"`
	Hit            bool      `gorm:"index" json:"hit"`
	Upstream       string    `gorm:"size:128" json:"upstream"`
	LatencyMs      int64     `json:"latency_ms"`
	StatusCode     int       `json:"status_code"`
	ClientIP       string    `gorm:"size:64" json:"client_ip"`
	BytesSent      int64     `json:"bytes_sent"`
	CreatedAt      time.Time `gorm:"index" json:"created_at"`
	RequestID      string    `gorm:"size:128;index" json:"request_id"`
	CacheResult    string    `gorm:"size:16" json:"cache_result"`
	CacheReason    string    `gorm:"size:256" json:"cache_reason"`
	PolicyDecision string    `gorm:"size:16" json:"policy_decision"`
	PolicyReason   string    `gorm:"size:512" json:"policy_reason"`
	DeliveryResult string    `gorm:"size:16" json:"delivery_result"`
	DeliveryReason string    `gorm:"size:256" json:"delivery_reason"`
	// UpstreamRequests and UpstreamBytes are measured Depsilo→upstream traffic
	// attributed to this client request. They are the last-defined columns so a
	// schema migration appends them in the same order an AutoMigrate from the
	// domain model would. Zero can mean either "cache hit with no origin
	// exchange" or "recorded before origin metering existed"; range responses
	// carry a coverage marker so the two are never conflated.
	UpstreamRequests int64 `gorm:"default:0" json:"upstream_requests"`
	UpstreamBytes    int64 `gorm:"default:0" json:"upstream_bytes"`
}

type AccessLogFiveMinutely struct {
	BucketStart      int64     `gorm:"primaryKey" json:"bucket_start"`
	AdapterType      string    `gorm:"size:16;primaryKey" json:"adapter_type"`
	Hit              bool      `gorm:"primaryKey" json:"hit"`
	Upstream         string    `gorm:"size:128;primaryKey;default:''" json:"upstream"`
	RequestCount     int64     `json:"request_count"`
	TotalBytes       int64     `json:"total_bytes"`
	SumLatencyMs     int64     `json:"sum_latency_ms"`
	ErrorCount       int64     `json:"error_count"`
	UpdatedAt        time.Time `json:"updated_at"`
	UpstreamRequests int64     `gorm:"default:0" json:"upstream_requests"`
	UpstreamBytes    int64     `gorm:"default:0" json:"upstream_bytes"`
	// Background* are the part of Upstream* no client request carried, such
	// as bytes read after a client left, index refreshes and warmup.
	BackgroundUpstreamRequests int64 `gorm:"default:0" json:"background_upstream_requests"`
	BackgroundUpstreamBytes    int64 `gorm:"default:0" json:"background_upstream_bytes"`
}

// AccessLogHourly is the hourly rollup that powers today/recent dashboards.
// (date, hour, adapter_type, hit, upstream) is the composite PK so UPSERT
// can accumulate counters. PackageName is intentionally absent: combined
// with the other dimensions it would grow this table by 4-5 orders of
// magnitude. Package grain lives in AccessLogPackageDaily.
// All times are UTC, matching db.Open's NowFunc.
type AccessLogHourly struct {
	Date             string    `gorm:"size:10;primaryKey" json:"date"`
	Hour             int       `gorm:"primaryKey" json:"hour"`
	AdapterType      string    `gorm:"size:16;primaryKey" json:"adapter_type"`
	Hit              bool      `gorm:"primaryKey" json:"hit"`
	Upstream         string    `gorm:"size:128;primaryKey;default:''" json:"upstream"`
	RequestCount     int64     `json:"request_count"`
	TotalBytes       int64     `json:"total_bytes"`
	SumLatencyMs     int64     `json:"sum_latency_ms"`
	ErrorCount       int64     `json:"error_count"`
	UpdatedAt        time.Time `json:"updated_at"`
	UpstreamRequests int64     `gorm:"default:0" json:"upstream_requests"`
	UpstreamBytes    int64     `gorm:"default:0" json:"upstream_bytes"`
	// Background* are the part of Upstream* no client request carried, such
	// as bytes read after a client left, index refreshes and warmup.
	BackgroundUpstreamRequests int64 `gorm:"default:0" json:"background_upstream_requests"`
	BackgroundUpstreamBytes    int64 `gorm:"default:0" json:"background_upstream_bytes"`
}

// AccessLogDaily is rolled up by the nightly compactor from
// AccessLogHourly. It powers 7d/30d/90d dashboards without scanning the
// hourly table's 24x rows per day.
type AccessLogDaily struct {
	Date             string    `gorm:"size:10;primaryKey" json:"date"`
	AdapterType      string    `gorm:"size:16;primaryKey" json:"adapter_type"`
	Hit              bool      `gorm:"primaryKey" json:"hit"`
	Upstream         string    `gorm:"size:128;primaryKey;default:''" json:"upstream"`
	RequestCount     int64     `json:"request_count"`
	TotalBytes       int64     `json:"total_bytes"`
	SumLatencyMs     int64     `json:"sum_latency_ms"`
	ErrorCount       int64     `json:"error_count"`
	UpdatedAt        time.Time `json:"updated_at"`
	UpstreamRequests int64     `gorm:"default:0" json:"upstream_requests"`
	UpstreamBytes    int64     `gorm:"default:0" json:"upstream_bytes"`
	// Background* are the part of Upstream* no client request carried, such
	// as bytes read after a client left, index refreshes and warmup.
	BackgroundUpstreamRequests int64 `gorm:"default:0" json:"background_upstream_requests"`
	BackgroundUpstreamBytes    int64 `gorm:"default:0" json:"background_upstream_bytes"`
}

// AccessLogPackageDaily is the package-grain daily rollup, kept separate
// to bound row count when distinct package_name is large. Powers
// top_packages views.
type AccessLogPackageDaily struct {
	Date         string    `gorm:"size:10;primaryKey" json:"date"`
	AdapterType  string    `gorm:"size:16;primaryKey" json:"adapter_type"`
	PackageName  string    `gorm:"size:256;primaryKey" json:"package_name"`
	Hit          bool      `gorm:"primaryKey" json:"hit"`
	RequestCount int64     `json:"request_count"`
	TotalBytes   int64     `json:"total_bytes"`
	UpdatedAt    time.Time `json:"updated_at"`
}

// AccessLogArchive holds the undated totals of rollup days that retention
// has expired, keyed like AccessLogDaily without the date. The sweeper folds a
// day in and deletes its rollups in one transaction, so a request is counted
// either here or in a dated rollup, never both. All-time Overview figures are
// this table plus the retained rollups.
type AccessLogArchive struct {
	AdapterType      string    `gorm:"size:16;primaryKey" json:"adapter_type"`
	Hit              bool      `gorm:"primaryKey" json:"hit"`
	Upstream         string    `gorm:"size:128;primaryKey;default:''" json:"upstream"`
	RequestCount     int64     `gorm:"not null;default:0" json:"request_count"`
	TotalBytes       int64     `gorm:"not null;default:0" json:"total_bytes"`
	UpstreamRequests int64     `gorm:"not null;default:0" json:"upstream_requests"`
	UpstreamBytes    int64     `gorm:"not null;default:0" json:"upstream_bytes"`
	SumLatencyMs     int64     `gorm:"not null;default:0" json:"sum_latency_ms"`
	ErrorCount       int64     `gorm:"not null;default:0" json:"error_count"`
	UpdatedAt        time.Time `json:"updated_at"`
	// Background* are the part of Upstream* no client request carried, such
	// as bytes read after a client left, index refreshes and warmup.
	BackgroundUpstreamRequests int64 `gorm:"not null;default:0" json:"background_upstream_requests"`
	BackgroundUpstreamBytes    int64 `gorm:"not null;default:0" json:"background_upstream_bytes"`
}

// AccessLogPackageArchive is the package-grain counterpart of
// AccessLogArchive, folded from AccessLogPackageDaily.
type AccessLogPackageArchive struct {
	AdapterType  string    `gorm:"size:16;primaryKey" json:"adapter_type"`
	PackageName  string    `gorm:"size:256;primaryKey" json:"package_name"`
	Hit          bool      `gorm:"primaryKey" json:"hit"`
	RequestCount int64     `gorm:"not null;default:0" json:"request_count"`
	TotalBytes   int64     `gorm:"not null;default:0" json:"total_bytes"`
	UpdatedAt    time.Time `json:"updated_at"`
}

// TableName overrides — GORM pluralizes by default and would turn these
// into access_log_hourlies / access_log_dailies / access_log_package_dailies,
// which break the raw SQL written against the singular form.
func (AccessLogFiveMinutely) TableName() string { return "access_log_five_minutely" }
func (AccessLogHourly) TableName() string       { return "access_log_hourly" }
func (AccessLogDaily) TableName() string        { return "access_log_daily" }
func (AccessLogPackageDaily) TableName() string { return "access_log_package_daily" }
func (AccessLogArchive) TableName() string      { return "access_log_archive" }
func (AccessLogPackageArchive) TableName() string {
	return "access_log_package_archive"
}

type UpstreamRecord struct {
	ID            uint      `gorm:"primarykey" json:"id"`
	AdapterType   string    `gorm:"size:16;index;uniqueIndex:idx_upstream_name_type" json:"adapter_type"`
	Name          string    `gorm:"size:128;uniqueIndex:idx_upstream_name_type" json:"name"`
	URL           string    `gorm:"size:512" json:"url"`
	Proxy         string    `gorm:"size:256" json:"proxy"`
	Priority      int       `json:"priority"`
	ProbeMode     string    `gorm:"size:16;default:'active'" json:"probe_mode"`
	ProbeInterval string    `gorm:"size:16;default:'30m'" json:"probe_interval"`
	Healthy       bool      `gorm:"default:true" json:"healthy"`
	AvgLatencyMs  int64     `json:"avg_latency_ms"`
	SuccessRate   float64   `json:"success_rate"`
	LastCheckedAt time.Time `json:"last_checked_at"`
	CreatedAt     time.Time `json:"created_at"`
	UpdatedAt     time.Time `json:"updated_at"`
	// Via names an optional cascade peer that egresses this upstream. Empty
	// keeps direct egress. The URL remains the real origin. The schema-parity
	// test compares column order, so new columns follow the existing ones.
	Via string `gorm:"size:64;default:''" json:"via"`
	// Repos is a JSON array of the repositories (first path segments) this
	// Upstream serves; empty serves every repository. Only APT uses it.
	Repos string `gorm:"type:text;default:''" json:"repos"`
	// ForwardCredentials trusts this Upstream with the credentials clients
	// send. Only Hugging Face uses it.
	ForwardCredentials bool `gorm:"default:false" json:"forward_credentials"`
	// Builtin marks a row that Depsilo keeps equal to the running release's
	// built-in Upstream until an operator changes where it points.
	Builtin bool `gorm:"default:false" json:"builtin"`
}

const InitialCredentialVersion uint64 = 1

type User struct {
	ID                uint       `gorm:"primarykey" json:"id"`
	Username          string     `gorm:"uniqueIndex;size:64" json:"username"`
	PasswordHash      string     `gorm:"size:256" json:"-"`
	Role              string     `gorm:"size:16;default:'readonly'" json:"role"`
	Enabled           bool       `gorm:"default:true" json:"enabled"`
	LastLoginAt       *time.Time `json:"last_login_at"`
	CreatedAt         time.Time  `json:"created_at"`
	UpdatedAt         time.Time  `json:"updated_at"`
	CredentialVersion uint64     `gorm:"not null;default:1" json:"-"`
	PermissionSource  string     `gorm:"size:16;not null;default:'local'" json:"permission_source"`
}

// ExternalIdentity binds an issuer's stable subject to one local account.
// Display names are informational and are never used to merge accounts.
type ExternalIdentity struct {
	ID          uint      `gorm:"primarykey" json:"id"`
	UserID      uint      `gorm:"not null;index;uniqueIndex:idx_external_identity_user_provider,priority:1" json:"user_id"`
	Provider    string    `gorm:"size:32;not null;uniqueIndex:idx_external_identity_user_provider,priority:2" json:"provider"`
	Issuer      string    `gorm:"size:1024;not null;uniqueIndex:idx_external_identity_issuer_subject,priority:1" json:"-"`
	Subject     string    `gorm:"size:255;not null;uniqueIndex:idx_external_identity_issuer_subject,priority:2" json:"-"`
	DisplayName string    `gorm:"size:255" json:"display_name"`
	CreatedAt   time.Time `json:"created_at"`
	LastLoginAt time.Time `json:"last_login_at"`
}

// IdentitySession gives OIDC JWTs a durable revocation record and an absolute
// lifetime. Refreshing a JWT cannot extend the provider admission decision.
type IdentitySession struct {
	ID                string     `gorm:"primarykey;size:64" json:"-"`
	UserID            uint       `gorm:"not null;index" json:"-"`
	IdentityID        uint       `gorm:"not null;index" json:"-"`
	Role              string     `gorm:"size:16;not null" json:"-"`
	ConfigFingerprint string     `gorm:"size:64;not null" json:"-"`
	CreatedAt         time.Time  `json:"-"`
	ExpiresAt         time.Time  `gorm:"not null;index" json:"-"`
	RevokedAt         *time.Time `json:"-"`
}

type APIToken struct {
	ID          uint       `gorm:"primarykey" json:"id"`
	UserID      uint       `gorm:"index" json:"user_id"`
	Name        string     `gorm:"size:128" json:"name"`
	TokenHash   string     `gorm:"uniqueIndex;size:256" json:"-"`
	Permissions string     `gorm:"size:32" json:"permissions"`
	ExpiresAt   *time.Time `json:"expires_at"`
	LastUsedAt  *time.Time `json:"last_used_at"`
	CreatedAt   time.Time  `json:"created_at"`
}

type UpstreamLatencyLog struct {
	ID         uint      `gorm:"primarykey" json:"id"`
	UpstreamID uint      `gorm:"index:idx_upstream_latency_upstream_created,priority:1" json:"upstream_id"`
	Name       string    `gorm:"size:128;index" json:"name"`
	LatencyMs  int64     `json:"latency_ms"`
	Healthy    bool      `json:"healthy"`
	CreatedAt  time.Time `gorm:"index;index:idx_upstream_latency_upstream_created,priority:2" json:"created_at"`
}

type PackageRule struct {
	ID                    uint      `gorm:"primarykey" json:"id"`
	Ecosystem             string    `gorm:"size:16;index" json:"ecosystem"`
	PackageName           string    `gorm:"size:256" json:"package_name"`
	Version               string    `gorm:"size:128" json:"version"`
	Action                string    `gorm:"size:8" json:"action"`
	Reason                string    `gorm:"size:512" json:"reason"`
	CreatedBy             string    `gorm:"size:64" json:"created_by"`
	CreatedAt             time.Time `json:"created_at"`
	UpdatedAt             time.Time `json:"updated_at"`
	NormalizedPackageName string    `gorm:"size:256;not null;default:''" json:"-"`
	NormalizedVersion     string    `gorm:"size:128;not null;default:''" json:"-"`
	DialectRevision       uint      `gorm:"not null;default:0" json:"-"`
}

type AuditLog struct {
	ID          uint      `gorm:"primarykey;index:idx_audit_action_order,priority:2,sort:desc" json:"id"`
	Ecosystem   string    `gorm:"size:16;index" json:"ecosystem"`
	PackageName string    `gorm:"size:256;index" json:"package_name"`
	Version     string    `gorm:"size:128" json:"version"`
	Action      string    `gorm:"size:16;index:idx_audit_action_order,priority:1" json:"action"`
	CacheResult string    `gorm:"size:8" json:"cache_result"`
	ClientIP    string    `gorm:"size:64;index" json:"client_ip"`
	UserAgent   string    `gorm:"size:256" json:"user_agent"`
	UpstreamURL string    `gorm:"size:512" json:"upstream_url"`
	LatencyMs   int64     `json:"latency_ms"`
	BytesSent   int64     `json:"bytes_sent"`
	StatusCode  int       `json:"status_code"`
	CreatedAt   time.Time `gorm:"index" json:"created_at"`
	RequestID   string    `gorm:"size:128;index" json:"request_id"`
	// PrevHash/Hash make the audit log tamper-evident. PrevHash is the
	// previous row's hash ("" for the first row) and unique: the uniqueness is
	// what prevents two concurrent writers from forking the chain.
	PrevHash *string `gorm:"size:64;uniqueIndex:idx_audit_logs_prev_hash" json:"prev_hash,omitempty"`
	Hash     string  `gorm:"size:64" json:"hash,omitempty"`
}

type Vulnerability struct {
	ID             uint      `gorm:"primarykey" json:"id"`
	OSVID          string    `gorm:"size:64;uniqueIndex:idx_vuln_osv_eco_pkg,priority:1" json:"osv_id"`
	Ecosystem      string    `gorm:"size:16;index;uniqueIndex:idx_vuln_osv_eco_pkg,priority:2" json:"ecosystem"`
	PackageName    string    `gorm:"size:256;index;uniqueIndex:idx_vuln_osv_eco_pkg,priority:3" json:"package_name"`
	AffectedRanges string    `gorm:"type:text" json:"affected_ranges"`
	Severity       string    `gorm:"size:16;index" json:"severity"`
	CVSSScore      float32   `gorm:"default:0" json:"cvss_score"`
	Summary        string    `gorm:"type:text" json:"summary"`
	Details        string    `gorm:"type:text" json:"details"`
	Aliases        string    `gorm:"size:512" json:"aliases"`
	References     string    `gorm:"type:text" json:"references"`
	PublishedAt    time.Time `gorm:"index" json:"published_at"`
	ModifiedAt     time.Time `json:"modified_at"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
	// DetailRevision records which advisory parser derived these fields; an
	// older revision is fetched and parsed again on the next package scan.
	DetailRevision int `gorm:"not null;default:0" json:"-"`
}

type VulnerabilityCheck struct {
	ID                 uint      `gorm:"primarykey" json:"id"`
	Ecosystem          string    `gorm:"size:16;uniqueIndex:idx_vuln_check_eco_pkg" json:"ecosystem"`
	PackageName        string    `gorm:"size:256;uniqueIndex:idx_vuln_check_eco_pkg" json:"package_name"`
	HasVulnerabilities bool      `gorm:"default:false" json:"has_vulnerabilities"`
	VulnerabilityCount int       `gorm:"default:0" json:"vulnerability_count"`
	LastFetchedAt      time.Time `gorm:"index" json:"last_fetched_at"`
	NextFetchAt        time.Time `gorm:"index" json:"next_fetch_at"`
	CreatedAt          time.Time `json:"created_at"`
	UpdatedAt          time.Time `json:"updated_at"`
}

type DismissedVuln struct {
	ID              uint      `gorm:"primarykey" json:"id"`
	VulnerabilityID uint      `gorm:"uniqueIndex:idx_dismissed" json:"vulnerability_id"`
	DismissedBy     string    `gorm:"size:64" json:"dismissed_by"`
	CreatedAt       time.Time `json:"created_at"`
}

type Project struct {
	ID          uint      `gorm:"primarykey" json:"id"`
	Name        string    `gorm:"size:128;uniqueIndex" json:"name"`
	Slug        string    `gorm:"size:128;uniqueIndex" json:"slug"`
	Description string    `gorm:"size:512" json:"description"`
	TokenHash   string    `gorm:"size:256;uniqueIndex" json:"-"`
	CreatedBy   string    `gorm:"size:64" json:"created_by"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type ProjectPackage struct {
	ID            uint      `gorm:"primarykey" json:"id"`
	ProjectID     uint      `gorm:"index;uniqueIndex:idx_proj_pkg" json:"project_id"`
	Ecosystem     string    `gorm:"size:16;uniqueIndex:idx_proj_pkg" json:"ecosystem"`
	PackageName   string    `gorm:"size:256;uniqueIndex:idx_proj_pkg" json:"package_name"`
	Version       string    `gorm:"size:128;uniqueIndex:idx_proj_pkg" json:"version"`
	FirstSeenAt   time.Time `json:"first_seen_at"`
	LastSeenAt    time.Time `gorm:"index" json:"last_seen_at"`
	DownloadCount int       `gorm:"default:1" json:"download_count"`
	CreatedAt     time.Time `json:"created_at"`
	UpdatedAt     time.Time `json:"updated_at"`
}

// WebhookConfig stores a webhook endpoint configuration.
// Each webhook subscribes to one or more event types and formats
// payloads for a specific platform (Slack, DingTalk, WeCom, Feishu, or generic).
type WebhookConfig struct {
	ID              uint       `gorm:"primarykey" json:"id"`
	Name            string     `gorm:"size:128" json:"name"`    // human label, e.g. "Ops DingTalk"
	Platform        string     `gorm:"size:16" json:"platform"` // slack | dingtalk | wecom | feishu | generic
	URL             string     `gorm:"size:512" json:"url"`     // incoming webhook URL
	Secret          string     `gorm:"size:256" json:"-"`       // optional HMAC secret (reserved)
	Enabled         bool       `gorm:"default:true" json:"enabled"`
	Events          string     `gorm:"size:256;default:'*'" json:"events"` // comma-separated or '*'
	CooldownMinutes int        `gorm:"default:30" json:"cooldown_minutes"`
	LastSentAt      *time.Time `json:"last_sent_at"`
	CreatedAt       time.Time  `json:"created_at"`
	UpdatedAt       time.Time  `json:"updated_at"`
}
