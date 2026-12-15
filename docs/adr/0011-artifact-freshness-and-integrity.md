# ADR-0011: Artifacts Never Expire and Are Verified When Fetched

**Status:** accepted
**Date:** 2026-12-10
**Supersedes:** Decision 2 of [ADR-0006](0006-cascade-cache-peering.md) for
artifacts: a cascade parent no longer receives a TTL for them.
**Companion documents:** [deployment guide](../deployment.md#cache-freshness-and-eviction),
[supply-chain controls](../supply-chain.md#snapshots-and-tamper-detection),
[cascade guide](../cascade.md#operational-notes),
[threat model](../threat-model.md).

## Context

Until 0.16.0 every cached object expired: package metadata after
`cache.ttl_index` and artifacts after `cache.ttl_blob` (72 hours). An expired
artifact was downloaded again in the background on its next use, in full, to
check that the upstream bytes had not changed, and tamper detection compared
that download with the first-seen hash. On the constrained links Depsilo is
built for, this cost one full download of every used artifact per period and
bought little: native clients verify the digests they are given, and a
changed artifact still needed an operator to act. Files classified as
artifacts that are in fact mutable, such as APT `Translation-*` indexes,
`maven-metadata.xml` checksum sidecars and Go branch queries, were frozen at
their first bytes, because tamper detection refused their legitimate updates.

The owner's priority (2026-12-10) is availability first: verification, sync
or policy machinery must never make a usable package unavailable, except for
an explicit block such as a known-malicious entry or an operator rule.

## Decision

1. **Freshness comes from the key.** `packagekey.Classify(adapter, key)` puts
   every cache key in one of two classes, evaluated each time a row is read or
   filled. Nothing about freshness is stored except `expires_at`, and an
   immutable key ignores a stored expiry.
   - *Immutable*: version-pinned, content-addressed, commit-pinned or
     digest-bound files, such as a wheel, an npm tarball, a Go module zip of a
     canonical version, an APT pool file or by-hash index, a Docker blob or a
     Hugging Face file at a commit. They never expire and never contact an
     upstream while cached, even when every upstream is down.
   - *Revalidated*: mutable metadata. It is fresh for `cache.metadata_ttl`
     (5 minutes by default; renamed from `cache.ttl_index`) and is then
     revalidated synchronously with its stored `ETag` and `Last-Modified`; a
     `304` only extends it. A request waits at most 10 seconds and otherwise,
     as on a transient failure, receives the stale copy.

   Explicit blocks (blocklist, package rules, quarantine, snapshot mode) run
   before the cache lookup and still refuse cached bytes.
2. **Downloads are verified, fail-open.** Each download is checked against
   every digest the protocol already gives Depsilo: the address in its key,
   the metadata the adapter holds for the request (npm `integrity` or
   `shasum`, the PyPI file hash, a resolved Cargo or RubyGems checksum, a
   cascade child's digests) and the serving response (Hugging Face
   `X-Linked-Etag`). A match commits the row with its SHA-256. A mismatch is
   still delivered to the requesting client, whose native client verifies the
   same digest, but it is never cached: the staged object is discarded,
   waiting requests pass through to the upstream, and an `integrity_mismatch`
   event, a critical webhook and `depsilo_cache_integrity_failures_total`
   name the key, the upstream and the digest source. Upstream health is not
   lowered. Verification has no switch.
3. **Hits are verified against the stored hash.** A hit is read through a
   SHA-256 check that withholds its last 32 KiB until the digest matches. A
   corrupt or truncated object ends short of its `Content-Length`, its row is
   invalidated if it is still the one that was read, and the next request
   refills it.
4. **Tamper detection is a first-seen ledger and alerts only.** The first
   fill records the SHA-256. A refill after eviction or purge that brings
   different bytes raises `tamper_detected` once per new hash; the new bytes
   are served and cached. Files that mirrors rebuild (Composer dists, CRAN
   binaries, Maven checksum sidecars) are tracked without alerts.
   `supply_chain.tamper_detection.enabled = false` turns off the ledger and
   the alerts only; `immutable_threshold_seconds` is removed.
5. **Retention is LRU-only.** When usage reaches `cache.lru_threshold`,
   cleanup evicts the least recently used entries down to its target, so a
   busy cache settles between 80% and 90% full. `doctor`, the Overview and
   Attention warn only above the threshold plus five points. `depsilo flush`
   runs the cleanup now; `depsilo flush <ecosystem> <package>` and
   `POST /admin/cache/packages/purge` remove one package. `cache.ttl_blob` is
   removed.
6. **Cascade carries the class and the digests.** A child sends
   `kind=artifact` without a TTL for immutable keys, `kind=index` with its
   metadata TTL, and up to four digests in `X-Depsilo-Relay-Digest`. The
   parent keeps artifacts until LRU evicts them, verifies the digests, clamps
   index TTLs to `cascade.max_ttl`, answers a matching `If-None-Match` with
   `304` itself, and revalidates its copy on `Cache-Control: no-cache`, which
   a child sends with its next fetch of a file it purged in the last day.
7. **Background traffic is counted.** Upstream bytes that no client request
   carried (reads after a client left, a refresh that outlived its 10-second
   wait, index refreshes, warmup) reach the rollups and Prometheus as
   background traffic. The Overview's saving is net: client downloads minus
   every upstream byte, never below zero, and 0 for a period without a cache
   hit, since only a hit avoids an upstream read
   ([dashboard statistics](../admin-control-plane.md#dashboard-statistics-and-usage)).

## Consequences

- Each artifact crosses a constrained link once per instance, or once per
  cascade mesh, until LRU evicts it. Metadata costs one conditional request
  per key and `metadata_ttl` while it is in use.
- A file republished under the same name is noticed when its key or a
  declared digest changes, or on a refill after eviction; otherwise its
  first-seen bytes are served until eviction or a purge. Purge is the
  operator's tool for a known republish, and a package rule refuses one.
- Name-addressed files without a declared digest trust their first fetch;
  nothing re-checks them periodically.
- A Hugging Face repository that becomes private, gated or deleted is
  detected through ref resolution and API metadata revalidation; files that
  clients request directly by commit are served until eviction.
- Every byte read from an upstream appears in the figures. With
  `access_log.rollup_enabled = false`, background traffic is not stored.
- Configuration: `cache.ttl_index` becomes `cache.metadata_ttl`;
  `cache.ttl_blob` and `supply_chain.tamper_detection.immutable_threshold_seconds`
  are removed without a compatibility path, under the 0.16.0 reset.
- A cascade parent writes no access-log rows for relay traffic, so its
  Overview and rollups leave out what it fetched for children and served to
  them; its Prometheus upstream counters include those fetches.

## Interaction with the built-in Upstream groups

[ADR-0012](0012-built-in-upstreams-and-hugging-face.md) ships in the same
release; the two decisions meet in four places.

- **Retention order.** Every retention pass, the 5-minute capacity pass and
  a manual one alike, first applies the `[cache.ecosystem_share_percent]`
  shares at any total usage: an ecosystem that reaches the threshold
  percentage of its share gives up its own least recently used entries down
  to the target percentage of it. A capacity pass then stops below
  `cache.lru_threshold`; otherwise it, or a manual pass at any usage, evicts
  least recently used entries down to the target. Because artifacts never
  expire, the share is what keeps commit-pinned Hugging Face files within
  60% of the cache, and every percentage applies to the effective size,
  automatic by default.
- **Hugging Face files that do not fit.** A file larger than the Hugging Face
  share's target, or than the free disk space less 1 GiB, still streams
  without being stored, so Depsilo neither verifies nor keeps it; any other
  commit-pinned file is checked against `X-Linked-Etag` before it is cached.
- **Probes are not traffic.** The `HEAD` probes that measure a group read no
  body and count neither as client nor as background upstream traffic, as
  health probes never did.
- **Revalidation across a group.** A conditional request goes to whichever
  member the group selects, which may not be the member that filled the
  entry. That member judges the stored validators against its own copy: a
  `304` keeps the cached bytes, and an unknown `ETag` costs one full
  response. Declared digests and integrity checks apply to every member.

## Alternatives considered

- A longer or configurable artifact TTL: every period still costs a full
  download, and the setting has no correct value.
- Periodic `HEAD` rechecks of cached artifacts: a recheck interval, workers
  and per-file validator state for a small gain; mirror resyncs that change
  `ETag`s would turn the confirmations into full downloads.
- Aborting the client stream on a fill-time mismatch: verifying clients reach
  the same result either way, and for Hugging Face, whose client checks only
  the size, a misreading by Depsilo would make a usable model unavailable.
- Artifact freshness from upstream `Cache-Control`: mirrors disagree
  (proxy.golang.org marks immutable zips `max-age=10800`); protocol knowledge
  of the key is the authority.
- Background traffic as access-log rows: public statistics, MCP and
  onboarding count every row as a client request.
- A switch to disable integrity verification: with fail-open fills a false
  positive costs bandwidth, never availability.
- Lowering an upstream's health on a mismatch: repeated false positives would
  push a single-member pool out of selection; events and metrics identify a
  corrupt member instead.
