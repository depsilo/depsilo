# Backend guide

These instructions apply under `internal/`. Read the root `AGENTS.md` first.

## Find the owner

List every package with its one-line purpose:

```bash
go list -f '{{.ImportPath}}: {{.Doc}}' ./internal/...
```

`make lint` fails when a package has no package comment. These boundaries need
more than one line:

- `server`: constructs and closes the runtime; keep lifecycle ordering here.
- `config`: config schema, precedence, validation, and durable file updates.
- `db`: SQLite schema, migrations, and repositories.
- `adapter`: protocol-specific request parsing, keys, freshness
  classification, and rewrites.
- `cache`: shared streaming hit/miss behavior and storage interface.
- `upstream`: live pools, selection, health, and registry mutation.
- `api`: public/Admin HTTP interfaces and permission groups.
- `quarantine`, `blocklist`, `tamper`, `rules`, `security`: supply-chain
  decisions with distinct semantics; do not collapse their audit behavior.

The runtime flow is documented in `docs/development/architecture.md`.

## Backend invariants

- Stream large responses and close every body on all paths.
- Preserve native-client signature and checksum semantics.
- Cache keys must isolate ecosystems, projects, extra indexes, and variants.
- A cache hit must not contact the Upstream; an inflight follower must observe
  the same committed representation as the leader.
- Freshness comes from the key (`packagekey.Classify`), never from
  `expires_at` alone: an immutable entry never expires and never contacts an
  Upstream while cached.
- Bytes that fail a declared digest are never committed to the cache; they
  may still be delivered to the client that requested them.
- Fail closed for authentication, authorization, config validation, and
  revocation. Preserve documented availability behavior for transient Upstream
  and cache-storage failures.
- Ordinary Upstreams are database-authoritative after bootstrap; rows with
  `builtin = true` follow the running release's defaults until an operator
  changes their identity fields or deletes them. Docker registries and extra
  indexes remain config-authoritative.
- SQLite and process-local coordination imply one active instance per state
  directory/database.
- SQLite write transactions begin IMMEDIATE (the DSN in
  `internal/db/repository.go` sets `_txlock=immediate`): a transaction holds
  the write lock from BEGIN to COMMIT while `busy_timeout` queues every other
  writer. Keep each to database work through its own `tx`, and run it once. A
  transaction that only reads begins with `db.ReadOnlyTx()`.
- New background work must be owned by the server runtime and stop on context
  cancellation.

## Tests

Keep behavior tests beside the owning package. Use the interface as the test
surface and avoid exporting internals only for tests.

An HTTP response body is a type in `internal/api/contract` (rules in its
`doc.go`); run `make generate` after changing one. `gin.H` is only for error
bodies, which carry `code` and `message` (`internal/api/error_body_test.go`).

`make lint-go` runs staticcheck (`staticcheck.conf`) and fails on any function
deadcode finds unreachable from the binaries and tests. Both tools are pinned
in `tools/go.mod`, outside the product module. Delete unreachable code rather
than keeping it for a hypothetical caller; suppress a staticcheck finding only
with a `//lint:ignore <check> <reason>` directive.

```bash
go test ./internal/<module> -run TestName -count=1
go test -race ./internal/<module> -count=1
make test-integration
make verify
```

In a fresh checkout or worktree, run `make prepare-go` once before `go test` or
`go build`, and pass `./cmd/... ./internal/...` rather than `./...`;
`docs/development/testing.md` explains why.

Protocol changes also need the matching `make test-docker-<ecosystem>` when a
networked real-client run is in scope. See `docs/development/testing.md`.
