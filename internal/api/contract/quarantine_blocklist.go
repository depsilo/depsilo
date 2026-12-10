package contract

import "time"

// BlocklistStatus answers GET /admin/blocklist/status while the malicious
// blocklist is enabled. A disabled blocklist answers BlocklistDisabled
// instead.
//
// Each dataset ecosystem syncs on its own: it downloads its data when this
// instance first serves it (or on Sync now), then checks its change feed
// every SyncIntervalSeconds. Source is the dataset's base URL without
// credentials or query. ProxySource and Proxy (scheme://host:port) are
// present while a sync runs; in isolated mode Offline is true and nothing
// syncs. EntryCount counts every stored row.
type BlocklistStatus struct {
	Enabled             bool                 `json:"enabled"`
	Mode                string               `json:"mode"`
	Offline             bool                 `json:"offline"`
	Source              string               `json:"source"`
	ProxySource         BlocklistProxySource `json:"proxy_source,omitempty"`
	Proxy               string               `json:"proxy,omitempty"`
	Running             bool                 `json:"running"`
	SyncIntervalSeconds int64                `json:"sync_interval_seconds"`
	EntryCount          int64                `json:"entry_count"`
	Ecosystems          []BlocklistEcosystem `json:"ecosystems"`
}

// BlocklistProxySource names where the sync's proxy came from: its own key,
// [egress] upstream_proxy, the environment, or none.
type BlocklistProxySource string

const (
	BlocklistProxySourceOwn         BlocklistProxySource = "own"
	BlocklistProxySourceEgress      BlocklistProxySource = "egress"
	BlocklistProxySourceEnvironment BlocklistProxySource = "environment"
	BlocklistProxySourceDirect      BlocklistProxySource = "direct"
)

// BlocklistEcosystemState is one dataset ecosystem's sync state.
type BlocklistEcosystemState string

const (
	// BlocklistEcosystemStateNotServed: this instance does not serve it.
	BlocklistEcosystemStateNotServed BlocklistEcosystemState = "not_served"
	// BlocklistEcosystemStateWaiting: no data yet; it downloads when first
	// used or on Sync now. Its packages are served meanwhile.
	BlocklistEcosystemStateWaiting BlocklistEcosystemState = "waiting"
	// BlocklistEcosystemStateImporting: its data is downloading.
	BlocklistEcosystemStateImporting BlocklistEcosystemState = "importing"
	// BlocklistEcosystemStateCurrent: imported, and the last check passed.
	BlocklistEcosystemStateCurrent BlocklistEcosystemState = "current"
	// BlocklistEcosystemStateFailing: the last attempt failed; the data it
	// already has keeps blocking.
	BlocklistEcosystemStateFailing BlocklistEcosystemState = "failing"
	// BlocklistEcosystemStateOffline: isolated mode; checks use the data as
	// last synced.
	BlocklistEcosystemStateOffline BlocklistEcosystemState = "offline"
)

// BlocklistSourceLayout is what the source serves for an ecosystem: the
// change feed, records and archive (full), the archive without a feed, or
// the feed and records without an archive.
type BlocklistSourceLayout string

const (
	BlocklistSourceLayoutFull        BlocklistSourceLayout = "full"
	BlocklistSourceLayoutArchiveOnly BlocklistSourceLayout = "archive_only"
	BlocklistSourceLayoutRecordsOnly BlocklistSourceLayout = "records_only"
)

// BlocklistErrorKind classifies an ecosystem's last failure, for a fix hint.
type BlocklistErrorKind string

const (
	BlocklistErrorKindEgressFakeIP        BlocklistErrorKind = "egress_fake_ip"
	BlocklistErrorKindEgressSharedAddress BlocklistErrorKind = "egress_shared_address"
	BlocklistErrorKindEgressReserved      BlocklistErrorKind = "egress_reserved"
	BlocklistErrorKindEgressPrivate       BlocklistErrorKind = "egress_private"
	BlocklistErrorKindEgressProxy         BlocklistErrorKind = "egress_proxy"
	BlocklistErrorKindDNS                 BlocklistErrorKind = "dns"
	BlocklistErrorKindTimeout             BlocklistErrorKind = "timeout"
	BlocklistErrorKindTLS                 BlocklistErrorKind = "tls"
	BlocklistErrorKindConnectionRefused   BlocklistErrorKind = "connection_refused"
	BlocklistErrorKindHTTPStatus          BlocklistErrorKind = "http_status"
	BlocklistErrorKindNetwork             BlocklistErrorKind = "network"
	BlocklistErrorKindMissingLayout       BlocklistErrorKind = "missing_layout"
	BlocklistErrorKindInvalidData         BlocklistErrorKind = "invalid_data"
	BlocklistErrorKindStore               BlocklistErrorKind = "store"
)

// BlocklistImportPhase is the work in flight: streaming the archive's
// malware block, fetching records, or reading the change feed.
type BlocklistImportPhase string

const (
	BlocklistImportPhaseArchive BlocklistImportPhase = "archive"
	BlocklistImportPhaseRecords BlocklistImportPhase = "records"
	BlocklistImportPhaseFeed    BlocklistImportPhase = "feed"
)

// BlocklistImportProgress is an ecosystem's work in flight: bytes of the
// archive block, or records, done out of total (0 when unknown).
type BlocklistImportProgress struct {
	Phase BlocklistImportPhase `json:"phase"`
	Done  int64                `json:"done"`
	Total int64                `json:"total"`
}

// BlocklistEcosystem is one dataset ecosystem's sync state. Entries are its
// stored rows and Advisories the advisories that hold one. DataAsOf is the
// cursor: every change before it is applied. HeldDeletions counts advisories
// that left the dataset beyond one run's deletion cap; a Full check applies
// them. BytesLastRun and BytesTotal count downloaded body bytes.
type BlocklistEcosystem struct {
	Ecosystem       string                   `json:"ecosystem"`
	State           BlocklistEcosystemState  `json:"state"`
	Layout          BlocklistSourceLayout    `json:"layout"`
	Entries         int64                    `json:"entries"`
	Advisories      int64                    `json:"advisories"`
	ActivatedAt     *time.Time               `json:"activated_at" tstype:"string | null,required"`
	ImportedAt      *time.Time               `json:"imported_at" tstype:"string | null,required"`
	DataAsOf        *time.Time               `json:"data_as_of" tstype:"string | null,required"`
	CheckedAt       *time.Time               `json:"checked_at" tstype:"string | null,required"`
	LastFullCheckAt *time.Time               `json:"last_full_check_at" tstype:"string | null,required"`
	NextCheckAt     *time.Time               `json:"next_check_at" tstype:"string | null,required"`
	LastError       string                   `json:"last_error"`
	ErrorKind       BlocklistErrorKind       `json:"error_kind,omitempty"`
	HTTPStatus      int                      `json:"http_status,omitempty"`
	HeldDeletions   int64                    `json:"held_deletions"`
	BytesLastRun    int64                    `json:"bytes_last_run"`
	BytesTotal      int64                    `json:"bytes_total"`
	Progress        *BlocklistImportProgress `json:"progress,omitempty"`
}

// BlocklistSyncRequest is the optional body of POST /admin/blocklist/sync:
// sync one ecosystem (all served ones when empty); Full also reads the whole
// change feed and applies deletions beyond the usual cap.
type BlocklistSyncRequest struct {
	Ecosystem string `json:"ecosystem,omitempty"`
	Full      bool   `json:"full,omitempty"`
}

// BlocklistDisabled answers the blocklist read endpoints when
// [supply_chain.blocklist] is disabled; Enabled is always false.
type BlocklistDisabled struct {
	Enabled bool `json:"enabled"`
}

// BlocklistSyncResponse answers POST /admin/blocklist/sync (202); the sync
// runs in the background, repeated requests coalesce, and the status
// endpoint reports its outcome.
type BlocklistSyncResponse struct {
	Status string `json:"status" tstype:"'sync started'"`
}

// MalwareOverride is a time-limited exemption from the malicious blocklist.
// An empty Version covers every version of the package.
type MalwareOverride struct {
	ID        uint      `json:"id"`
	Ecosystem string    `json:"ecosystem"`
	Package   string    `json:"package"`
	Version   string    `json:"version"`
	Reason    string    `json:"reason"`
	ActorID   uint      `json:"actor_id"`
	CreatedAt time.Time `json:"created_at"`
	ExpiresAt time.Time `json:"expires_at"`
}

// BlocklistOverrideListResponse answers GET /admin/blocklist/overrides with
// active and recently expired overrides and the server's clock, so the
// browser can count down expiry without trusting its own.
type BlocklistOverrideListResponse struct {
	Items []MalwareOverride `json:"items"`
	Now   time.Time         `json:"now"`
}

// CreatedMalwareOverride answers override creation (201). MatchesBlocklist
// reports whether the package has any blocklist entry, so a mistyped name is
// visible at once.
type CreatedMalwareOverride struct {
	MalwareOverride  `tstype:",extends"`
	MatchesBlocklist bool `json:"matches_blocklist"`
}

// BlocklistRevokeOverrideResponse answers DELETE
// /admin/blocklist/overrides/:id with the revoked override's id.
type BlocklistRevokeOverrideResponse struct {
	Revoked uint64 `json:"revoked"`
}
