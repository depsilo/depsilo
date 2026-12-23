# Architecture

Depsilo ships one Go process with an embedded React application. The backend is
organized around protocol adapters feeding a shared cache and policy path; the
frontend is one web app whose public pages (Quick Start, Status) anyone can
open and whose management workspaces appear after sign-in
([ADR-0013](../adr/0013-one-web-app.md)).

## Startup flow

```text
cmd/depsilo/main.go
  -> internal/cli                 command parsing and lifecycle
  -> internal/server              composition root
  -> config + SQLite + storage    durable state
  -> upstream registry/pools      live routing state
  -> adapters + API router        HTTP interfaces
  -> background runtimes          health, retention, security, rollups
```

`StartServer` in `internal/server/server.go` owns construction and shutdown
ordering. A self-contained subsystem is opened by a function in its own file
beside it, such as `audit_runtime.go`, `blocklist_runtime.go`, `storage.go`, or
`extra_indexes.go`, which returns what the rest of startup reads. Avoid
creating runtime dependencies inside handlers when they belong in this
composition root.

## Package request flow

```text
package client
  -> Gin middleware (package rules, project token)
  -> ecosystem adapter (protocol identity, enabled supply-chain checks)
  -> cache.Manager
       -> hit: storage + SQLite metadata
       -> miss: selected Upstream -> streamed response -> durable cache commit
  -> access/audit observation
```

The adapter interface hides protocol-specific URL parsing, metadata rewriting,
cache-key construction, and the digests a request declares.
`packagekey.Classify` decides from the key alone whether an entry is
immutable (never expires) or revalidated metadata. `cache.Manager` owns shared
hit/miss, streaming, coalescing, conditional revalidation, stale fallback,
LRU retention, and integrity verification at fill and hit. An adapter whose
stored copy depends on the member that served it, such as an npm packument
bound to that member's provenance source, records the member with
`cache.WithSource`: its validators then go to that member only
(`cache.ConditionalHeadersFor`), and `cache.WithSourceCheck` refreshes a copy
of a source the pool no longer has before it is served.
`internal/upstream` owns live selection and health; adapters should not grow a
second selection implementation.

Large bodies must remain streamed. Metadata formats carrying repository
signatures or checksums must preserve the bytes required by the native client.

## HTTP surfaces

- Standard ecosystem routes are path-prefixed and are also registered under
  project-scoped paths where supported.
- Docker Registry uses the OCI `/v2/` protocol and is not a normal path-prefix
  adapter.
- PyPI-compatible extra indexes use separate routes and cache identities; they
  are not ordinary Upstream rows.
- `/api/v1` contains public, setup, auth, and Admin JSON interfaces.
- `/` and `/admin/*` serve the embedded SPA. Machine and package routes must
  fail as machine routes rather than silently returning `index.html`.

The self-describing route catalog at `/api/v1/discover` is preferable to
duplicating endpoint tables in new documentation.

## State authority

| State | Current authority | Runtime behavior |
| --- | --- | --- |
| Ordinary active Upstreams | SQLite | Registry publishes updates to subsequent requests |
| Docker registries and extra indexes | `config.toml` | Restart-managed |
| Editable settings | `config.toml` | Some apply immediately; others require restart |
| Users, tokens, package rules, audit | SQLite | Handler-specific live behavior |
| Minimum-release-age thresholds, blocklist/tamper settings | `config.toml` | Loaded at startup; restart to change |
| Package objects | Local filesystem or S3 | Coordinated by cache metadata in SQLite |
| Compiler cache objects | Separate local/S3 area | Separate capacity and credentials |
| Dependency sets | SQLite catalog + dedicated local directory/S3 bucket | Explicit upload or `prepare`, verification, signed bundle export/import, deletion, and reclamation; activating or deactivating a set changes what `/pypi/simple/` serves to subsequent requests |
| Isolated mode (`[offline]`) | `config.toml` | Loaded at startup; restart to change |
| Transfer signing key, trusted transfer keys | `config.toml` | Loaded at startup; restart to change |

See [Admin control plane](../admin-control-plane.md) before changing the
configuration/database seam.

## Frontend ownership

`web/src/App.tsx` mounts one lazy shell (`web/src/app/AppShell.tsx`) for every
browser path; `web/src/app/AppRoutes.tsx` holds the route tree inside the one
top bar (`web/src/admin/components/MainLayout.tsx`):

```text
/                 Quick Start   public
/monitor          Status        public
/admin            SetupGate     first-run setup gates this subtree only
  login           Login         inside the shell
  RequireSignIn   workspaces    'admin' access adds RequireAdministrator
/admin/auth/complete            SSO hand-off, bare, outside the shell
*                 shell 404
```

- The setup gate is a route element on `/admin/*` only. Quick Start, Status and
  the package routes work before first-run setup.
- The public pages are anonymous onboarding and service status. They read only
  `/api/v1/stats`, `/latency-series`, `/integration-prompt` and, without a
  token, `/setup/status`, and must not expose Admin records or operational
  history. Signed in, Quick Start adds a lazy verify step
  (`web/src/public/quick-start/verify/`) that reads onboarding status.
- `web/src/lib/session.ts` owns the session (`useSession()`: anonymous,
  checking, unverified, signed-in). The bar shows management tabs, the gear
  and the account menu only for a resolved principal; sign-in, sign-out and
  session expiry call `clearPrivateQueries`, which keeps the public query
  roots so the public pages never blank.
- The management workspaces are the authenticated control surface. Routes,
  public ones included, come from `web/src/admin/routes.ts` (each with an
  `access` level); do not duplicate their paths in navigation code.
- TanStack Query owns server state. Mutation and stale-data behavior should be
  tested through visible outcomes, not React implementation details.
- Chinese and English keys are a parity-checked interface.

## Architectural constraints

- The supported runtime is single-instance. Process-local locks and budgets are
  not distributed coordination.
- SQLite is the only current database implementation.
- General artifact hosting is future intent, not permission to overload proxy
  interfaces. Record the new seam and migration contract in an ADR first.
- [ADR-0008](../adr/0008-dependency-cache-and-distribution.md) owns the current
  cache/distribution direction. The opt-in
  [dependency-set catalog](../distribution.md) retains and verifies declared
  content, exports and imports signed full transfer bundles, and serves
  activated Python sets to pip on `/pypi/simple/`, also in the isolated
  `[offline]` mode. Release qualification runs a disconnected native pip
  install; incremental delivery and negative native-client runs are planned.
  Existing snapshot and backup formats do not transfer artifact bytes.
  ADR-0006's relay and ADR-0007's identity decisions remain in force.
