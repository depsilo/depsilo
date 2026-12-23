# Testing guide

Tests are organized by the seam they exercise, not by an ambition to run every
tool on every edit. Start focused, then expand to the smallest gate that covers
the changed interface.

## Test layers

| Layer | Command | Network | Purpose |
| --- | --- | --- | --- |
| Focused Go | `go test ./internal/<module> -run TestName -count=1` | No | One backend module interface |
| Static checks | `make lint` | No | Formatting, vet, staticcheck, ESLint, unused code, stale generated types, translations, and the references in these guides; seconds when warm |
| Fast Go | `make test` | No | Short-mode production and cross-module Go packages, with cache |
| Full Go | `make test-full` | No | Every production and cross-module Go package, uncached and without race instrumentation |
| Race-sensitive Go | `make test-race` | No | Concurrency, streaming, scheduler, and lifecycle owners under the race detector |
| Frontend unit | `npm --prefix web run test:unit` | No | Pure state/model/manifest logic |
| UI smoke | `make test-ui` | No | Critical public-page, workspace, and setup routes, signed out and in, with mocked APIs |
| Production UI smoke | `make test-ui-production` | No | One browser flow against the built Go binary and its embedded frontend |
| Tagged integration | `make test-integration` | No | Local Depsilo process plus mock Upstream over HTTP |
| Normal gate | `make check` | No | Lint, fast Go, frontend unit/build/bundle, binary, UI smoke |
| Complete gate | `make verify` | No | Full Go plus focused race coverage, integration, full Playwright, the production-binary UI smoke, scripts, build and module checks |
| Dependency security | `make security` | Yes | Go vulnerability data and the npm audit gate over all frontend dependencies (see **Frontend advisory exceptions**) |
| One real client | `make test-docker-<ecosystem>` | Yes | Native package manager against live Upstreams |
| All real clients | `make test-e2e` | Yes | Scheduled/opt-in package-client matrix |
| Compiler clients | `make test-compiler-cache` | Client-dependent | Installed ccache and sccache against a running service |
| Qualified compiler clients | `make test-compiler-cache-qualified` | No upstream network after client install | Bootstrap a service and credential, then prove ccache and sccache miss/write/remote-hit behavior |
| S3 storage contract | `make test-s3` | Local Docker | Signed known/unknown-length streaming, metadata, listing, deletion, and failed multipart cleanup against pinned RustFS |
| Offline delivery acceptance | `make test-offline-acceptance` | Yes | Build the official image, prepare and export a dependency set on a connected instance, import and activate it on the image alone on an internal Docker network, then install it with native pip there |
| Development scripts | `make verify-scripts` | No | Make workflows, paired Vite/backend lifecycle, and development proxy coverage |

A fresh checkout or worktree has no `web/dist/`, and four packages embed it:
`internal/cli`, `internal/server`, `cmd/depsilo`, and `cmd/depsilo-tray`. Run `make prepare-go` once before `go test` or `go build` on
them; without it they stop with `pattern all:dist: no matching files found`.
`make clean` removes `web/dist/`; run `make prepare-go` again after it. The
Make test targets do this themselves. To run several packages, pass
`./cmd/... ./internal/...` rather than `./...`: `web/node_modules` contains a
Go package. `make test` also runs `./web`, `./tests/unit/...`, and
`./tests/mock/...`.

Go tests, including the tagged integration suite, bind free ports. The browser
suite starts its own Vite server on port 4173 (`PLAYWRIGHT_PORT` changes it)
and mocks the API it needs. Requests it does not mock go to a closed port, not
to a local instance on port 23333; set `DEPSILO_DEV_BACKEND_URL` to forward
them to a backend you name. The real-client targets start their own server on
`PORT`, 23333 by default; pass `PORT=<free port>` when another instance
already listens there.

Two real-client fixtures cover more than one install. `make test-docker-npm`
runs npm, pnpm, Yarn 1, Yarn 4, and Bun: each does a fresh install and a
lockfile install from an empty client cache, and `npm ci` on a lockfile
recorded against the public registry must be refused, then pass once the
lockfile is rewritten. `make test-docker-go` fails unless the go command
verified the module against the checksum database. The
[testground README](../../testground/README.md) lists the clients and commands.

Docker Registry remains a separate privileged dind check:
`make test-docker-docker`. It runs two clean Docker daemons against an
unqualified Hub image and requires a higher Depsilo request count after the
first pull and a higher cache-hit count after the second, waiting up to 30
seconds for the batched access-log counters. A third, uncounted run pulls an
image that names the Depsilo host. On hosts that resolve
public registries to other reserved or private synthetic IPs, Depsilo's
outbound safety policy rejects the mirror request; Docker may silently fall
back to Hub and this check correctly fails. Use public DNS for this
network-dependent test; do not weaken the outbound checks. Behind proxy
software in fake-IP mode (`198.18.0.0/15`, and `2001:2::/48` with IPv6
fake-IP on), the test server dials the fake-IP answers itself, as
`[egress] allow_fake_ip` does by default, and the proxy software's TUN
carries them ([deployment](../deployment.md#upstream-network-egress)). With
its TUN mode off, set `DEPSILO_EGRESS_UPSTREAM_PROXY` to the proxy
software's HTTP port in the environment of `make` instead, for example
`DEPSILO_EGRESS_UPSTREAM_PROXY=http://127.0.0.1:7890 make test-docker-docker`.
The test server reads a copy of the tracked `config.example.toml` and takes
the variable from that environment; registries without their own proxy then send their
hosts with public and fake-IP answers through it (hosts with private answers
stay direct), and the proxy resolves the fake-IP names. IPv6 fake-IP from a
unique-local range, such as `fdfe:dcba:9876::/48`, `fd00:6152::/32` or
`fc00::/18`, still fails, with the TUN and through the proxy: set the proxy
software's IPv6 fake-IP range to `2001:2::/48` or turn IPv6 fake-IP off. The
other real-client targets reach package Upstreams the same way and accept the
same variable.

Release qualification is a dispatch of the real-client workflow with
`release_qualification=true` on the commit to tag; it adds Docker OCI,
compiler-cache, S3, and the offline delivery acceptance to the 14 package
clients. The tag-triggered release workflow requires that run and a passed CI
run for the same commit, and runs neither again. The weekly run keeps the
package-client matrix only.

The real-client server reads a copy of `config.example.toml`, which serves the
built-in Upstreams of every ecosystem, with the chart repository of
`testground/docker-helm/upstream.toml` appended, because Helm has no built-in
repository. Each ecosystem's built-ins form one measured group, so the server
waits up to 60 seconds for the first probe of every Upstream
(`scripts/wait-upstreams-observed.sh`) before the clients start: a GitHub
runner then serves from the official sources and a host in mainland China
from the mirrors. Run `make test-e2e` from both networks before tagging a
release; the workflow covers only the first.

## Change-to-check matrix

| Changed seam | During iteration | Before handoff |
| --- | --- | --- |
| Backend implementation inside one module | focused `go test` | `make test`; `make check` for normal changes |
| Cache, concurrency, or lifecycle | focused test with `-race` where useful | `make verify` |
| Auth or migration | focused owning-package test | `make verify` |
| First-run setup durability | the setup durability command below the table | `make verify` |
| CLI command, flag, or output | `go test ./internal/cli -run TestName -count=1` | `make check`; `make verify` for daemon or process lifecycle |
| HTTP/package protocol | adjacent Go tests + tagged integration case | `make verify` and relevant `make test-docker-<ecosystem>` when network is available |
| Pure frontend model/manifest | focused Vitest file | `make check` |
| Web app interaction (public pages, workspaces) | focused Playwright file; `e2e/session-views.spec.ts` for anything the session gates | `make check`; full `make verify` for the shared shell, session, or primitives |
| Embedded frontend or release delivery | `make test-ui-production` | `make test-ui-production` plus release checks |
| Storage backend or schema compatibility | focused storage/migration test | `make test-s3`; `make verify` for a schema change |
| Dependency sets, transfer bundles or isolated mode | focused `internal/distribution` or `internal/cli` test | `make verify`; `make test-offline-acceptance` when Docker and the network are available |
| i18n or UI copy | `make lint-i18n`; the spec that asserts the old text | `make check` |
| Documentation, or a rename of something a guide names | `make lint-docs` | `make lint` |
| Makefile, installer, dev or release scripts | relevant `scripts/test-*.sh` | `make verify-scripts` or `make verify` |
| Dependency versions or release inputs | focused build | `make security` plus release checks |

The setup durability command is:

```bash
go test ./internal/api ./internal/cli ./internal/config ./internal/db \
  -run 'TestSetup|TestOSAtomic|TestBeginDurable' -count=1
```

"Before handoff" names the check to pass before committing a change or
handing it to a reviewer. Whatever the row says, `make verify` is the gate
before a push or pull request.

`make check` runs only the Playwright cases tagged `@smoke`. When changing UI
copy, search `web/e2e` for the old text and run each spec that asserts it:
`npm --prefix web run test:ui -- <spec>`.

### Frontend advisory exceptions

`make security` and the CI frontend job run `scripts/npm-audit-gate.py`,
which runs `npm audit --json` in `web/` and fails on every advisory of
moderate or higher severity, as `npm audit --audit-level=moderate` does,
unless `web/npm-audit-allowlist.json` lists it. Info and low advisories never
block; a severity the gate does not know does, and when npm reports one
advisory in several records, the highest severity counts. CI runs the gate
after the frontend tests, so a newly published advisory cannot hide their
results; `scripts/test-release-workflow.sh` keeps the step there.

An entry has exactly the keys `id` (the GHSA ID), `package` (the package the
advisory affects), `reason` (why it cannot be fixed yet) and `expires`
(`YYYY-MM-DD`, at most 180 days after the check, inclusive). An expired entry
fails the gate again; an entry that is not valid, and an audit that npm cannot
run or report, fail it with exit status 2. Add an entry only when no patched
release exists or the update breaks the toolchain, and say in the reason
where the package is reached, for example development tooling only, which
`npm audit --omit=dev` confirms. Remove the entry once a fixed version is in
`web/package-lock.json`; the gate reports an entry that matches no advisory.
`python3 scripts/test-npm-audit-gate.py` covers the gate offline, including
the committed allowlist.

## Placement rules

- Put Go behavior tests next to the owning module. Keep `tests/unit/` only for
  cross-module behavior that cannot be expressed through one package's public
  interface.
- `make test-full` is the all-package correctness gate. `GO_RACE_PKGS` in the
  `Makefile` lists the packages that own goroutines, shared mutable state,
  streaming lifecycles, or a background scheduler; `scripts/test-makefile.sh`
  names a package that starts goroutines or holds a mutex and is missing. Do
  not add one merely because it calls into such an owner.
- Use `tests/integration/` for observable HTTP behavior requiring a running
  local server and mock Upstream. Do not repeat internal state assertions there.
- Put pure TypeScript state, catalogs, and route-manifest tests in `web/unit/`.
- Use Playwright for rendered behavior: navigation, focus, responsive layout,
  accessibility, requests, loading/error states, and clipboard/download flows.
  Do not launch a browser to test a pure array or function.
- Real-client Docker fixtures prove native client compatibility. They should
  stay small and network-dependent rather than being disguised as unit tests.
  `make test-e2e` leaves its background server running on purpose so the
  matrix can reuse it; after an interrupted or failed run, execute
  `make test-clean` before retrying, otherwise the next attempt can talk to
  the stale server and report misleading client errors.
- A bash test that `make verify-scripts` runs and that sets an EXIT trap
  sources `scripts/exit-guard.sh`, installs the trap as
  `trap 'exit_guard <cleanup command>' EXIT`, and ends with
  `exit_guard_complete` as its last line. Without the guard, bash 3.2 (macOS
  `/bin/bash`) reports success for a test that stopped halfway;
  `scripts/test-exit-guard.sh` fails the gate for a test that omits it.

The [controlled npm/PyPI benchmark](../../testground/README.md#controlled-cache-and-cascade-evidence)
owns disposable nodes and verifies direct/peer traffic with native clients;
it does not reset existing services. Its script contracts run in `verify-scripts`.
The [Python offline acceptance fixture](../../testground/offline-pypi/README.md)
also has offline guard tests in that gate. Its disconnected native install
needs Docker and the network and is not part of `make verify`:
`make test-offline-acceptance` prepares the isolated target from the official
image and runs it, and release qualification runs that target
([automated acceptance](../../testground/offline-pypi/README.md#automated-acceptance)).
Set activation, serving on `/pypi/simple/` and the `[offline]` mode are covered
by Go tests (`internal/distribution/serving_test.go`,
`internal/adapter/pypi/local_test.go`, `internal/server/offline_mode_test.go`).

For changes to local hot reload, run the focused lifecycle and route contracts
before the aggregate script gate:

```bash
bash scripts/test-dev-ui.sh
node scripts/test-vite-proxy-routes.mjs
make verify-scripts
```

## Keep the suite lean

- Test through the module interface and assert observable outcomes.
- When behavior moves behind a deeper interface, replace old shallow tests;
  do not keep both for reassurance.
- Prefer table-driven cases over one test file per input variant.
- Avoid arbitrary sleeps. Hold and release promises/channels or poll a visible
  condition with a bounded timeout.
- A regression test should fail for the original bug and survive unrelated
  implementation refactors.
- Do not put changing public-network data in the offline gates.

`.github/workflows/ci.yml` runs `verify.yml` on every push and pull request to
`master`, and on dispatch. Its jobs run in parallel: the backend job calls the
Go targets of `make verify` except the race run, which has its own job; the
frontend job runs `make verify-scripts` and the npm scripts for lint, unused
code, type check, unit tests, and bundle budget, `make test-ui-production`,
and the scripts behind `make lint-i18n` and `make lint-docs`; the full
Playwright suite runs in three
`--shard` jobs; and a Windows CLI lifecycle job. CI also runs the scans of
`make security`. `make verify` is the local command for the same offline
checks.
