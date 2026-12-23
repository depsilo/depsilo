# Supply-chain controls

Depsilo applies supported policy decisions on dependency requests that pass
through the proxy. Coverage depends on the artifact identity and provenance
available to each ecosystem; it is not uniform across every install surface.
These governance controls are open source and independent: changing one does
not silently enable or disable another.

## Defaults

These are the defaults for a new instance, before operator configuration or
persisted policy is applied.

| Control | Default | Request behavior |
| --- | --- | --- |
| Known-malicious blocklist | On; `block`; downloads each served ecosystem's data when it is first used, then checks hourly | Refuses a matching imported advisory with `451 MALICIOUS_BLOCKED`. An ecosystem blocks nothing until its data has arrived. |
| Minimum release age | Off; all thresholds `0` | When enabled for a supported ecosystem, quarantines artifacts younger than its threshold. Default mode is `block`, with `fail_closed = true`. |
| Freeze / golden snapshot | Off; no active snapshot | When activated, refuses artifact versions outside the snapshot with `451 SNAPSHOT_BLOCKED`. |
| Tamper detection | On; alert-only | Records each artifact's first-seen SHA-256 and alerts once when a refill after eviction or purge brings different bytes; the new bytes are served. It is not a download-blocking gate. |
| Integrity verification | On; no switch | A download whose bytes do not match the digest its key, metadata or response declares is delivered but never cached; a corrupt stored object is fetched again. |
| Package allow / deny rules | No operator rules; unmatched requests allowed | Applies only the selectors and request surfaces supported by the Package Rule matrix. |
| Vulnerability auto-blocking | Safety-disabled for every ecosystem | OSV scan findings do not automatically create Package Rules. Reviewed manual rules remain available. |

A policy refusal means the request reached Depsilo. Cache hits, misses, policy
blocks and upstream errors have distinct outcomes in Quick Start's verify step, Admin and
request logs; a failed install alone does not identify which occurred.

## Known-malicious blocklist

The blocklist imports OSV `MAL-*` advisories for npm, PyPI, Cargo, RubyGems,
Composer, NuGet, Go and Maven. It accepts explicit affected-version lists and
all-version advisories. Bounded ranges without an explicit version list are
skipped; this is not a promise to enforce every OSV range or cover every
ecosystem.

### How the data arrives

Only the dataset ecosystems this instance serves synchronize: those with an
active adapter, plus PyPI when extra indexes are configured. The set is fixed
at startup. Each of them waits for its first use: the first artifact request
that reaches the blocklist check, on any route including project and
extra-index routes, or **Sync now** in Admin, activates it, and the activation
persists. Nothing is downloaded for an ecosystem this instance never serves or
never uses, and an isolated instance downloads nothing; its checks use the
data as last synced.

An activated ecosystem's first import streams only the `MAL-` members of OSV's
`all.zip`. Range requests locate them through the archive's central directory,
and they are applied in short transactions that also record where to resume,
so a restart, the restart after setup, or an archive that changes mid-import
continues from the last applied member instead of starting over. Where to
resume is recorded only together with the members before it, and the members'
location only once the search has found them: a search that fails or is
interrupted starts over, and so does a batch that could not be written, so the
import never skips a member and completes only once every member is stored.
An archive that is not sorted by member name is streamed whole and its other
members skipped. First-import sizes measured on 2026-12-10, probes and the
first change check included:

| Ecosystem | First import |
| --- | --- |
| npm | about 197 MB (its `MAL-` block is 196.6 MB of a 224 MB archive) |
| PyPI | 12.2 MB |
| RubyGems | 3.3 MB |
| NuGet | 0.56 MB |
| Cargo, Go, Maven, Composer | under 0.1 MB each |

All eight therefore cost about 213 MB once, a Python-only instance about
12 MB, and an unused ecosystem nothing.

After its import, each activated ecosystem checks OSV's change feed
(`modified_id.csv`) every `sync_interval` (default `1h`, minimum `15m`) with a
conditional, ranged request. An unchanged feed answers `304` with no body; a
changed one costs its newest lines and the advisory records that are newer
than the stored versions. When many records changed at once, the archive's
`MAL-` block is streamed again instead. Once a week the whole feed is read to
reconcile deletions. In steady state all eight ecosystems together download
about 2.5 MB a day, most of it npm's weekly feed read and its new records; a
Python-only instance about 0.25 MB. The sync counts these bytes itself, and
the Malware blocklist view in Admin shows them per ecosystem. They are not
package traffic: like the OSV scanner's requests, they stay out of the
Overview's upstream, background and saved figures and the Prometheus
upstream counters.

An advisory version is applied only when it is newer than the stored one, so
an older copy served by a cache never undoes a newer change, and a withdrawn
advisory stops blocking at the next check. An advisory that left the dataset
is deleted only after a complete, current feed omits it and its record
answers `404`. One run deletes at most 100 advisories or 1% of the
ecosystem's, whichever is larger; the rest are reported as held deletions
until an administrator runs **Full check**, which also lifts the cap.

No request waits for the sync. An ecosystem without imported data blocks
nothing, so its first requests after activation are served unchecked until
the import completes: seconds for most ecosystems, a few minutes for npm.
Use **Sync now** to download ahead of use. A failed or stale sync neither adds
nor removes rows: imported advisories keep blocking, and the other ecosystems
keep synchronizing. A failed ecosystem is retried after 1, 5 and 15 minutes,
then at the interval, and reports the kind of failure with a fix in Admin.
While the database cannot record an ecosystem's sync state, for example on a
full disk, the sync keeps that ecosystem's schedule, with these delays, in
memory and warns about it in the log at most once a day. An import that
receives an older copy of the change feed than one it has already read, from a
lagging cache or mirror node, asks again after a minute.

### Source and proxy

The source is `https://osv-vulnerabilities.storage.googleapis.com` unless
`supply_chain.blocklist.mirror_url` names a copy with the same per-ecosystem
layout: `{Ecosystem}/modified_id.csv`, `{Ecosystem}/{ID}.json` and
`{Ecosystem}/all.zip`, where `{Ecosystem}` is OSV's directory name (`npm`,
`PyPI`, `crates.io`, `RubyGems`, `Packagist`, `NuGet`, `Go`, `Maven`). A
mirror without the change feed runs `archive_only`: each check asks for
`modified_id.csv`, which costs one small request while it answers `404`,
then sends a conditional `HEAD` for the archive and streams its `MAL-` block
again when it changed, about 197 MB for npm each time. Advisories that
disappear are never deleted. An `archive_only` ecosystem is checked every 24
hours, or every `sync_interval` when that is longer, and at once on
**Sync now** or a restart. A `404` for `modified_id.csv` only fails the check:
the ecosystem keeps its data and its feed and retries like any failure. It
switches to `archive_only` only once no check has read the file for 24 hours,
at least three checks in a row have failed and the last two were answered
`404`, so a mirror being updated, or a CDN or proxy that answers `404` for a
while, does not switch it. When the feed answers again, the ecosystem returns
to it at its next check with a full check, which also applies the deletions
the archive could not show. A mirror without
the archive runs `records_only`: the import reads the feed and fetches every
record. Credentials in `mirror_url` are never logged, stored or shown;
plain `http` logs a warning at startup.

The blocklist sync and the OSV vulnerability scanner each choose a proxy once
at startup, in this order:

1. their own key, `supply_chain.blocklist.proxy` or `security.proxy`;
2. `[egress] upstream_proxy` (or `DEPSILO_EGRESS_UPSTREAM_PROXY`): its
   `no_proxy` entries and loopback hosts stay direct, and that answer is
   final;
3. `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` from the environment, used only
   for an `http` or `https` proxy URL. Any other value is ignored with a
   startup warning that names the variable but never shows its value; a user
   name or password in it must be percent-encoded, as `%2F` for `/`;
4. a direct connection.

The two proxy keys, `mirror_url`, `security.osv_api_url` and `sync_interval`
are validated when the configuration loads, so a value such as
`127.0.0.1:7890` stops startup with the key named and the `http://` form
suggested. Both clients use the Upstream connection guard, with
`allow_fake_ip` and `private_ranges`. A blocklist request waits at most two
minutes for more data, and no request transfers more than one 8 MiB range of
the archive, a 1 MiB range of the feed, or one record, so slow links and
buffering proxies keep making progress. Where storage.googleapis.com is
unreachable, as in mainland China, set `[egress] upstream_proxy` once, which
carries Upstreams, the blocklist and the scanner, or point `mirror_url` at a
reachable copy.

### Unproven identities

PyPI legacy archives and RubyGems gems resolve identity through their registry
indexes while the dataset covers that ecosystem. Those upstreams should
therefore serve the corresponding index metadata. PyPI reads the project
index through its cache, so an archive that is already cached stays available
while the upstream is unreachable. When the index cannot prove an artifact's
identity:

- with a positive minimum release age for that ecosystem, the artifact is
  refused with `451 QUARANTINED`;
- otherwise it is checked under every reading of its filename (each hyphen
  split whose version is valid, and a platform gem's base version). It is
  refused only when a reading is a known-malicious version that no override
  exempts (`451 MALICIOUS_BLOCKED`, or a warning in `warn` mode), or when
  snapshot-only mode is active and no reading is in the snapshot
  (`451 SNAPSHOT_BLOCKED`), which includes a filename without a reading,
  such as a Windows installer's. Otherwise it is served; without a reading,
  the blocklist has nothing to check.

### Mode and overrides

The blocklist has its own `block` / `warn` mode. `warn` serves matching requests
and records `malware_warned`. In block mode, neither the release-age allow-list
nor a quarantine approval bypasses malware: an administrator must create a
reasoned, audited override, which expires after 24 hours.

## Minimum release age

Enable `supply_chain.min_release_age_enabled` and set a positive threshold for
each selected ecosystem. Keep `min_release_age.default = "0"`: with the gate
enabled, a positive default or an unsupported positive ecosystem threshold is
a startup error. Listing an unsupported ecosystem in an acknowledgement array
does not add implementation support.

There are three different timestamp guarantees:

| Capability | Meaning | Operator acknowledgement |
| --- | --- | --- |
| `source_bound` | Registry metadata binds the artifact identity, timestamp and serving upstream. | No additional acknowledgement |
| `approximate` | The serving upstream supplies a weaker timestamp, usually the artifact's `Last-Modified`. | Add the ecosystem to `supply_chain.approximate_sources` |
| `observed` | The clock starts when this instance first observes the exact digest, not when its publisher released it. | Add `docker` to `supply_chain.observation_sources` |

Current ecosystem coverage is:

| Ecosystem | Capability | Timestamp and important limitation |
| --- | --- | --- |
| npm | `source_bound` | Packument `time[version]`, carried in the authenticated tarball reference. |
| PyPI | `source_bound` | PEP 691 JSON simple-index `upload-time` from the upstream declaring the artifact. HTML-only metadata cannot supply this provenance. |
| Composer | `source_bound` | The p2 entry's own `time`; client fallback limits enforcement as described below. |
| NuGet | `source_bound` | v3 registration `published` for the package version; the 1900 unlisted sentinel counts as missing provenance. |
| Cargo | `source_bound` | Sparse-index `pubtime` with the exact version and `cksum` identity. |
| RubyGems | `source_bound` | Compact-index `created_at` and checksum for the exact `.gem`; ambiguous filenames cannot establish provenance. |
| Conda | `approximate` | The exact artifact's `Last-Modified`. |
| CRAN | `approximate` | Current source tarballs use DESCRIPTION `Date/Publication`; archives and binaries use `Last-Modified`. The ecosystem still requires approximate acknowledgement. |
| Maven, Alpine | `approximate` | The exact artifact's `Last-Modified` from the configured upstream. |
| Helm | `approximate` | Identity is resolved from the same upstream's `index.yaml`, then the exact chart supplies `Last-Modified`. |
| Docker | `observed` | Resolve a tag to a digest, record its first observation, and fetch the manifest pinned to that digest. Unseen digests remain quarantined until the threshold passes. |
| Go, APT, Hugging Face | Unsupported | Positive thresholds are rejected while the gate is enabled. |

With an active threshold and the default block/fail-closed settings, missing
provenance is refused, including PyPI HTML-only metadata, missing Cargo times
and Docker registries that omit the required digest. The age policy supports
`warn` mode for observation without refusal; it does not change the independent
blocklist or snapshot mode. First-observation age is not release age, and an
upstream `Last-Modified` header is not proof of the publisher's release time.

A threshold table alone never enables the gate:
`supply_chain.min_release_age_enabled` defaults to `false`. See the
[provenance implementation record](specs/2026-10-06-min-release-age-provenance.md#implementation-status)
for the binding details and rollout evidence.

## Composer fallback

Composer can fall back from a refused mirrored distribution to its original
distribution URL after a `451`. Depsilo's gate then provides best-effort
blocking and an audit trail, not guaranteed prevention of that install.
Hard enforcement also requires controlling direct client access to the origin.
Source-bound metadata alone does not prevent a client from bypassing a proxy.

## Package rules and vulnerability findings

Use the [Package Rule capability matrix](package-rules.md#supported-selectors)
as the authority for package names, exact versions, ranges and request-path
limitations. Unsupported surfaces do not acquire guessed identities. The
[policy test endpoint](admin-control-plane.md#package-policy-test) explains the
winning rule without changing policy.

OSV vulnerability scanning has its own [identity coverage](package-rules.md#automatic-osv-scan-identities).
It is distinct from the malicious-package blocklist. Automatic conversion of
OSV affected intervals into allow/deny selectors is
[safety-disabled](package-rules.md#automatic-vulnerability-blocking), because
the supported selector grammar cannot represent those intervals losslessly.

Findings are matched by package, not by the cached version: a listed advisory
may only affect versions this instance never served, so check its affected
ranges before acting. Severity comes from the advisory's CVSS v3 vector, scored
with the CVSS v3.1 base-score formula. Advisories without a v3 vector use
GitHub's qualitative rating when present, without a numeric score (CVSS v4
vectors are not scored); the remainder, such as Go vulnerability database
entries, stay `unknown`. Severity suggestions list scored advisories only.

The periodic scan lists advisory IDs through OSV's batch endpoint and fetches a
package's complete records only when the listing names an advisory that is
new, changed, or stored by an older parser. A failed fetch keeps the stored
records and retries on the next scan.

## Snapshots and tamper detection

A golden snapshot is a named set built from recorded artifact identities and
first-seen hashes. It can be promoted, exported, imported and explicitly
activated in Admin. Activation enforces membership before release-age checks;
it does not bypass malware decisions. Missing membership or a failed
membership lookup is refused. Metadata remains discoverable.

A snapshot admits the files it pins and the other files of the same release in
the same repository, such as another architecture. A file whose name shows no
package and version, such as an APT source package or a Helm chart named
`app-latest.tgz`, is admitted only if the snapshot pins that very file.

A Docker tag moves, so a snapshot pins digests only. When a minimum release age
covers Docker, every pull is checked by its digest. Otherwise a pull by tag is
refused while a snapshot is active, and a pull by digest is served unchecked.

Snapshot manifests contain metadata and hashes, not artifact bytes. Importing
one does not populate the cache or make every download available offline.
Imported hashes seed tamper baselines; membership enforcement is not a
byte-for-byte verification gate. See the [snapshot format and API](specs/2026-10-06-freeze-snapshot.md#export--import).

Tamper detection records each artifact's SHA-256 when it is first
downloaded. Cached artifacts never expire and are not downloaded again in the
background, so the first-seen bytes are what clients receive until LRU
cleanup or a purge removes them. When a refill after eviction or purge brings
different bytes, Depsilo raises one `tamper_detected` alert per new hash and
serves and caches the new bytes; the first-seen hash stays the baseline.
Files that mirrors legitimately rebuild (Composer dists, CRAN binaries, Maven
checksum sidecars) are tracked without alerts. Detection is alert-only, and a
first-seen hash is not independent authenticity proof; to refuse a changed
version, block it with a package rule.

Integrity verification is separate and always on. A download is checked
against every digest Depsilo already has for it: the digest in its cache key
(PyPI files, APT by-hash indexes, Docker blobs and manifests), the metadata of
the request (npm `integrity`, the PyPI file hash, resolved Cargo and RubyGems
checksums, a cascade child's digests) and the response (Hugging Face
`X-Linked-Etag`). Bytes that do not match are still delivered, because the
native client checks the same digest, but they are never cached, and an
`integrity_mismatch` event and critical webhook name the Upstream. A cached
object is checked against its stored SHA-256 each time it is served; a
corrupt one is dropped and fetched again on the next request.

Go modules have a client-side check as well. Depsilo relays the go command's
checksum-database requests (`/go/sumdb/`) to its Go Upstreams and does not
validate the answers; the go command verifies them with the database's public
key. Keep `GOSUMDB` at its default. When no Go Upstream mirrors the database,
or none can be reached, Depsilo answers `404` to the go command's `supported`
probe and the go command contacts the database directly.

## Configuration and operations

Use [`config.example.toml`](../config.example.toml) for the full schema:
`[supply_chain]` and `[supply_chain.min_release_age]` control age policy;
`[supply_chain.blocklist]` controls malware sync and decisions;
`[supply_chain.tamper_detection]` controls first-seen hashes and tamper
alerts; integrity verification has no switch.
These file settings load at startup and require a restart to change.

Admin provides package rules, quarantine events and approvals, malware sync
status and overrides, and snapshot lifecycle operations. The Malware
blocklist view lists every dataset ecosystem with its state (not served,
waiting, queued, downloading with its percent, current, failing, or isolated),
advisories and entries, the time its data is current to, its last and next
check, the bytes downloaded, held deletions, and for a failure a fix chosen by
its kind, such as setting `[egress] upstream_proxy` when the source is
unreachable. **Sync now** checks every served ecosystem, and **Download now**
or **Retry now** one; **Full check** and applying held deletions ask for
confirmation first. Their durable state
is separate from the startup configuration; see [Admin authority](admin-control-plane.md#authority).
Review the [threat model](threat-model.md) for accepted limits and
[SIEM audit routing](siem-audit-routing.md) for forwarding decisions and alerts.
