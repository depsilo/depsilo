// Package config owns config.toml: the schema, the precedence of defaults,
// file and environment, validation, and durable edits that keep an
// operator's comments. Store reads and writes the settings that Admin can
// edit.
package config

import (
	"fmt"
	"strings"
	"time"
)

type Config struct {
	ConfigVersion              int                `mapstructure:"config_version" json:"-"`
	IsDefault                  bool               `mapstructure:"-" json:"-"` // true when no config file found
	ConfigPath                 string             `mapstructure:"-" json:"-"` // resolved path for config file
	ManagedJWTSecretPath       string             `mapstructure:"-" json:"-"` // runtime-only source of the instance signing key
	BootstrapToken             string             `mapstructure:"-" json:"-"` // ephemeral first-run authorization token
	BootstrapTokenGenerated    bool               `mapstructure:"-" json:"-"` // safe to reveal in the first-run console summary
	ExplicitUpstreamEcosystems map[string]bool    `mapstructure:"-" json:"-"`
	Server                     ServerConfig       `mapstructure:"server"`
	Database                   DatabaseConfig     `mapstructure:"database"`
	Storage                    StorageConfig      `mapstructure:"storage"`
	Cache                      CacheConfig        `mapstructure:"cache"`
	CompileCache               CompileCacheConfig `mapstructure:"compile_cache"`
	Distribution               DistributionConfig `mapstructure:"distribution"`
	AccessLog                  AccessLogConfig    `mapstructure:"access_log"`
	Auth                       AuthConfig         `mapstructure:"auth"`
	Policy                     PolicyConfig       `mapstructure:"policy"`
	PyPI                       AdapterConfig      `mapstructure:"pypi"`
	APT                        AdapterConfig      `mapstructure:"apt"`
	NPM                        AdapterConfig      `mapstructure:"npm"`
	Go                         AdapterConfig      `mapstructure:"go"`
	Cargo                      AdapterConfig      `mapstructure:"cargo"`
	Maven                      AdapterConfig      `mapstructure:"maven"`
	RubyGems                   AdapterConfig      `mapstructure:"rubygems"`
	Composer                   AdapterConfig      `mapstructure:"composer"`
	NuGet                      AdapterConfig      `mapstructure:"nuget"`
	Conda                      AdapterConfig      `mapstructure:"conda"`
	CRAN                       AdapterConfig      `mapstructure:"cran"`
	Alpine                     AdapterConfig      `mapstructure:"alpine"`
	Helm                       AdapterConfig      `mapstructure:"helm"`
	HuggingFace                AdapterConfig      `mapstructure:"huggingface"`
	Docker                     DockerConfig       `mapstructure:"docker"`
	Security                   SecurityConfig     `mapstructure:"security"`
	ExtraIndexPresets          ExtraIndexPresets  `mapstructure:"extra_index_presets"`
	ExtraIndexes               []ExtraIndexConfig `mapstructure:"extra_indexes"`
	Webhooks                   []WebhookConfig    `mapstructure:"webhooks"`
	// Custom is an explicit operator-owned extension table. Depsilo preserves
	// it when patching managed settings but never interprets its contents.
	Custom map[string]any `mapstructure:"custom" json:"-"`
	// UpstreamUpdates controls proactive conditional checks for validated
	// PyPI-compatible metadata already in the local cache. It never prefetches
	// artifacts or guesses at changes when an adapter lacks validators.
	UpstreamUpdates UpstreamUpdatesConfig `mapstructure:"upstream_updates"`
	// SupplyChain: minimum-release-age quarantine, malicious blocklist,
	// and tamper detection. The policy struct lives in internal/quarantine to keep
	// duration parsing + allow-list semantics next to the code that
	// consumes them; this config carries the raw operator-facing shape.
	SupplyChain SupplyChainConfig `mapstructure:"supply_chain"`
	// Compliance carries the operator-declared facts a CRA technical file
	// needs: the manufacturer identity, an optional Ed25519 signing key, and
	// per-package supplier/license annotations. Depsilo never invents these
	// values; components without an annotation are exported as unknown.
	Compliance ComplianceConfig `mapstructure:"compliance"`
	// Audit controls the tamper-evident audit chain anchor: periodic checkpoints
	// of the chain head, written outside the database so a whole-database
	// rewrite stays detectable.
	Audit AuditConfig `mapstructure:"audit"`
	// Cascade configures multi-level cache peering: this instance can relay
	// upstream fetches through one or more parent Depsilo nodes, and (when
	// enabled) accepts authenticated relay requests from child nodes.
	Cascade CascadeConfig `mapstructure:"cascade"`
	// Egress holds outbound network declarations for package upstreams and
	// cascade peers: a default proxy and declared private address ranges.
	Egress EgressConfig `mapstructure:"egress"`
	// Offline runs the instance on an isolated network: it serves only
	// activated dependency sets and never contacts an Upstream.
	Offline OfflineConfig `mapstructure:"offline"`
}

// OfflineConfig is the isolated-network mode. When enabled, /pypi/ answers
// only projects in active dependency sets, every other package route answers
// 503 OFFLINE_NO_UPSTREAM, and the background tasks that contact the internet
// (Upstream health checks, blocklist and advisory sync, metadata updates) do
// not start. It is restart-managed.
type OfflineConfig struct {
	Enabled bool `mapstructure:"enabled"`
}

// ValidateOfflineConfig rejects combinations that would let an isolated
// instance serve nothing or reach another node.
func ValidateOfflineConfig(cfg *Config) error {
	if !cfg.Offline.Enabled {
		return nil
	}
	if !cfg.Distribution.Enabled {
		return fmt.Errorf("offline.enabled requires distribution.enabled: an isolated instance serves only activated dependency sets")
	}
	if cfg.Cascade.Enabled {
		return fmt.Errorf("offline.enabled cannot be combined with cascade.enabled: an isolated instance neither relays to nor serves cascade peers")
	}
	return nil
}

// CascadeConfig is the operator-facing shape of multi-level cache peering.
//
// Peers are deployment infrastructure: their addresses and tokens live in the
// configuration file. Which ecosystem upstream egresses through which peer is
// operational policy and is stored per upstream (the "via" field), so the
// Admin upstream editor stays authoritative after the first seed.
type CascadeConfig struct {
	// Enabled turns this instance into a relay endpoint and allows upstreams
	// with a non-empty via to egress through a configured peer.
	Enabled bool `mapstructure:"enabled"`
	// InstanceID identifies this node in loop-detection chains. Empty means
	// "generate once and persist"; operators only set it when they need a
	// stable value to pin in another node's configuration.
	InstanceID string `mapstructure:"instance_id"`
	// Token is the shared secret this instance presents to peers and requires
	// from peers that relay through it. It must be identical across the mesh.
	Token string `mapstructure:"token"`
	// MaxHops bounds how many relay nodes a request may traverse before the
	// next node refuses it. The default is cascade.DefaultMaxHops.
	MaxHops int `mapstructure:"max_hops"`
	// MaxTTL caps how long a parent may keep a relayed response fresh. Child
	// freshness budgets are clamped to this value.
	MaxTTL time.Duration `mapstructure:"max_ttl"`
	// AllowInsecureHTTP permits plaintext http:// peer URLs on non-loopback
	// hosts. The shared token is visible to anyone on the path unless the peer
	// is reached over a trusted network or a TLS reverse proxy.
	AllowInsecureHTTP bool `mapstructure:"allow_insecure_http"`
	// DirectFallback sends an exchange to the origin directly when its parent
	// cannot serve it (unreachable, cascade disabled, token rejected). Turn
	// it off where this node must never reach origins itself.
	DirectFallback bool `mapstructure:"direct_fallback"`
	// Peers lists parent cache nodes this instance may dial.
	Peers []CascadePeerConfig `mapstructure:"peers"`
}

// CascadePeerConfig is one parent Depsilo node.
type CascadePeerConfig struct {
	Name string `mapstructure:"name"`
	// URL is the peer's origin, optionally with a path prefix when it is
	// mounted behind a reverse proxy. The relay path is appended to it.
	URL string `mapstructure:"url"`
	// Token overrides cascade.token for this peer.
	Token string `mapstructure:"token"`
	// ForwardCredentials allows upstream Authorization headers to traverse the
	// peer. Leave it false unless the peer is as trusted as the upstream
	// itself; the peer can read everything it forwards.
	ForwardCredentials bool `mapstructure:"forward_credentials"`
}

// AuditConfig configures audit retention and the audit chain anchor.
type AuditConfig struct {
	// RetentionDays deletes audit rows older than this many days (default
	// 90; 0 keeps them forever). Rows an enabled SIEM exporter has not
	// delivered are kept, and the chain stays verifiable from the recorded
	// base of the last deleted row.
	RetentionDays int `mapstructure:"retention_days"`
	// CheckpointFile is an append-only NDJSON file holding chain-head
	// checkpoints. Point it at a different volume, bucket, or backup target
	// than the SQLite database; an empty path disables anchoring.
	CheckpointFile string `mapstructure:"checkpoint_file"`
	// CheckpointInterval between head checkpoints (default 15m).
	CheckpointInterval time.Duration `mapstructure:"checkpoint_interval"`
	// CheckpointURL receives the same NDJSON checkpoint line over HTTP POST,
	// for WORM gateways and log platforms that cannot read the local file.
	// Receivers should deduplicate on (head_id, head_hash).
	CheckpointURL string `mapstructure:"checkpoint_url"`
	// CheckpointToken is an optional bearer token for CheckpointURL.
	CheckpointToken string `mapstructure:"checkpoint_token"`
}

// ComplianceConfig is the operator-owned input for CRA-mode SBOM exports.
type ComplianceConfig struct {
	// Organization names the manufacturer/supplier of the product described
	// by the technical file.
	Organization string `mapstructure:"organization"`
	// Contact is the security contact published in the technical file.
	Contact string `mapstructure:"contact"`
	// SigningKeyFile points at a PKCS#8 PEM Ed25519 private key used to sign
	// CRA exports. Empty disables signing.
	SigningKeyFile string `mapstructure:"signing_key_file"`
	// Components annotates package-level supplier/license facts. The ID is
	// "<ecosystem>:<package>" or "<ecosystem>:<package>@<version>"; the
	// version-specific entry wins over the package-wide entry.
	Components []ComplianceComponentConfig `mapstructure:"components"`
}

// ComplianceComponentConfig is one operator-declared package fact.
type ComplianceComponentConfig struct {
	ID       string `mapstructure:"id"`
	Supplier string `mapstructure:"supplier"`
	License  string `mapstructure:"license"`
}

// PolicyConfig controls the behavior used when the package-rule snapshot
// cannot be refreshed from SQLite. It is deliberately a small raw config
// shape; the rules package owns runtime semantics and validation at startup.
type PolicyConfig struct {
	OnLoadError string `mapstructure:"on_load_error"`
}

// SupplyChainConfig is the TOML/YAML shape the operator writes. It
// intentionally mirrors quarantine.Config field-for-field — we don't
// re-export it directly so blocklist, tamper detection, and future
// freeze/snapshot features can own sub-blocks without reshaping the
// quarantine package's public API.
type SupplyChainConfig struct {
	// MinReleaseAgeEnabled turns the minimum release age gate on; it is off
	// by default.
	MinReleaseAgeEnabled bool              `mapstructure:"min_release_age_enabled"`
	MinReleaseAge        map[string]string `mapstructure:"min_release_age"`
	// ApproximateSources lists ecosystems whose positive thresholds are
	// accepted with approximate (Last-Modified) provenance. Operators must opt
	// in explicitly because the timestamp is weaker than a registry's exact
	// publish time. The acknowledgement only takes effect for ecosystems whose
	// adapter already provides that provenance; listing any other ecosystem
	// leaves its positive threshold rejected at startup.
	ApproximateSources []string `mapstructure:"approximate_sources"`
	// ObservationSources lists ecosystems whose positive thresholds are
	// accepted with first-observation provenance (the age is measured from the
	// first time this instance pulled the digest, not from a registry publish
	// time). Currently only Docker, whose registries expose no usable
	// publish-time authority. The capability summary labels it `observed`.
	ObservationSources []string `mapstructure:"observation_sources"`
	Mode               string   `mapstructure:"mode"`
	Allow              []string `mapstructure:"allow"`
	FailClosed         *bool    `mapstructure:"fail_closed"`
	// Blocklist mirrors blocklist.Config field-for-field — same
	// convention as the fields above (config carries the raw operator
	// shape; the domain package owns semantics and defaults).
	Blocklist BlocklistConfig `mapstructure:"blocklist"`
	// TamperDetection keeps the first-seen hash of immutable artifacts and
	// alerts when one fetched again differs. Enabled by default.
	TamperDetection TamperConfig `mapstructure:"tamper_detection"`
}

// BlocklistConfig is [supply_chain.blocklist]: the known-malicious
// package blocklist (DIRECTION Task 2). Enabled defaults to true;
// sync failures degrade rather than break the proxy.
type BlocklistConfig struct {
	Enabled *bool `mapstructure:"enabled"`
	// SyncInterval is how often each activated ecosystem checks its change
	// feed: default 1h, at least MinBlocklistSyncInterval.
	SyncInterval string `mapstructure:"sync_interval"`
	// MirrorURL defaults to the official OSV bucket. A mirror serves the same
	// per-ecosystem layout: {Ecosystem}/modified_id.csv, {Ecosystem}/{ID}.json
	// and {Ecosystem}/all.zip.
	MirrorURL string `mapstructure:"mirror_url"`
	// Proxy is the sync's own HTTP(S) proxy. Without it, [egress]
	// upstream_proxy carries the sync when it is set (its no_proxy answers
	// are final), then HTTPS_PROXY/HTTP_PROXY/NO_PROXY; otherwise the sync
	// connects directly.
	Proxy string `mapstructure:"proxy"`
	Mode  string `mapstructure:"mode"` // block | warn; default block
}

// TamperConfig is [supply_chain.tamper_detection] (DIRECTION T1).
// Enabled defaults to true; disabling it stops recording first-seen hashes
// and raising tamper alerts. Integrity verification against the digests a
// key, its metadata or a response declares always runs.
type TamperConfig struct {
	Enabled *bool `mapstructure:"enabled"`
}

// IsEnabled applies the default-true semantics.
func (c TamperConfig) IsEnabled() bool { return c.Enabled == nil || *c.Enabled }

type WebhookConfig struct {
	Name     string `mapstructure:"name"`
	Platform string `mapstructure:"platform"`
	URL      string `mapstructure:"url"`
	Events   string `mapstructure:"events"`
	Enabled  bool   `mapstructure:"enabled"`
}

type ServerConfig struct {
	Host           string   `mapstructure:"host"`
	Port           int      `mapstructure:"port"`
	LogLevel       string   `mapstructure:"log_level"`
	TrustedProxies []string `mapstructure:"trusted_proxies"`
	// TLSCertFile and TLSKeyFile name the PEM files that the port also serves
	// HTTPS from; see Config.HTTPSFiles for the location used without them.
	TLSCertFile string `mapstructure:"tls_cert_file"`
	TLSKeyFile  string `mapstructure:"tls_key_file"`
}

type DatabaseConfig struct {
	Driver string `mapstructure:"driver"` // sqlite (the only implemented driver)
	DSN    string `mapstructure:"dsn"`
}

type StorageConfig struct {
	Type      string `mapstructure:"type"` // local | s3
	Path      string `mapstructure:"path"`
	Bucket    string `mapstructure:"bucket"`
	Endpoint  string `mapstructure:"endpoint"`
	Region    string `mapstructure:"region"`
	AccessKey string `mapstructure:"access_key"`
	SecretKey string `mapstructure:"secret_key"`
}

// CacheConfig is [cache]. Versioned, content-addressed and commit-pinned
// artifacts never expire and leave only by LRU eviction or a purge;
// MetadataTTL is how long mutable metadata answers before it is revalidated.
type CacheConfig struct {
	// MaxSizeGB is the package cache size; 0 sizes it automatically from the
	// free space of the cache disk at every start (EffectiveCacheBytes).
	MaxSizeGB    int           `mapstructure:"max_size_gb"`
	MetadataTTL  time.Duration `mapstructure:"metadata_ttl"`
	LRUThreshold int           `mapstructure:"lru_threshold"`
	// EcosystemSharePercent caps an ecosystem at a percentage of the cache
	// size, so one ecosystem with very large files (Hugging Face) cannot evict
	// every other one. 100 means no share limit.
	EcosystemSharePercent map[string]int `mapstructure:"ecosystem_share_percent"`
}

// CompileCacheConfig controls the ccache/sccache-compatible compiler cache. Its
// storage is separate from StorageConfig so compiler artifacts cannot distort
// package-cache capacity accounting or retention.
type CompileCacheConfig struct {
	Enabled                 bool          `mapstructure:"enabled"`
	PublicURL               string        `mapstructure:"public_url"`
	AllowInsecureHTTP       bool          `mapstructure:"allow_insecure_http"`
	MaxSizeGB               int           `mapstructure:"max_size_gb"`
	MaxEntries              int64         `mapstructure:"max_entries"`
	MaxEntrySizeMB          int           `mapstructure:"max_entry_size_mb"`
	NamespaceMaxSizeGB      int           `mapstructure:"namespace_max_size_gb"`
	NamespaceMaxEntries     int64         `mapstructure:"namespace_max_entries"`
	MaxConcurrentUploads    int           `mapstructure:"max_concurrent_uploads"`
	MaxQueuedUploads        int           `mapstructure:"max_queued_uploads"`
	MaxInflightUploadSizeMB int           `mapstructure:"max_inflight_upload_size_mb"`
	UploadTimeout           time.Duration `mapstructure:"upload_timeout"`
	MaxConcurrentDownloads  int           `mapstructure:"max_concurrent_downloads"`
	DownloadTimeout         time.Duration `mapstructure:"download_timeout"`
	LRUThreshold            int           `mapstructure:"lru_threshold"`
	Storage                 StorageConfig `mapstructure:"storage"`
}

type AuthConfig struct {
	JWTSecret string                                `mapstructure:"jwt_secret"`
	TokenTTL  time.Duration                         `mapstructure:"token_ttl"`
	Sources   map[string]AuthenticationSourceConfig `mapstructure:"sources"`
}

// AuthenticationSourceConfig keeps the stable source identity separate from its
// protocol, so future protocols do not change existing account bindings.
type AuthenticationSourceConfig struct {
	Protocol   string `mapstructure:"protocol"`
	OIDCConfig `mapstructure:",squash"`
	LDAP       *LDAPConfig `mapstructure:"ldap" json:"ldap,omitempty"`
}

// OIDCConfig is operator-owned configuration. The client secret is accepted
// from TOML/environment or a write-only Admin update and never enters a snapshot.
type OIDCConfig struct {
	Enabled               bool          `mapstructure:"enabled" json:"enabled"`
	DisplayName           string        `mapstructure:"display_name" json:"display_name"`
	Issuer                string        `mapstructure:"issuer" json:"issuer"`
	ClientID              string        `mapstructure:"client_id" json:"client_id"`
	ClientSecret          string        `mapstructure:"client_secret" json:"-"`
	RedirectURL           string        `mapstructure:"redirect_url" json:"redirect_url"`
	AdminGroups           []string      `mapstructure:"admin_groups" json:"admin_groups"`
	ReadonlyGroups        []string      `mapstructure:"readonly_groups" json:"readonly_groups"`
	GroupsClaim           string        `mapstructure:"groups_claim" json:"groups_claim"`
	SessionTTL            time.Duration `mapstructure:"session_ttl" json:"session_ttl"`
	AllowInsecureLoopback bool          `mapstructure:"allow_insecure_loopback" json:"allow_insecure_loopback"`
}

// AccessLogConfig tunes the access-log rollup pipeline.
//
// Behavior summary:
//   - When RollupEnabled is true, every proxy request is buffered through a
//     channel and aggregated in memory before being upserted into the
//     access_log_hourly + access_log_package_daily tables in batches. Raw
//     rows continue to be written to access_logs so the admin detail page
//     keeps working.
//   - RetentionDays and RollupRetentionDays drive a background sweeper that
//     deletes rows older than the configured horizon. Expiring rollup days
//     are folded into the undated access log archive first, so all-time
//     totals survive the rollup horizon. They default to 7 and 365 days; 0
//     disables the sweep.
//   - BatchSize / BatchInterval gate when the recorder flushes its buffer.
//     Flush triggers on whichever happens first.
//   - BackfillOnStart drives a one-shot INSERT...SELECT from access_logs
//     into the rollup tables when they look empty, so the first dashboard
//     after rollup is enabled isn't blank.
type AccessLogConfig struct {
	RetentionDays       int           `mapstructure:"retention_days"`
	BatchSize           int           `mapstructure:"batch_size"`
	BatchInterval       time.Duration `mapstructure:"batch_interval"`
	RollupEnabled       bool          `mapstructure:"rollup_enabled"`
	RollupRetentionDays int           `mapstructure:"rollup_retention_days"`
	BackfillOnStart     bool          `mapstructure:"backfill_on_start"`
}

type AdapterConfig struct {
	// BuiltinUpstreams seeds the ecosystem with Depsilo's built-in Upstreams
	// and keeps those rows equal to the running release until an operator
	// changes where one points. It combines with explicit Upstreams.
	BuiltinUpstreams bool             `mapstructure:"builtin_upstreams"`
	Upstreams        []UpstreamConfig `mapstructure:"upstreams"`
}

// ExtraIndexPresets controls the third-party Python index families bundled
// with Depsilo. An absent enabled value keeps the built-in catalog enabled;
// operators can disable the catalog wholesale or suppress individual entries.
type ExtraIndexPresets struct {
	Enabled  *bool    `mapstructure:"enabled"`
	Disabled []string `mapstructure:"disabled"`
}

type ExtraIndexConfig struct {
	Name       string           `mapstructure:"name"`
	Kind       string           `mapstructure:"kind"`
	Path       string           `mapstructure:"path"`
	SimplePath string           `mapstructure:"simple_path"`
	Upstreams  []UpstreamConfig `mapstructure:"upstreams"`
}

type UpstreamConfig struct {
	Name          string `mapstructure:"name"`
	URL           string `mapstructure:"url"`
	Priority      int    `mapstructure:"priority"`
	Proxy         string `mapstructure:"proxy"`
	ProbeMode     string `mapstructure:"probe_mode"`
	ProbeInterval string `mapstructure:"probe_interval"`
	// Via names a cascade peer that egresses this upstream's requests. The URL
	// remains the real upstream origin, so cache keys, provenance identities,
	// and health accounting keep their normal meaning.
	Via string `mapstructure:"via"`
	// Repos lists the repositories (first path segments of /apt/<repo>/) an
	// APT Upstream serves; empty serves every repository.
	Repos []string `mapstructure:"repos"`
	// ForwardCredentials trusts a Hugging Face Upstream with the tokens
	// clients send. Unset means true only for https://huggingface.co.
	ForwardCredentials *bool `mapstructure:"forward_credentials"`
}

// UpstreamUpdatesConfig controls the optional package-metadata watcher.
// CheckInterval is deliberately a string so "off" remains an operator-facing
// value alongside normal Go durations such as "1h" and "30m".
type UpstreamUpdatesConfig struct {
	Enabled       *bool  `mapstructure:"enabled"`
	CheckInterval string `mapstructure:"check_interval"`
}

// IsEnabled keeps proactive checks on by default, matching the other
// supply-chain background jobs.
func (c UpstreamUpdatesConfig) IsEnabled() bool { return c.Enabled == nil || *c.Enabled }

// ParseUpdateCheckInterval accepts normal Go durations and the operator-facing
// "off" / "0" values used to disable proactive metadata checks globally.
func ParseUpdateCheckInterval(raw string) (interval time.Duration, enabled bool, err error) {
	raw = strings.TrimSpace(strings.ToLower(raw))
	if raw == "" {
		raw = "1h"
	}
	if raw == "off" || raw == "0" {
		return 0, false, nil
	}
	interval, err = time.ParseDuration(raw)
	if err != nil || interval <= 0 {
		if err == nil {
			err = fmt.Errorf("must be greater than zero")
		}
		return 0, false, fmt.Errorf("invalid update check interval %q: %w", raw, err)
	}
	return interval, true, nil
}

type DockerConfig struct {
	DefaultRegistry string           `mapstructure:"default_registry"`
	Registries      []RegistryConfig `mapstructure:"registries"`
}

type RegistryConfig struct {
	Name     string `mapstructure:"name"`
	URL      string `mapstructure:"url"`
	Username string `mapstructure:"username"`
	Password string `mapstructure:"password"`
	Proxy    string `mapstructure:"proxy"`
}

type SecurityConfig struct {
	Enabled bool `mapstructure:"enabled"`
	// OSVURL is the OSV API base, https://api.osv.dev by default.
	OSVURL       string        `mapstructure:"osv_api_url"`
	ScanInterval time.Duration `mapstructure:"scan_interval"`
	CheckTTL     time.Duration `mapstructure:"check_ttl"`
	// Proxy is the scanner's own HTTP(S) proxy. Without it, [egress]
	// upstream_proxy carries the scanner when it is set (its no_proxy
	// answers are final), then HTTPS_PROXY/HTTP_PROXY/NO_PROXY; otherwise
	// the scanner connects directly.
	Proxy string `mapstructure:"proxy"`
}
