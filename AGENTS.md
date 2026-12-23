# Depsilo repository guide

This is the stable entry point for coding agents. Keep it short. Read linked
guides only when the current task needs them; do not preload historical plans.

## First minute

1. Run `git status --short`. The worktree may contain user changes; preserve
   them and do not reset unrelated files.
2. Read [docs/development/quick-start.md](docs/development/quick-start.md) when
   starting or running the project.
3. Use [docs/development/change-map.md](docs/development/change-map.md) to find
   the owning module before searching broadly.
4. Select the smallest relevant check from
   [docs/development/testing.md](docs/development/testing.md).

## Current project shape

- Depsilo is a self-hosted dependency cache and distribution service for company
  networks and Homelabs. Shared caching, cascade, signed transfer-bundle
  export/import, and serving activated Python dependency sets (with an
  isolated `[offline]` mode) are implemented, and release qualification runs
  a disconnected native pip install; negative native-client runs and
  incremental delivery are planned. For product scope or roadmap work, read
  [ADR-0008](docs/adr/0008-dependency-cache-and-distribution.md).
- The supported deployment authority is SQLite plus local or S3 object
  storage. Shared-database multi-instance/HA is not shipped.
- One web app ([ADR-0013](docs/adr/0013-one-web-app.md)): signed out it shows
  the public pages, Quick Start (`/`) and Status (`/monitor`); signing in adds
  the management workspaces under `/admin/*` (operations, policy, security,
  users, and settings) in the same top bar.
- Minimum release age is enforced per ecosystem only where artifact-source and
  timestamp provenance is bound; the shipped state and each binding's
  strength live in
  [docs/specs/2026-10-06-min-release-age-provenance.md](docs/specs/2026-10-06-min-release-age-provenance.md).
- General-purpose hosted repositories remain outside pre-1.0 scope. Planned
  offline dependency transfer does not add private artifact publishing; that
  expansion requires a separate ADR.

## Sources of truth

Use the narrowest current authority for the fact in question:

- Executable behavior: code, tests, `Makefile`, CI, and config loader/schema.
- Product intent and claims: [PRODUCT.md](PRODUCT.md).
- Domain language: [CONTEXT.md](CONTEXT.md).
- Accepted architectural decisions: relevant files under [docs/adr](docs/adr).
- UI contracts: the current web app (public pages, Setup, and management
  workspaces) under `web/src/` plus the tokens in `web/src/index.css`.
- Admin runtime authority: [docs/admin-control-plane.md](docs/admin-control-plane.md).
- Compatibility promises: [docs/compatibility.md](docs/compatibility.md).
- Threat model and accepted risks: [docs/threat-model.md](docs/threat-model.md).
- Historical specs and research: `docs/specs/` and `docs/research/`; these are
  evidence, not current implementation instructions.

When sources conflict, report the conflict. Do not silently choose the more
convenient document.

## Repository map

- `cmd/depsilo/`: thin CLI entry.
- `internal/cli/`: command parsing and process lifecycle.
- `internal/server/`: composition root and runtime wiring.
- `internal/adapter/`: package-protocol adapters and request translation.
- `internal/cache/`: cache coordination, streaming, retention, local/S3 seam.
- `internal/upstream/`: runtime pools, selection, health, and registry state.
- `internal/api/`: public and authenticated HTTP interfaces.
- `internal/config/`: schema, precedence, validation, and durable settings.
- `internal/db/`: SQLite models, repositories, and migrations.
- `web/src/app/`: the one shell and route tree; session gating.
- `web/src/public/`: Quick Start and Status, the pages anyone can open.
- `web/src/admin/`: the signed-in management workspaces and the top bar.
- `tests/integration/`: tagged HTTP tests with a local mock upstream.
- `web/unit/`, `web/e2e/`: Vitest logic tests and Playwright user-flow tests.
- `testground/`: network-dependent real package-manager clients.

Before editing under `internal/`, read [internal/AGENTS.md](internal/AGENTS.md).
Before editing under `web/`, read [web/AGENTS.md](web/AGENTS.md). When a change
crosses modules, read
[docs/development/architecture.md](docs/development/architecture.md) for the
runtime flow and ownership seams.

## Commands

```bash
make setup       # locked Go and frontend dependencies
make dev         # build and start the background development service
make logs        # follow .dev.log
make stop        # stop the background service
make lint        # static checks and stale guides, in seconds
make generate    # frontend types from the Go contracts and catalog
make test        # fast cached Go tests; with lint, the gate while iterating
make test-ui     # mocked Chromium smoke suite
make check       # normal local change gate
make verify      # complete offline gate used before push
```

`make security` and `make test-e2e` use the network and are deliberately not
part of `make verify`.

## Change rules

- Prefer tests through the owning module's interface. When a deeper test
  replaces a shallow implementation test, delete the duplicate instead of
  layering both.
- Stream package and model artifacts; never buffer an entire large response.
- Preserve signed metadata bytes such as APT `InRelease`.
- Do not let package or machine HTTP routes fall through to the SPA.
- Keep ordinary Upstream, Docker registry, and extra-index authority distinct;
  consult the Admin control-plane guide before changing ownership.
- Derive browser-visible service origins from `window.location.origin`.
- Update both `web/src/i18n/zh.ts` and `web/src/i18n/en.ts`, then run
  `make lint-i18n`.
- `config.toml`, `.dev-jwt-secret`, runtime data, logs, and generated build
  output are local state. Never commit secrets or generated credentials. Read
  `config.toml`, `.dev-jwt-secret`, and `data/secrets/` (under `~/.depsilo/`
  when the checkout has no `config.toml`) only when the task requires it, and
  keep their contents out of output.
- Use focused tests while iterating and expand verification in proportion to
  the changed seam. Protocol changes require the relevant real-client E2E.
- Write commit subjects as Conventional Commits, in the form the history uses
  (`git log --oneline`), for example `fix(setup): ...`.
- A user-visible change adds an entry under `[Unreleased]` in `CHANGELOG.md`.
- Push and tag only when asked. A pushed `v*.*.*` tag starts the release
  workflow (`.github/workflows/release.yml`).
- Deploy the debug service only on the owner's instruction, given in the
  session or in the owner's untracked local notes at
  `docs/development/mcs-debug.local.md`. With neither, do not deploy.

## Agent skills

### Issue tracker

Issues are tracked as GitHub issues via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Triage roles use the default label strings (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout: root `CONTEXT.md` plus `docs/adr/`. See `docs/agents/domain.md`.
