# Cascade deployment (multi-level cache)

Cascade lets one Depsilo node fetch through another Depsilo node instead of
going to the internet directly. The child keeps its own cache, the parent
keeps a second-level cache, and clients still talk only to their nearest
node. This turns "every device downloads the same artifact over the WAN" into
"the first device fills the parent cache; later devices read from it at LAN
speed."

The design and its boundaries are recorded in
[ADR-0006](adr/0006-cascade-cache-peering.md). This page is the operator
guide.

Cascade requires a network path to a parent. Delivery into an isolated network
is a separate workflow: a signed [transfer bundle](distribution.md#transfer-bundles)
carries a dependency set to an instance in [isolated mode](distribution.md#isolated-mode),
which serves it without a parent
([ADR-0008](adr/0008-dependency-cache-and-distribution.md)).
The direct-upstream fallback below applies only where public internet access
is permitted; it is not a way to connect an isolated network.

## Topology

```text
laptop (child) ─┐
                ├─► home server (parent, has the fast WAN path) ─► registry
build box (child)┘
```

Every node still runs its own database, policy, and cache. Cascade only shares
cache results. A chain of three or more levels works when each intermediate
node has the same upstream source URL configured through its own peer; a node
without a matching binding fetches directly.

## Pair two nodes

Pairing sets up a parent and a child in two pastes, without a restart on
either side.

1. On the parent, open **Admin → Upstreams → Cascade → Be a parent**, check
   the address children reach it at (the page proposes the browser's address;
   a loopback address works only on the same machine), and choose
   **Generate pairing code**. The first code turns cascade on and creates the
   shared token. From a shell: `depsilo cascade pair --url http://<parent-address>:23333`.
2. On the child, open **Join a parent**, paste the code, and choose **Join**.
   From a shell: `depsilo cascade join <code>`.

Joining first checks that the parent serves the relay and accepts the token,
and refuses the node's own code. It then adds the parent, turns cascade on
with a token of the child's own, turns on `allow_insecure_http` when the parent
uses plain HTTP on another host (and says so), and routes every direct
upstream through the parent, except upstreams on a loopback, private, or
local-only address, which the parent cannot reach for the child. Pass
**Fetch every upstream through the parent** off (`--no-route-all`) to bind
upstreams yourself.

The code carries the shared token: anyone who holds it can fetch through the
parent. Share it like a password. Both CLI commands need an administrator
token (`DEPSILO_TOKEN`).

A parent on an overlay network (`100.64.0.0/10`) still needs that range in
`[egress] private_ranges` on the child; joining reports the refused dial.

## Direct fallback

`[cascade] direct_fallback` (default `true`) keeps a child working while its
parent cannot serve: when the parent is unreachable, does not serve the relay
(cascade off), rejects the token, detects a loop, or cannot reach the origin
itself, the exchange goes to the origin directly through the child's normal
egress. After such a failure the upstreams bound to that parent skip it for 30
seconds and then try it again. An origin's own answer relayed by the parent,
an error status included, is passed on as it is. The Cascade tab shows, for
each parent, whether exchanges through it work or why they currently fall
back. Set `direct_fallback = false` where the child must never reach origins
itself; exchanges then fail while the parent is down.

## Parent configuration

The parent must know which secret its children present. Everything else stays
as it is; the parent keeps proxying for its own clients normally.

```toml
[cascade]
enabled = true
# Shared across the mesh. Use a random value of at least 16 bytes; 32 is better.
token = "replace-with-a-random-shared-secret"
# Optional. Empty generates and persists an identity on first start.
# instance_id = ""
max_hops = 4
max_ttl = "168h"
# Needed only when a peer is reached over plain HTTP on a non-loopback host.
allow_insecure_http = false
```

The relay endpoint is `/_depsilo/relay/v1`; it answers 404 while cascade is
off. It requires the shared token,
rejects requests that re-enter this node, and refuses to fetch private
addresses unless the target is one of this node's configured upstreams.

## Child configuration

Define at least one peer, then bind one or more upstreams to it with `via`:

```toml
[cascade]
enabled = true
token = "replace-with-a-random-shared-secret"

[[cascade.peers]]
name = "home"
url = "http://192.168.1.10:23333"   # requires allow_insecure_http = true

# The URL is still the real upstream origin: cache keys, provenance, and
# health accounting keep their normal meaning. Only the egress path changes.
[[npm.upstreams]]
name = "via-home"
url = "https://registry.npmjs.org"
priority = 1
via = "home"

```

With `direct_fallback` (the default) the upstream reaches the origin itself
while the parent is down, so it needs no second, direct copy.

A parent on an overlay network such as Tailscale, Headscale or NetBird has an
address in `100.64.0.0/10`, which the child refuses until that range is
declared private with `[egress] private_ranges`; see
[upstream network egress](deployment.md#upstream-network-egress). A parent
behind proxy software in fake-IP mode serves its own configured upstreams as
any instance does, through the proxy software's TUN or
`[egress] upstream_proxy`, but relayed targets outside those upstreams still
need real DNS answers: the relay dials public addresses only, never a
fake-IP address.

Existing installations can bind an upstream to a peer in
**Admin → Upstreams** instead of editing `config.toml`; the peer list itself
stays in the configuration file because it carries addresses and secrets.
The **Admin → Upstreams → Cascade** tab shows the cascade state in effect: this node's role and instance ID, configured parents, which upstreams
egress through them, and any binding whose parent has been removed from the
configuration.

The same tab edits the cascade section directly on the page — no dialog layer:

- The page reads top to bottom as a live topology (clients → this node →
  parents → upstream, with each parent's fallback state), the inline
  configuration, the quick-connect card with pairing, and the upstream
  bindings table.
- The patch is written atomically into `config.toml`, preserving comments and
  every key outside `[cascade]` / `[[cascade.peers]]`.
- Fields and peer rows are edited inline; a sticky save bar appears only while
  there are unsaved changes and offers **Discard** or **Save**.
- Shared and per-peer secrets are write-only. The form never echoes a stored
  value; it shows whether one exists and offers an explicit clear action.
- Saving validates the whole result before writing. Removing a peer that is
  still referenced by an upstream (in the file or in the database) is refused
  so no upstream silently falls back to direct egress.
- A successful save takes effect at once: the relay endpoint, the parents,
  and the upstreams bound to them change without a restart. Only when a
  `DEPSILO_CASCADE_*` environment variable overrides the file does the page
  show **pending restart**.
- The API enforces the operator's write role. The page also checks the file
  itself: when the account is read-only or `config.toml` is not writable, the
  fields are disabled and the reason is shown inline. A write that races a
  permission change still fails closed with `409 CONFIG_READ_ONLY`.
- The **Upstreams using a cascade egress** table can rebind an upstream with a
  single select (direct or one of the running peers). That path changes only
  the database binding and applies immediately, without a restart.

The **Quick connect** card holds the pairing steps above (**Join a parent**
and **Be a parent**) and a link to the client connection guide.

## Operational notes

- **Cache semantics.** The child sends each entry's class. An artifact is
  sent without a TTL, and the parent keeps it until LRU evicts it. An index
  carries the child's metadata TTL, which the parent clamps to
  `cascade.max_ttl`, so a parent cache hit never serves metadata longer than
  the child's own policy allows. The child also sends up to four digests it
  holds for an artifact (`X-Depsilo-Relay-Digest`); the parent verifies its
  download against them, checks its cached copy's SHA-256, and never caches a
  mismatch. The parent answers a child's matching `If-None-Match` with `304`
  itself. After a child purges a package, its next fetch of each purged file
  within a day asks the parent to revalidate (`Cache-Control: no-cache`).
- **Observability.** Relayed entries appear in the cache tables with adapter
  type `relay` (`relay-v1/index/...`, `relay-v1/artifact/...`). The
  `X-Depsilo-Relay-Cache` response header reports `HIT`, `MISS`, or
  `BYPASS`; `X-Depsilo-Instance` identifies the relaying node. Prometheus
  counters distinguish direct and peer transport; see the measurement scope
  below.
- **Credentials.** Upstream credentials are stripped before crossing a peer.
  If a peer must forward them, set `forward_credentials = true` on that peer
  and treat the peer as fully trusted; it can read every forwarded credential.
- **TLS.** Prefer HTTPS peer URLs, from
  [certificate files](deployment.md#https-from-certificate-files) on the peer
  or a TLS reverse proxy. Plain HTTP on a
  LAN exposes the shared token and all cached content to the path; the
  configuration requires the explicit `allow_insecure_http` opt-in for
  non-loopback hosts.
- **Unsupported.** Docker's OCI routes are not cascaded. Only GET/HEAD
  exchanges are relayed; current package protocols use nothing else.
- **Enforcement.** The child applies package rules, quarantine, and
  provenance to what it serves. The parent's relay path is a cache and egress
  accelerator and does not re-evaluate the child's policy.
- **Scale.** Cascade does not parallelize one artifact across multiple WAN
  paths. It removes duplicate WAN downloads and serves cached bytes at LAN
  speed.

## Verification

1. On the parent, confirm `cascade relay enabled` in the startup log and open
   Admin → Upstreams to see the peer list via the API.
2. On a child, request a package twice. The first request logs a relay fetch;
   the second is served from the child cache.
3. Query the parent cache for `adapter_type = 'relay'` rows, or request the
   same target through the relay a second time and check for
   `X-Depsilo-Relay-Cache: HIT`.
4. Misconfigure a loop (bind the parent's upstream back to the child) and
   confirm the request fails with `508` instead of recursing.

## Measure reuse across nodes

`/metrics` exposes process-lifetime counters:

| Metric | Meaning |
| --- | --- |
| `depsilo_upstream_response_bytes_total{route="direct"}` | Upstream response-body bytes read through a direct transport |
| `depsilo_upstream_response_bytes_total{route="peer"}` | Response-body bytes received through a cascade peer |
| `depsilo_upstream_exchanges_total{route="direct"\|"peer"}` | Eligible upstream GET responses on each transport |
| `depsilo_upstream_redirect_response_bytes_total{route="direct"\|"peer"}` | Subset of upstream bytes from observed 3xx redirects, excluding 304 |
| `depsilo_upstream_redirect_exchanges_total{route="direct"\|"peer"}` | Subset of exchanges that returned an observed redirect |
| `depsilo_upstream_background_response_bytes_total{route="direct"\|"peer"}` | Subset of upstream bytes no client request carried: reads after a client left, index refreshes, warmup, refreshes that outlived their requester |
| `depsilo_upstream_background_exchanges_total{route="direct"\|"peer"}` | Subset of exchanges no client request carried |
| `depsilo_service_response_bytes_total` | Bytes reported delivered to dependency clients; excludes relay responses |

Upstream counters cover GET responses with status below 400 and count actual
body reads, including partial transfers. They exclude HEAD/health probes,
error responses, automatically followed intermediate redirects, headers, and
TCP/TLS overhead. Reads can be after HTTP transport decompression, so these
are not encoded wire-byte measurements. They reset on process restart. A cache hit adds no upstream
exchange or bytes. The parent's relay fetch is included, even when no ordinary
package request reaches that parent. A parent writes no access-log rows for
relay requests, so its Admin Overview, rollups and saving leave out both what
it fetched for children and what it served to them; these counters are where
a parent's relay traffic shows.

A fresh PyPI child may still look up an upstream redirect before reaching a
wheel already held by its parent. Relay deliberately does not cache Location
responses; its cache-fetch and pass-through paths can each contact that URL.
Those real exchanges remain counted. Redirect counters are subsets of the
totals, not additional bytes to add to them. Reusing artifact content therefore
does not guarantee zero origin requests or disconnected operation.

`direct` describes the configured transport, not the public internet: it can
also be a private mirror or a configured HTTP proxy. For a public-bandwidth
claim, identify the internet edge in the actual topology and measure there.
Do not add together each node's cache-savings estimate. Existing Dashboard
`origin` statistics remain the aggregate of both routes; historical rows do
not gain a retroactive direct/peer split.

For repeatable native npm/PyPI verification, use the
[controlled benchmark](../testground/README.md#controlled-cache-and-cascade-evidence).
It creates fresh disposable nodes, proves that a second cold child reuses the
parent, and retains per-node counters and install logs. No existing instance
or cache is reset. This verifies online cache reuse; it does not establish
offline dependency completeness.
