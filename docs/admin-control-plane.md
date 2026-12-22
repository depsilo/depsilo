# Admin Control Plane

The Admin API is served under `/api/v1`. Authenticate with a JWT or API token and call
`GET /api/v1/auth/me` before rendering capabilities. JWTs are revalidated against the
current user on every request. API-token writes require an enabled owner whose current
role is `admin` and a token whose permission is `readwrite`.

## Authority

| Resource | Authority | Runtime application |
| --- | --- | --- |
| Settings | `config.toml` | Log level applies immediately; Cache/Auth changes require restart |
| Ordinary active Upstreams | Database | Registry atomically updates the next proxy request |
| Docker registries and extra indexes | `config.toml` | Restart-managed; absent from Admin Upstream CRUD. Admin may only initialize an empty Docker configuration with the Docker Hub default |
| Users, tokens, package rules, Webhooks | Database | Existing handler-specific runtime behavior |
| Authentication sources, per-source OIDC group mapping and session lifetime | `config.toml` / environment | Restart-managed; System management can patch file-owned fields with local credential authority; client secret is write-only |
| External login bindings, session revocation, local enabled state | Database | Checked on authenticated requests; provider group decisions refresh at login |
| Minimum-release-age thresholds, blocklist/tamper settings | `config.toml` | Loaded at startup; restart to change |
| Known-malicious dataset and its sync state (per-ecosystem activation, cursor, resume point and advisory ledger) | Database, written by the background sync | Every request reads the stored rows; Sync now and Full check only signal the sync |
| Malware overrides | Database | Apply to the next request; expire after 24 hours |
| Record of clients from public networks | The running process, filled by every request outside the probes | Starts empty at every start; never refuses a request |
| Acknowledgement of clients from public networks | Database (`control_plane_states`), written by Admin | Applies to the next status read; audited |

## Upstream observations

Admin Upstream responses include `has_observations`, independently of the
`healthy` routing flag, and `runtime_sample_count`. Observation evidence means
the current runtime object has recorded request/probe outcomes or a persisted
probe timestamp is available. The count covers this runtime object only and
resets on restart or configuration replacement; it is neither lifetime usage
nor a 24-hour statistic. Passive-only evidence without a persisted probe can
be lost on restart. A false evidence flag means no available observation, not
that the source has never been used. Existing failures remain visible even
without evidence; new routing defaults do not establish measured health.

The Admin list refreshes status every minute while idle. Manual checks expose
their own result separately from runtime eligibility: a successful probe does
not clear protocol-integrity restrictions or guarantee artifact delivery.
The latest manual results are retained in the open page, not across navigation.

## Permissions

Principal capability groups allow both `admin` and `readonly` principals to call every
Admin `GET` route, including CSV exports, except the transfer-bundle export
`GET /api/v1/admin/distribution/sets/:id/bundle`: it signs with the instance's transfer
signing key, so it requires the `admin` role and a write-capable Principal, and a
`readonly` user or an administrator's `readonly` API token gets `403 FORBIDDEN`.
Nothing is gated by a license, a project count or an export allowance
([ADR-0010](adr/0010-free-self-hosted-product.md)).
`POST /api/v1/admin/rules/test` is also read-only. Every other Admin
`POST`, `PUT`, `PATCH`, and `DELETE` requires a write-capable Principal. API tokens cannot
call `/api/v1/auth/refresh`. Readonly responses render credential-bearing URLs as
`scheme://host[:port]/***`; userinfo, paths, queries, and fragments are never returned.
Webhook URLs, proxy credentials, secrets, keys, and every other credential-bearing
response field are masked by the server.

The service rejects self-delete, self-disable, and self-demotion with `409 SELF_LOCKOUT`.
It also rejects removing the final enabled **local password administrator** with
`409 LAST_ADMIN`; an external administrator does not replace that recovery account.

`GET /api/v1/auth/me` also reports `permission_source` (`local` / `oidc` / `ldap`),
`login_method` (`password` / `oidc` / `ldap` / `api_token`), and
`can_manage_credentials`. User mutations, API-token mutations, compiler-cache
credential mutations, Cascade configuration writes, and authentication configuration writes require
`can_manage_credentials` in addition to normal write permission. Only local
administrator password sessions or their existing readwrite API tokens have
that capability. OIDC administrators may perform ordinary operational writes
but cannot create a persistent credential that bypasses their external session
lifetime. Those gates return `403 LOCAL_CREDENTIALS_REQUIRED` when absent.

System management (Users, Identity authentication, and Settings) is an
administrator-only browser workspace. Existing operational read API contracts
are unchanged. Identity authentication is configured per source through
`/api/v1/admin/authentication/sources` (see
[External Operator identities](#external-operator-identities)). Reading it
requires an effective `admin` role, including for an administrator's read-only
API token; writes also require write and local credential-management
capabilities. Each source distinguishes `configured` and `effective` values,
`pending_restart`, environment `overrides`, and `config_writable`; secrets are
reported only as booleans (`client_secret_set`, `bind_password_set`). Updates
are partial, serialized with other file edits, and require restart; omitting a
secret preserves it, and environment values are never copied into the file. A
write that stores a secret restricts file permissions to its owner.
Personal login bindings remain under the authenticated user's Account security.

## Docker first connection

`GET /api/v1/admin/docker/bootstrap` reports the saved and running Docker
configuration, whether a restart is pending, and whether the file can be
written. It does not return registry endpoints or credentials. An admin may
call `POST /api/v1/admin/docker/bootstrap` to add Docker Hub only when no
Docker registries are configured and no Docker environment override is active.
This writes `config.toml` with private file permissions, preserves unrelated
settings, and requires a service restart before the proxy becomes active.
Existing custom registries remain operator-managed; neither this route nor
ordinary Upstream CRUD can modify them.

## Dashboard statistics and usage

`GET /api/v1/admin/dashboard` reports `usage` independently of the selected
statistics range. `state` is `never-used` only when observation covers the
instance's complete lifetime and no completed artifact download has been
observed. `used` records a completed artifact GET with a successful HTTP
status and a nonempty response body; metadata, HEAD, policy blocks, failed
transfers and internal maintenance requests do not establish this evidence.
`unknown` covers gaps in observation. The optional frontend contract also
treats an older server without `usage` as unknown.

Usage evidence survives request-log and cache retention. A
`first_successful_request_at` timestamp is reported only when the first
successful download is known across the instance's lifetime; otherwise it is
null. An unclean shutdown before durable evidence is recorded invalidates the
claim that the instance was never used. A later completed download can still
establish `used`. These facts are recorded separately from the lossy
access-log queue.

The dashboard's `offline` is `true` when the instance runs in
[isolated mode](distribution.md#isolated-mode), as on `/health`; like `usage`,
it does not depend on the selected range.

Dashboard aggregates and authenticated `GET /api/v1/now` return HTTP 500 with
`code: DB_ERROR` when a required query fails. A successful query with no rows
still returns real zero counts. The frontend can therefore distinguish an
empty period from unavailable statistics. Database error details remain in
server logs.

Origin traffic is metered from the moment the database is created, which
`origin_coverage.since` reports, so no recorded request predates it. Once
`origin_coverage.measured` is true, the upstream totals of every range are
complete, including a range that starts earlier: `window_complete` equals
`measured`. `window.saved_bytes` is the bytes served minus the upstream bytes,
background reads included, never below zero, and `0` for a period without a
cache hit, since only a hit avoids an upstream read; it is null only while
`measured` is false. `prev.saved_bytes` is also null when the previous period
starts before `since`: the instance existed for only part of it, so no change
is computed against it.

`GET /api/v1/admin/dashboard/breakdown` splits the same selected period by
ecosystem, by Upstream, and into the ten largest packages. Per Upstream,
`upstream_bytes` and `upstream_requests` are the measured exchanges with that
Upstream, the same quantity as the period's origin traffic, while `miss_*`
describes the client requests answered through it; coalesced or aborted
downloads make the two differ. It shares the period block's boundaries and
request filter, so the ecosystem rows add up to the block's totals. An
Upstream is identified by ecosystem and name. One- and 24-hour ranges read raw access logs; longer ranges read the
hourly rollup and rank packages from the daily package rollup, reported as
`top_packages_grain: "utc_day"` because that ranking covers whole UTC days.

`range=all` covers everything the instance still knows. With rollups enabled
it is the access log archive (rollup days `rollup_retention_days` has expired,
folded into undated totals) plus every retained hourly rollup; without
rollups it is the retained raw access log, which `retention_days` bounds.
`range.start` is the earliest instant those sources cover, `range.archived`
says whether archived days are included, and there is no `prev` block.
The trend series for `all` is UTC days (weeks beyond about two years) from the
oldest retained rollup day, because archived days carry no dates.

## HTTPS certificate

`GET /api/v1/admin/dashboard` reports the service's own certificate as `https`,
independently of the selected range. `active` says whether the port answers
HTTPS; behind a reverse proxy that terminates TLS it is false. `names` and
`not_after` describe the certificate in use. `problem` is null, `unusable`,
`expired`, `expiring` (less than a fifth of the lifetime left, at most 14
days) or `incomplete_chain`. `detail` says why the files cannot be used, with
the path of the file; it comes with `unusable`, and with `expired` when a
renewal cannot replace the certificate that has ended. The files are the
authority: Admin cannot change them.
See [HTTPS from certificate files](deployment.md#https-from-certificate-files).

## Clients from public networks

`GET /api/v1/admin/dashboard` reports `public_clients` independently of the
selected range, where the Overview's Needs attention panel reads it; the read
route `GET /api/v1/admin/public-clients` returns the same object on its own.
`networks` lists up to 32 public networks, an IPv4 /24 or an IPv6 /48 each,
that requests came from since the process started, most recently seen first,
with `first_seen_at`, `last_seen_at`, `requests` and `routes` (`package`,
`portal`, `api`, `admin`). `portal` is the wire name for the web app outside
`/admin` (Quick Start, Status and the app's files); the Admin labels it Public
pages. `other` sums the requests of further networks and
is null while there are none. `acknowledgement` is null or `{by, at}`: the
user name of the administrator who acknowledged the exposure, and when. No
response or log line names a client address.

The record belongs to the running process and starts empty at every start. A
middleware ahead of every route fills it; requests to `/health`, `/live` and
`/ready` do not count. It classifies the address that gin's `ClientIP`
reports, so `[server] trusted_proxies` decides whether a forwarded address
counts. [Instances reachable from the
internet](deployment.md#instances-reachable-from-the-internet) lists the
ranges and the networks of the host's own interfaces that never count.

`POST /api/v1/admin/public-clients/acknowledgement` records an
acknowledgement, replacing an earlier one, and `DELETE` on the same path
withdraws it. Both need a write-capable Principal and answer with the updated
object; a withdrawal with nothing to withdraw changes and records nothing. The
acknowledgement is the `public_clients_acknowledgement_v1` row of
`control_plane_states`, and each change commits together with a management
audit record: `public_clients_acknowledge` or `public_clients_withdraw`, target
`public_clients`. The acknowledgement hides the Attention item and turns the
once-per-process log line about the first public client from WARN into INFO.
Nothing is refused because of the record, with or without one. A failed
database read or write answers `500 DB_ERROR`.

## Cache-fill progress

`GET /api/v1/admin/cache/transfers` is an authenticated Admin read endpoint.
Its authority is the running cache manager, not SQLite: it reports up to 64
active or recent client-triggered PyPI/PyTorch cold-cache fills, with active
items first. Completed records are reclaimed before active records; if all 64
slots are active, additional fills proceed without a progress record. A service
restart clears these snapshots. Warm cache reads and other ecosystems are not
individual download jobs in this view.

Each item reports a safe file name, ecosystem, upstream name, downloaded and
expected bytes, average byte rate, resume attempts and last resume offset.
An unknown expected size is `-1`. States are `connecting`, `downloading`,
`resuming`, `saving`, `cached`, and `failed`. EOF moves a transfer to `saving`;
only a successful object and metadata commit makes it `cached`. `failed` means
that the cache fill did not complete, even when a client download could continue
after a storage failure. These are task outcomes, not a promise that a completed
object remains cached forever after cleanup or policy changes.

The endpoint omits raw cache keys, target URLs, credentials and upstream error
messages. Admin polls it every two seconds while visible, labels stale snapshots
on refresh failure, and refreshes cache listings after observing a completed
fill. This does not add pause/resume controls or persist partial files across a
restart; safe automatic resume still requires the existing strong-validator
and byte-range checks.

## Operator credentials

Initial setup, Admin user creation, and Admin password changes share one password policy:
at least 12 characters and three character classes, or a passphrase of at least 20
characters, with a 72-byte bcrypt limit. Passwords cannot contain the username. Initial
setup separately applies its stricter administrator-username shape rules; Admin user
creation does not inherit first-run administrator existence checks.

JWTs carry the user's persistent credential version. A password change, role change, or
enabled-state change increments that version in the same transaction as the mutation, so
every older JWT is rejected immediately and cannot become valid again after re-enabling a
user. API tokens are intentionally not bound to the JWT credential version and continue to
use their own expiry and permissions plus the owner's current enabled state and role.

## External Operator identities

Multiple optional authentication sources support explicit account binding and
the existing two roles. Sources have stable IDs and an explicit protocol; only
OIDC is implemented, with no implicit Casdoor source. Nonempty issuers must be
distinct across all configured sources, including disabled sources. Disabled
drafts may leave the issuer unset. Configuration and Operator workflows are documented in
[OIDC login and account binding](oidc.md); [ADR-0007](adr/0007-operator-oidc-identities.md)
records the authority split.

`GET /api/v1/auth/providers` is public and returns enabled sources as
`{id,name,protocol}`. Login starts at `POST /api/v1/auth/oidc/start` with
`provider_id` selecting the source. Callbacks are
`GET /api/v1/auth/oidc/:provider_id/callback`. Omitting `provider_id` fails with
`PROVIDER_REQUIRED`, even when only one source is enabled; a disabled or unknown
source never falls through to another source. The callback redirects to
the Admin completion page without a JWT in the URL; `POST /api/v1/auth/identity/complete` consumes a
single-use, browser-bound completion cookie to return a login token, binding
result, isolated test result, or an explicit first-account choice. Unknown
identities have no durable account/session yet. `POST /api/v1/auth/identity/resolve`
accepts `action: "create"` or `action: "link"` plus a local username/password;
`POST /api/v1/auth/identity/cancel` discards that short-lived choice. Password failures
use the existing shared admission limits. A linked result is an OIDC session,
not a password session. Provider tokens never enter the browser application. Browser-bound
transactions and callbacks are source-specific; all enabled callback URLs must
share the instance origin.

`GET /api/v1/admin/authentication/sources` returns `{sources,config_writable}`.
Each source state includes `id`, `protocol`, nullable `configured` and
`effective` snapshots, `overrides`, `pending_restart`, `config_writable`, and
`can_restore` for a reliable pending-removal file baseline.
Snapshots expose `client_secret_set`, never `client_secret`. New sources have
`effective: null`; removed but running sources have `configured: null` until
restart. `POST /sources` creates `{id,protocol,...OIDCSettingsPatch}`;
`PUT /sources/:id` patches source settings; `DELETE /sources/:id` removes its saved
configuration without deleting accounts or bindings. Source IDs and protocols
are immutable. An effective-only source cannot be recreated until restart.
These paths are relative to `/api/v1/admin/authentication`.

`POST /check` and `POST /trial` accept
`{id,protocol:"oidc",create:boolean,settings:OIDCSettingsPatch}`. Preview merges
saved values and startup environment ownership without writing the file or
changing the running registry. Check validates configuration, discovery and JWKS
readability; its result does not validate client credentials. Trial returns an
authorization URL for an isolated browser flow; completion reports authentication
and mapped role, never creates users/bindings/sessions or returns a new Admin JWT.
Starting and completing a trial require the same current local password
administrator session and unchanged credential version; API tokens can check
configuration but cannot run browser trials.
The UI requires saving a clean form before trial, so no secret draft must survive
a cross-site navigation. A disabled saved source can be tested before enablement.

`GET /sources/:id/impact` returns full linked-user, dependent-managed-user and
valid-session-record counts, an observation time, and up to 20 affected users.
It requires local credential authority as well as an administrator role. The
session count is an observation of durable valid records, not online browsers.
`POST /sources/:id/restore` undoes pending removal only from a reliably captured
original file baseline, preserving original field presence and environment
ownership. Validation responses contain fixed safe `field_errors` codes rather
than configuration values.

Reads require an administrator role. Writes additionally require write and
local credential-management authority. All writes share the settings store's
lock and atomic file replacement. Environment-owned fields cannot be edited,
and sources with environment overrides cannot be deleted. Explicit
`[auth.sources.<id>]` tables are writable. LDAP settings
support either an inline `ldap = { ... }` value or a nested
`[auth.sources.<id>.ldap]` table. Other unsupported inline, dotted-key, or nested
source shapes are read-only. Changes apply only
after restart.

JWT sessions can call `GET /api/v1/auth/identities`,
`POST /api/v1/auth/identities/link`, and
`POST /api/v1/auth/identities/:id/unlink`. Link/unlink require current local
password proof and are unavailable to provider-managed accounts. The link body
selects `provider_id`; a local account may bind one identity per source. The
identity response includes `current_identity_id` and `current_provider_id` for
the current external session, plus a `providers` array.
Linking retains the current local account and role; unlinking retains its
password and revokes only sessions created through that identity. Local
accounts can unlink even when the source is disabled or removed. An already-bound
external identity returns `409 IDENTITY_ALREADY_BOUND`; there is no implicit merge.
API-token sessions cannot use these self-service identity routes.

New external accounts are admitted only through explicit groups and an explicit
first-login creation choice. Their
Permission Source is `oidc` or `ldap` and they have no local password. Admin permits
local enable/disable but rejects local role/password changes and deletion with
`409 IDENTITY_MANAGED`; retaining the disabled identity prevents a later login
from silently recreating an enabled account. These accounts cannot add another
authentication source or move their permission authority. API tokens owned by
an external account are rejected even if a token row exists.

External JWTs identify a durable session. Each request verifies that the user
is enabled, its credential version matches, the identity still belongs to it,
and the session is neither expired nor revoked. The effective role is the lower
of the account role and the provider session role. Refresh retains the same
session and cannot extend its absolute deadline (default 30 minutes, maximum
1 hour). `POST /api/v1/auth/logout` revokes an external session; local password
JWT logout retains the existing client-discard behavior. Provider removal or
configuration changes revoke that source's incompatible sessions at startup;
unchanged sources retain their valid sessions. Source removal preserves stored
identity ownership. An exact `(issuer,subject)` pair is unique across all
sources.

Remote directory changes are not continuously polled. A newly authenticated
identity that no longer matches an admission group has its existing external
sessions revoked; otherwise the absolute deadline bounds the old admission.
Local account disable takes effect on its next request. No SCIM or provider-wide
logout contract is implied.

## Contract compatibility

`GET /api/v1/admin/security/vulnerabilities` filters by package name with
`package`.

`GET /api/v1/admin/audit-logs` and `GET /api/v1/admin/audit-logs/export` filter
by package name with `package`. `GET /api/v1/admin/logs/export` accepts the
same filters as the access-log list and exports at most 10,000 matching rows.

Project package responses use `ecosystem`, `package_name`, `version`, `first_seen_at`,
`last_seen_at`, and `download_count`. Project proxy URLs fall back to `/p/{slug}`.

## Known-malicious blocklist

`GET /api/v1/admin/blocklist/status` answers `{ "enabled": false }` while
`[supply_chain.blocklist]` is disabled. Otherwise it reports `mode`, `offline`,
the `source` without credentials or query, `proxy` (`scheme://host:port`) and
`proxy_source` (`own`, `egress`, `environment` or `direct`; both absent when
no sync runs), `running`, `sync_interval_seconds`, `entry_count`, and one
`ecosystems` entry per dataset ecosystem. Each entry has a `state`
(`not_served`, `waiting`, `importing`, `current`, `failing` or `offline`), the
source `layout` (`full`, `archive_only` or `records_only`), `entries` and
`advisories`, the times `activated_at`, `imported_at`, `data_as_of`,
`checked_at`, `last_full_check_at` and `next_check_at` (each `null` until
known), `last_error` with `error_kind` and `http_status` when one applies,
`held_deletions`, `bytes_last_run` and `bytes_total`, and `progress`
(`phase` `archive`, `records` or `feed`, with `done` and `total`, `0` when
unknown) while work is in flight. A `waiting` entry with `activated_at` set is
queued; one without it waits for its first use. `error_kind` uses the
Upstream failure codes (`egress_fake_ip`, `egress_shared_address`,
`egress_reserved`, `egress_private`, `egress_proxy`, `dns`, `timeout`, `tls`,
`connection_refused`, `http_status`, `network`) plus `missing_layout`,
`invalid_data` and `store`.

`POST /api/v1/admin/blocklist/sync` takes an optional body
`{ "ecosystem": "npm", "full": true }`. It activates the named ecosystem, or
every served one without `ecosystem`, and asks for a check now; `full` also
reads the whole change feed and applies deletions beyond the per-run cap. It
answers `202` with `{ "status": "sync started" }` and the sync runs in the
background; repeated requests coalesce, so a request while a sync runs is
accepted too. It refuses an isolated instance with `409 OFFLINE`, a disabled
blocklist with `409 BLOCKLIST_DISABLED`, an ecosystem this instance does not
serve (or an instance that serves none) with `409 NOT_SERVED`, a name outside
the dataset with `400 UNKNOWN_ECOSYSTEM`, and a request during shutdown with
`503 SERVER_SHUTTING_DOWN`. The Malware blocklist view of Quarantine & blocking
shows the status and offers Sync now, per-ecosystem Download now or Retry now,
and Full check behind a confirmation.

## Package policy test

`POST /api/v1/admin/rules/test` is a read-only Admin operation and is available to
readonly principals. It accepts `{ "ecosystem": "pypi", "package": "requests",
"version": "1.0.0" }` and returns the allow/deny decision, `winning_rule`, the
matching `candidates` in deterministic winner-first order, and each candidate's
`match_levels` and `specificity`. The selected candidate is also available as
`winner`. `reason` and `winner_reason` carry the winning rule's operator-authored
business reason; `precedence_reason` identifies the tuple dimension that selected
it. When the evaluator is degraded, `policy_status` reports whether a stale
last-known-good snapshot was used and its age.
When no rule matches, the response keeps `matched_rule: null`, returns an empty
`candidates` array, and reports the existing default-allow decision.

## Settings

`GET /api/v1/admin/settings` returns complete `configured` and `effective` snapshots plus
`sources`, `overrides`, `editable`, `pending_restart`, and `config_writable`. The editable
paths are `server.log_level`, `cache.max_size_gb`, `cache.metadata_ttl`,
`cache.lru_threshold`, and `auth.token_ttl`. `cache.max_size_gb` accepts `0`, the
automatic size; the response's `cache_runtime` reports the size and the per-ecosystem
shares in effect for the running process.

`PUT /api/v1/admin/settings` accepts a nested partial patch. Its response adds `changed`,
`applied_now`, `restart_required`, and `blocked_by_override`. An environment-overridden
field is still written to the file and returned in `changed`; among the application-result
lists it appears only in `blocked_by_override`, not `applied_now` or `restart_required`.
The service rejects malformed JSON with `400 BAD_REQUEST`, invalid values with
`422 INVALID_SETTING`, read-only configuration with `409 CONFIG_READ_ONLY`, and failed
durable replacement with `500 CONFIG_WRITE_FAILED`. A malformed or unreadable current
file returns `500 CONFIG_READ_FAILED`; no failure path changes the running level or the
Admin draft.

## Upstreams

The first start imports ordinary configured upstreams and records the active
ecosystems. After that seed, the database is authoritative for active ecosystems; restart
does not restore a row deleted through Admin. Adding config upstreams, or
`builtin_upstreams = true`, for a previously inactive supported ecosystem activates and
imports that ecosystem on the next restart.
An instance without a config file seeds the built-in Upstreams
(`internal/ecosystem/defaults.go`) when no ordinary Upstream is persisted yet, so package
routes serve before first-run setup. The first start with a config file deletes those
seeded rows and their probe history and imports the config as on a fresh database, so
the setup form's choice replaces the defaults instead of merging with them. The one
exception is a seeded built-in that the config keeps (`builtin_upstreams = true`, the
setup default): its row, ID and probe history stay, because a new row would be another
provenance source and the npm packuments cached and the signed tarball URLs issued before
setup would no longer resolve. A database that already holds Upstreams keeps them and
gains no defaults.

**Managed built-ins.** `builtin_upstreams = true` imports the ecosystem's built-in
Upstreams as rows with `builtin: true`. Every start brings those rows in line with the
running release: it updates their URL, priority, `repos` and `forward_credentials`, adds
built-ins the release introduced, and removes ones it retired (detaching instead of
deleting an ecosystem's last row). Updating a managed row's `proxy`, `via`, `probe_mode`
or `probe_interval` keeps it managed; changing its `name`, `url`, `priority`, `repos` or
`forward_credentials` turns it into an ordinary row (`builtin: false`) that releases no
longer touch. Deleting or renaming a row that holds a built-in's name, managed or turned
ordinary, records a tombstone for that name in `control_plane_states`
(`upstreams_builtin_removed_v1`) so no start adds the built-in again.
`POST /api/v1/admin/upstreams/restore-builtin` with `{"adapter_type": "<ecosystem>"}`
clears that ecosystem's tombstones, adds the built-ins whose names no row holds, and
returns the ecosystem's runtime resources; an ecosystem without built-ins fails with
`422 INVALID_UPSTREAM`.

Active probe workers probe the catalog's protocol path (`ProbePath`) with `HEAD`: three
warm-up probes two seconds apart whose median replaces the persisted average, then the
configured interval. Request selection orders Upstreams by priority. Equal priorities
form a measured group: the first-declared member (built-ins first, in release order)
serves while it is healthy and measured, and another healthy member takes over only when
its probe average is at most half of the serving member's and at least 50 ms lower
(`upstream selection changed` in the log). Runtime resources report `in_use` for the
member that leads its ecosystem or served a request within the last hour.
Only when none is healthy may an unhealthy passive Upstream receive one cooldown-limited
half-open request. A critical protocol-failure latch is never eligible for recovery.
An Upstream whose requests fail slowly twice in a row, each waiting at least 10 seconds
as on a link that drops packets, leaves selection. An active Upstream rejoins when a probe
succeeds; it is re-probed after 30 seconds and then at doubling delays of up to 5 minutes
instead of its regular interval. A passive Upstream rejoins when a half-open request
succeeds; it receives one per cooldown even while a lower-priority Upstream serves its
traffic. Failures that return at once do not count.
When the selected Upstream cannot serve a PyPI index page or artifact, an npm packument, a
Cargo index file, `config.json` or crate, Composer metadata, any NuGet path (a `.nupkg`
included) or a file of the APT, Alpine, Conda, CRAN, Go, Helm, Maven or RubyGems proxies,
because the connection fails or it answers 5xx or 429, each remaining Upstream of the
ecosystem is asked once before the request fails. For PyPI, APT, Alpine, Cargo, Conda, Go,
Maven, RubyGems and CRAN an immutable package that a member answers with 404 moves on as
well: a mirror can lack PEP 658 core metadata or a release it has not synchronized yet, and
those clients verify packages against hashes in their signed or checksum-bound metadata. A
Helm chart that a member answers with 404 is asked of the other members too: the served
index names charts relative to Depsilo, and a pool may join different repositories, so a
chart can be listed by an index another member served. Go checksum-database requests, which
a member may not relay, move on after a 404 or 410 as well. Other index and metadata files
never move on a 404, so one request never mixes snapshots of different mirrors, and a file
every member reports missing is answered with 404. No NuGet path moves on a 404, a `.nupkg`
included. A 404 does not mark an Upstream unhealthy. npm tarballs and signed external
artifact references stay bound to the source whose metadata named them, and a Composer
dist archive is fetched only through the selected Upstream, from the URL its metadata
names.
A cached npm packument sends its validators only to the Upstream it is bound to, and an
Update that renames that Upstream or changes its URL or proxy, or a Delete, makes the next
request download the packument again before answering, so the tarball URLs it issues
resolve; tarball URLs issued before the change stop resolving.
A Cargo crate downloads from the `dl` template of the member that serves it, read from
that member's `config.json`.

An APT Upstream with `repos` serves only those repositories (the first path segment after
`/apt/`); a request for a repository that no Upstream serves answers
`404 APT_REPOSITORY_NOT_SERVED`. A package route of an ecosystem the instance does not
serve answers `404 ECOSYSTEM_NOT_SERVED`; Docker's `/v2/`, without a configured registry,
adds the registry error format (`errors` with code `UNSUPPORTED`). Create and Update
accept `repos` (APT only: lowercase repository names, at most 32) and
`forward_credentials` (Hugging Face only; `true` needs `https` or a loopback `http`
host). Unset `forward_credentials` means `true` exactly for `https://huggingface.co`; a
Hugging Face client token reaches no other Upstream, and every start logs a warning for
each other host that has it.

`GET /api/v1/admin/upstreams` returns `{items,total}` runtime resources. Create and full
Update return the resulting runtime resource; Delete returns `{deleted_id,adapter_type}`.
Check returns `{upstream,check}` with HTTP 200 even when the network probe reports
`healthy:false`. An active ecosystem keeps at least one row (`409 LAST_UPSTREAM`), and
Admin cannot activate an inactive ecosystem (`409 ECOSYSTEM_NOT_ACTIVE`).

Create and Update accept an optional `via` field naming a cascade peer configured in
`[cascade]`. The value is stored with the upstream and points egress at that peer;
an unknown or malformed peer name fails with `422 INVALID_UPSTREAM` before anything
is committed. `GET /api/v1/admin/cascade` returns the deployment-level peer list
(names and URLs, never tokens); the Admin Cascade tab renders that topology together
with the `via` bindings from the upstream list.

`GET /api/v1/admin/cascade/config` returns the cascade section of `config.toml`
with `token_set` booleans instead of secrets and a `config_writable` flag.
`PUT` accepts a partial patch (`enabled`, `max_hops`, `max_ttl`,
`allow_insecure_http`, `direct_fallback`, `shared_token`, and a full `peers`
replacement), validates the resulting document, writes it atomically, and puts
it into effect at once: the relay endpoint and the parents bound upstreams use
change without a restart. Only when a `DEPSILO_CASCADE_*` variable overrides
the file does the state report `pending_restart` and the response
`restart_required`. The route sits on the Admin write group, so a read-only
principal receives `403`; a read-only file returns `409 CONFIG_READ_ONLY`, and
invalid values or a peer removal still referenced by an upstream return
`422 INVALID_SETTING` before the file is touched. Stored secrets are never
returned in any response.

`POST /api/v1/admin/cascade/pairing` with `{"url": "<address children use>"}`
turns cascade on (generating a shared token when none is set) and returns
`code`, a pairing code that carries the address, the shared token, and this
node's instance ID. `POST /api/v1/admin/cascade/join` with `{"code": ...,
"name": ..., "route_all": true}` checks that the parent accepts the token,
then adds or updates that parent (turning cascade on with a token of the
child's own, and `allow_insecure_http` for a plain-HTTP parent on another
host), and binds every direct upstream whose origin is not local or private to
it. Both need credential management because the code reveals the token. Join
refuses an invalid code (`400 INVALID_PAIRING_CODE`), the node's own code
(`422 CASCADE_SELF_PAIRING`), and a parent that is unreachable, serves no
relay, or rejects the token (`422 CASCADE_PARENT_UNREACHABLE`,
`CASCADE_PARENT_NOT_RELAY`, `CASCADE_PARENT_UNAUTHORIZED`), writing nothing.

Upstream validation and lifecycle errors use `400 BAD_REQUEST`, `404 NOT_FOUND`,
`409 CONFLICT`, `409 LAST_UPSTREAM`, `409 ECOSYSTEM_NOT_ACTIVE`,
`422 INVALID_UPSTREAM`, `422 IMMUTABLE_ECOSYSTEM`, and
`500 REGISTRY_RECONCILE_FAILED`. A successful response means the committed database
records and the live Pool snapshot agree.

The unauthenticated `GET /api/v1/stats` response exposes only
`scheme://host[:port]` for each upstream. It never returns URL userinfo, paths, queries,
or fragments.

## Client connection verification

First-client verification is the last step of Quick Start (`/`), shown only to
a signed-in user and loaded as its own chunk; `/?verify=1` opens it expanded,
and first-run Setup lands there. `/admin/connect` no longer exists. The step
reuses the Quick Start selection: its ecosystem, manager tab (pip's user
configuration, a one-command `--index-url`, or venv), the shell (sh or
PowerShell), the observation cursors, and the results survive a reload
together; changing the selection or starting a new check creates a new
baseline. Marking onboarding done or skipping it needs `can_write`; a verified
first download completes onboarding by itself. Signing in never redirects to
the step: the Overview's connection guide stays the reminder until the first
download.
The service origin comes from the browser's current origin. Configuration is
applied on the client device, not on the Depsilo server.

`GET /api/v1/admin/onboarding/status` reads two streams. Its `events`, numeric
`after_id`, and `has_more` page policy blocks from the audit log. Every other
package request outcome comes from the access log as `delivery_events`, paged by
`delivery_after_id` / `next_delivery_after_id` and `deliveries_has_more`; a poll
without a delivery cursor reads only policy blocks. The delivery cursor is
opaque; clients must preserve it verbatim. A delivery event's `created_at` is
its request start (completion less latency), so a response to a request that
began before the observation cannot complete it, and its `version` is derived
from the cache key, empty for a refused or failed response. This is an
observation of related requests, not a unique client identity.

A successful download requires a GET artifact response, 2xx status, positive
bytes, a completed stream, and a hit/miss result. A 206 confirms delivery of the
requested range, not the entire artifact. Metadata hits, HEAD responses, policy
blocks, errors, and interrupted or unknown delivery results do not qualify.
Cache verification requires a successful hit for the same cache key as the
observed successful download; an initial successful hit also qualifies.

The onboarding `completed` / `skipped` preference is separate from durable
Dashboard usage evidence. The UI records completion after successful artifact
delivery, and the update endpoint never downgrades `completed` to `skipped`;
its response contains the effective persisted state. Returning to operations
remains possible when the preference API is unavailable.

Docker's current logs can associate an image manifest with its repository/tag
but do not bind blob deliveries to that tag. The workspace states this limit
and does not promote manifest hits to verified image downloads. pip and npm
provide isolated small-artifact download commands using the configured source;
other clients explicitly distinguish metadata checks from artifact downloads.

## Verification

Run the complete offline verification with:

```bash
make verify
```

For a faster edit loop, run only the relevant layers:

```bash
make test
make test-ui
make verify-web
```


### LDAP directory authentication

Authentication Sources additionally support `protocol: "ldap"` and a typed
`ldap` settings object; the service bind password is write-only. Reads return
`ldap.bind_password_set`, never the password. The source collection, per-source
mutation, pending-restart, environment ownership and impact rules are shared
with OIDC. Source IDs and protocols remain immutable.

- `POST /api/v1/auth/ldap/login`: source ID, directory username/password and
  optional return path. Returns an existing login or the explicit account
  choice, never implicit creation.
- `POST /api/v1/auth/identities/ldap/link`: directory username/password plus
  current local password proof, preserving account authority and current login.
- `POST /api/v1/admin/authentication/ldap/check`: an unsaved configuration
  envelope; verifies TLS, service bind and search-base readability.
- `POST /api/v1/admin/authentication/ldap/trial`: the envelope plus directory
  username/password; tests authentication and group admission without creating
  accounts, links or sessions. Requires a local administrator password session.

Directory credential requests require same-origin JSON over HTTPS, allowing
loopback HTTP only for development. Returned errors do not contain credentials
or raw directory failures. Both protocols use the choice endpoints
`/api/v1/auth/identity/{complete,resolve,cancel}`.
The existing personal unlink route applies to both protocols.
