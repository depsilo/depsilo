# Python offline serving: activation, routing and isolation

**Date:** 2026-11-30

**Status:** Decisions 1–4 chosen by the owner on 2026-11-30. Activation,
serving and isolated mode are implemented (implementation order steps 1–3),
on master since 2026-12-01, and documented in
[distribution.md](../distribution.md#activate-and-serve). Two manual
disconnected-install runs passed, the second from a set built by `prepare`
(see [Acceptance](#acceptance)); the export-side release-age notice and the
negative fixture runs are not done.

**Authority:** [ADR-0008](../adr/0008-dependency-cache-and-distribution.md).
Implements the "Local Python serving" and "Disconnected install" gates of
[the first implementation contract](2026-10-26-python-offline-distribution.md),
which stays the parent document for scope, trust and acceptance.

## Problem

An isolated instance can import a signed full transfer bundle and verify it
([distribution.md](../distribution.md#transfer-bundles)), but the imported set
ends in `serving: false`. No route exposes it, nothing activates it from CLI or
HTTP, and `testground/offline-pypi` therefore has nothing to run against. The
bundle path is complete up to the point where it becomes useful.

This milestone makes an imported set installable with native pip on an isolated
network, with no fetch attempted by the serving path, and records the first
disconnected-install evidence.

## Current seams this builds on

- `distribution.Store.Activate` and `Active` exist but are internal. The active
  pointer is per set **name** (`distribution_active_sets`), so revisions of one
  name are mutually exclusive and an older revision can be re-selected.
- `Active` re-hashes every object of the set on each call. That is correct for
  activation and unusable on the request path.
- `cache.Storage` has no ranged reads. Reading a wheel's `METADATA` requires
  streaming the wheel to a temporary file.
- The manifest records filename, package, version, size and SHA-256 of wheels
  and optional `.whl.metadata` sidecars. It has no `Requires-Python`, yanked
  state or upload time.
- The PyPI adapter gates artifacts through
  `adapter.QuarantineGateWithProvenance`; a zero `PublishAt` fails closed when
  the release-age gate covers PyPI.

## Decision 1: where clients find the set

**Chosen: `/pypi/simple/` only; active sets are served ahead of the proxy.**
There is no per-set route. Clients use the index URL the Portal already shows,
on the connected and the isolated network alike.

Rejected: a per-set route `/pypi/sets/<name>/simple/` (alone, or alongside an
isolated-mode takeover of `/pypi/simple/`), because every client would need a
set name or a second URL.

The precedence is **per project, never per file**:

- A project that appears in any active set is answered entirely from the
  active sets. Its index lists only their files; the proxy is not consulted
  for it, so a version missing from the set is missing to the client instead
  of silently fetched from the internet. This keeps the parent contract's rule
  that the imported view never fetches another source.
- A project in no active set is answered by the ordinary proxy on a connected
  instance, and with `404 NOT_FOUND` without dialing in isolated mode
  (Decision 3).
- Indexes are never merged: a covered project's page contains no proxied
  files, and an uncovered project's page contains no local files.
- The root project list `/pypi/simple/` is the proxy's list on a connected
  instance and the active sets' projects in isolated mode.

Consequences the owner accepted with this choice:

- On a connected instance, activating a set pins every project it contains for
  every client of that instance, including clients outside the declared
  workload. `depsilo distribution active` and the Portal show which projects
  are pinned by which set.
- The preparation-side completeness check (parent contract, step 3) cannot run
  against `/pypi/simple/` of a connected instance, because uncovered projects
  fall through. It runs on an instance in isolated mode, which is also where
  the disconnected-install acceptance runs.

Two active sets may both contain a project; its page lists the union of their
files. Two active sets that contain the same filename with different SHA-256
cannot both be active: activation refuses with `409 DISTRIBUTION_CONFLICT` and
names the file. The same filename with the same digest is shared content.

The route is also served under `/p/:slug/pypi/`, so project attribution and
SBOM recording keep working. Extra indexes are unaffected.

## Decision 2: how a set becomes active

**Chosen (A): explicit activation, with a one-step shortcut.**

```bash
depsilo distribution import python-v1.depsilo-bundle.tar --activate
depsilo distribution activate <set-id>
depsilo distribution deactivate <name>
depsilo distribution active            # active sets and their projects
```

- `import --activate` imports, verifies and activates in one command. Without
  the flag, import behaves as today.
- Rollback is `activate` on an older revision of the same name; the pointer
  switch is one SQLite transaction and never deletes the previous revision.
- `delete` of an active set keeps returning `ErrActive`; deactivate or select
  another revision first.
- The same operations are exposed as authenticated Admin HTTP endpoints for the
  CLI. No Admin UI in this milestone.

B: auto-activate every trusted import. One step fewer, but a bad bundle
replaces a working set immediately, and the parent contract says import never
activates on its own.

C: activation only, no shortcut. Most conservative; two commands per delivery.

## Decision 3: isolated mode

**Chosen (A): one explicit switch.**

```toml
[offline]
enabled = true
```

When enabled:

- `/pypi/simple/` serves only active sets; uncovered projects answer
  `404 NOT_FOUND` (Decision 1). Other ecosystems' package routes and extra
  indexes answer `503 OFFLINE_NO_UPSTREAM` without dialing.
- Background tasks that dial out do not start: Upstream and extra-index health
  checks, the blocklist synchronizer, the security scanner's feed sync, the
  upstream metadata producer and online license validation. Webhooks, SIEM
  forwarding and LDAP/OIDC keep running because their targets are inside the
  operator's network.
- `depsilo status`, `doctor` and the Portal status band report isolated mode,
  the active sets, and blocklist/advisory data as stale or absent with its age,
  instead of reporting sync failures.

B: automatic detection (no reachable Upstream at startup). Zero configuration,
but a temporary outage on a connected instance would change routing and
policy behavior; rejected as unpredictable.

C: no instance mode. Background tasks keep retrying and logging failures on an
isolated network, uncovered projects time out instead of failing fast, and the
Portal misreports health.

The switch is restart-managed configuration like `[distribution]`. The Setup
wizard can offer it later; this milestone adds only the config key.

## Decision 4: activated sets are exempt from the release-age gate

**Why imported files have no release time.** The draft manifest is an operator
declaration: `stage` accepts filename, package, version, size and digest, and
the bundle signs exactly that. Depsilo never looks up release times for staged
files, and the v1 transfer format has no field for them. With
`supply_chain.min_release_age_enabled = true` and a positive PyPI threshold,
every served file would be refused with `QUARANTINED`.

**Chosen by the owner: the importing side presumes the content compliant.**
The operator who prepared, exported and activated a set vouches for it, so the
minimum release age does not apply to files served from an active set. The
adapter passes the provenance kind `dependency_set`; the checker allows it
after the known-malicious blocklist and snapshot-only checks, which still
apply, as do package rules. The age check belongs on the exporting side:
export should report files that its own release-age policy would hold back, as
a notice that does not block the export (implementation order step 4).

Rejected: carrying signed release evidence in a new bundle format (proposed
first; the owner preferred the simpler presumption), and treating the import
time as the release time.

This replaces the parent contract's rule that imported content cannot relax
current policy, for the release-age gate only.

## Serving contract

The PyPI handler for `/pypi` first asks the current generation whether the
requested project (or file) belongs to an active set. If so, a separate local
view in `internal/adapter/pypi` answers it; that view depends on a small
interface implemented by `internal/distribution` and receives no Upstream
selector, no `cache.Manager` and no HTTP client. Only an uncovered project
reaches the existing proxy code, and in isolated mode it is answered before
the proxy is reached. The local view's lack of a fetch path is the primary
no-fetch guarantee; a server-level test asserts zero dial attempts.

**Generation.** Activation computes an immutable serving view of all active
sets (project → files with digest, size, `Requires-Python`, metadata digest)
and stores the derived rows. The handler reads an in-memory generation that is
replaced atomically after each committed pointer change. One index response
comes from one generation.

**Activation checks**, under the store lock: full content verification (the
existing `verify`), every `.whl.metadata` object pairs with a wheel in the same
set, wheel filenames parse with package and version matching the manifest,
`Requires-Python` taken from the metadata sidecar, else from the wheel's
`.dist-info/METADATA` via a bounded temporary file, and
the cross-set conflict check. Any failure leaves the previous generation
serving.

**Index.** PEP 503 HTML and PEP 691 JSON with the adapter's existing content
negotiation and PEP 503 name normalization. Each file advertises
`#sha256=<digest>`, `data-requires-python`, and `data-dist-info-metadata` /
`data-core-metadata` (`core-metadata` in JSON) when a sidecar exists. There is
no `upload-time` or `yanked`, because the v1 manifest carries neither.

**Files.** URLs are generated locally as
`/pypi/files/_dist/<set-id>/<sha256>/<filename>`, beside the existing
`_external` references; no instance-signed references are needed because the
path is content-addressed and checked against the active generation. A file
is served only if its set is active in the current generation; after a switch
an old URL answers `404 DISTRIBUTION_SET_INACTIVE` and a retried install
fetches the new index. Bytes stream from distribution storage through a reader
that holds back the last byte until length and SHA-256 match; a mismatch ends
the response short of its `Content-Length` and is logged. It never falls back
elsewhere and does not change the set's catalog state; `verify` does.

**Failures** have specific codes: unknown project or file `404 NOT_FOUND`,
inactive set `404 DISTRIBUTION_SET_INACTIVE`, missing or mismatched content
`500 DISTRIBUTION_CONTENT_INVALID`, storage unavailable
`503 DISTRIBUTION_STORAGE_UNAVAILABLE`, policy refusal `451` with the
existing codes.

**Access log.** Deliveries are logged under the `pypi` ecosystem as hits with
upstream `distribution:<name>@<revision>`: no Upstream was contacted, which is
what a hit means in the access log.

## Acceptance

| Gate | Evidence |
| --- | --- |
| Activation | Conflict, incomplete content, missing metadata pair and mismatched filename refuse activation and keep the previous generation; rollback re-selects an older revision; restart restores the same generation |
| Serving | HTML and JSON index tests; metadata and `Requires-Python` attributes; inactive-set, missing-file and storage-error codes; corrupt object never delivered complete |
| Precedence | On a connected instance a covered project never reaches the Upstream, including a version absent from the set; an uncovered project is proxied; deactivating restores proxying |
| No fetch | Server test with isolated mode and a dialer that fails the test on any connection, covering covered and uncovered projects, files, missing files, policy-denied requests and the background tasks |
| Policy | Files of an active set pass the release-age gate and still return 451 for a blocklist match; wheels and sidecars both pass the gate |
| Export notice | Export reports files its own release-age policy would hold back without refusing the export |
| Disconnected install | `testground/offline-pypi/run.py` against an instance that imported and activated a bundle exported from a second instance; evidence directory recorded |
| Negative completeness | Bundle lacking a dependency wheel, a wrong-platform wheel, and a missing sidecar each fail the fixture with pip's error, with empty client caches |

The disconnected-install run is network-dependent and lives with the other
`testground` runs, not in `make verify`.

**Run on 2026-11-30 (manual, branch `feat/offline-serving`).** The fixture's
eight pinned wheels were downloaded with `pip download --only-binary :all:
--require-hashes` in the fixture image (directly from PyPI, not through
Depsilo), staged on a connected instance and exported with the CLI. A second
instance in a linux/amd64 container with `[offline] enabled = true`, no
Upstream configured and a trusted transfer key imported it with
`import --activate` through the CLI, was restarted, and was then moved onto a
Docker `--internal` network alone. `testground/offline-pypi/run.py` passed:
pip 24.0 on CPython 3.11.15 installed the exact closure, every artifact came
from the target origin, the native MarkupSafe import and `pip check`
succeeded, and the target logged eight wheel deliveries and no warnings. This
run is evidence for the disconnected-install gate only; it is not automated,
and the negative completeness runs remain open.

## Out of scope

Preparation from a requirements file (`depsilo distribution prepare`, added
2026-12-07 and documented in
[distribution.md](../distribution.md#prepare-from-a-requirements-file);
a second manual disconnected run passed with a set it built), incremental
transfer, the Admin UI, other ecosystems, offline import of
blocklist or advisory data, and serving sdists.

## Implementation order

1. Activation CLI/HTTP, derived serving rows, generation, conflict check.
2. Local view under `/pypi/` with per-project precedence: index, files, error
   codes, policy gate, access log.
3. `[offline]` switch: uncovered-project and other-route answers,
   background-task gating, status reporting, no-dial server test.
4. Export-side release-age notice.
5. Disconnected-install and negative fixture runs; docs and CHANGELOG.
