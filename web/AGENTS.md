# Frontend guide

These instructions apply under `web/`. Read the root `AGENTS.md` first.

## Product surfaces

One web app (ADR-0013): one shell, one top bar, one token set. Signed out
it shows the public pages; signing in adds the management workspaces.

- `src/app`: the shell (`AppShell`), the route tree (`AppRoutes`), sign-in and
  administrator gates, the sign-in button and the shell 404.
- `src/public`: the public pages, Quick Start (`/`, with the signed-in-only
  lazy `quick-start/verify/` step) and Status (`/monitor`).
- `src/admin`: the management workspaces under `/admin/*` and the shell
  chrome (top bar, navigation sheet, account menu, `AdminPage`). Route
  ownership, public routes included, starts in `src/admin/routes.ts`.
- `src/setup`: first-run configuration; `SetupGate` wraps `/admin/*` only, so
  the public pages work before setup.
- `src/lib/session.ts`: the session store (`useSession()`) and
  `clearPrivateQueries`, which keeps the public query roots.
- `src/components`: shared primitives; prefer these over page-local variants.
- `src/lib`: typed transport contracts and pure domain helpers.
  `make generate` writes `src/lib/generated/`: `apiContract.ts` from
  `internal/api/contract`, `ecosystemCatalog.ts` from `internal/ecosystem` and
  `internal/packagepolicy`, and `setupUpstreamDefaults.ts` from
  `internal/ecosystem`. Never edit it, and never redeclare one of its names in
  `adminApi.types.ts`.

`PRODUCT.md` governs claims and personas. The implementation and the tokens in
`src/index.css` are the final UI truth when a screenshot or old spec disagrees.

## Frontend invariants

- The public pages never expose Admin logs, decisions, credentials, or
  operational history, and never call authenticated APIs without a principal:
  signed out they read only `/api/v1/stats`, `/latency-series`,
  `/integration-prompt` and (without a token) `/setup/status`. Management
  chrome is absent, not disabled, when signed out, and no management page or
  verify chunk is fetched; `npm run check:bundle` and `e2e/session-views`
  enforce it.
- Use TanStack Query for server state. Preserve visible loading, initial error,
  stale-refresh, empty, permission, and mutation failure states.
- Export the query for a resource that more than one file reads or writes as
  `queryOptions` (management resources: `src/admin/queries.ts`); readers
  spread it and add their own timing, writers use its `queryKey`.
- Keep route paths in the route manifest rather than duplicating strings.
- Derive the service origin from `window.location.origin`.
- Update `src/i18n/zh.ts` and `src/i18n/en.ts` together; placeholders must match.
- Every interaction works with keyboard and visible focus. Icon-only controls
  have accessible names and at least a 40px target on coarse pointers and at
  700px or narrower; on fine pointers the Admin's dense controls may be 24px
  (the `--ui-control-*` scale in `src/index.css`).
- Responsive tables scroll inside a named region; the document must not gain
  horizontal overflow at 320px.
- Respect reduced motion. Do not hide state or meaning behind color alone.
- No new runtime dependency without a demonstrated need.

## Test placement

- Pure catalogs, reducers, state models, and route functions: `unit/` (Vitest).
- Rendered behavior, navigation, focus, network states, layout, and axe: `e2e/`
  (Playwright with `fixtures/admin-api.ts`).
- Do not use Playwright for a pure array or function assertion.

```bash
npm --prefix web run lint
npm --prefix web run lint:dead   # knip: unused files, exports, dependencies; exports only tests use
npm --prefix web run test:unit
npm --prefix web run test:ui -- <focused-spec>
make lint-i18n
make check
```

See `docs/development/testing.md` for the full verification matrix.
