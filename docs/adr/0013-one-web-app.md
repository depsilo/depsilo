# ADR-0013: One Web App for Public Pages and Management

**Status:** accepted
**Date:** 2026-12-16
**Companion documents:** [architecture](../development/architecture.md#frontend-ownership),
[frontend components](../development/frontend-components.md),
[Admin control plane](../admin-control-plane.md#client-connection-verification),
[threat model](../threat-model.md) §1, §4 and §5.15.

## Context

Depsilo's browser UI was two apps with two shells and two looks. The anonymous
Developer Portal (`/`, `/monitor`) showed client setup guidance and service
status in its own palette and header. The authenticated Admin (`/admin/*`)
had its own top bar and, since the 2026-12 redesign, the Control room visual
language, scoped under `:root[data-surface='admin']`. A separate Admin page,
`/admin/connect`, repeated the client guide to verify the first request, and
a new installation was redirected there until onboarding ended. The 2026-11
rule in `frontend-components.md` and `PRODUCT.md` kept the Portal and Setup on
their own look.

On 2026-12-16 the owner asked to merge the two: signed out, show only Quick
Start and service status; signed in, add the management entries; one style;
no second set of pages.

## Decision

1. **One app, one shell, one style.** Every page renders inside one lazy shell
   (`web/src/app/AppShell.tsx`) with one 48px top bar and one token set on
   `:root` in `web/src/index.css` (the Control room values). Nothing selects
   on a per-surface attribute. Login and first-run Setup render inside the
   shell under the public tabs; only SSO completion stays bare.
2. **Public pages and management workspaces.** Quick Start (`/`) and Status
   (`/monitor`) are public. The management workspaces stay under `/admin/*`
   and appear after sign-in. Bar order: Quick Start · Status | Overview ·
   Upstreams · Cache · Logs · Security · Projects, then the gear (role `admin`)
   and the account menu. The public tabs come first and never move.
   Management chrome is absent, not disabled, when signed out, and appears
   only for a resolved principal, never from token presence alone. No URL
   moves: `/admin` is assumed by `identity.SafeReturnTo`, the OIDC and LDAP
   redirects, the tray, CLI hints and the website, and root paths would
   become reserved names unavailable to extra indexes.
3. **Landing.** `/` is Quick Start for everyone and never redirects, signed in
   or not. The brand links to `/`. Sign-in from a public page lands on the
   Overview (`/admin`); sign-out lands on `/`. An expired token on a public
   page turns the view signed-out without a redirect.
4. **SetupGate on `/admin/*` only.** Quick Start, Status and the package
   routes work before first-run setup. Before setup the bar's Sign in reads
   Finish setup and opens `/admin`, where the wizard runs.
5. **Connect folds into Quick Start.** `/admin/connect` is deleted.
   First-client verification is the last step of each Quick Start guide that
   has a test request, shown only to a signed-in user and loaded as its own
   chunk (`web/src/public/quick-start/verify/`). `/?verify=1` opens it;
   Setup finishes there. Marking done or skipping needs `can_write`.
6. **No forced onboarding redirect.** Signing in never sends an operator to
   the verify step. The Overview's connection guide stays the reminder until
   the first download.
7. **The anonymous data boundary does not move.** Signed out, the pages read
   only `/api/v1/stats`, `/api/v1/latency-series`,
   `/api/v1/integration-prompt` and, without a token, `/api/v1/setup/status`.
   They never call `/api/v1/auth/me` without a token, `/api/v1/admin/*`,
   `/api/v1/now`, `/api/v1/packages` or the event stream.
8. **Code is shared, data stays gated.** Anonymous browsers download the shell
   chunk (bar, navigation sheet, account menu, toasts) but never a management
   page chunk or the verify chunk. This replaces the former rule that visitors
   load no Admin shell code. `npm run check:bundle` and
   `web/e2e/session-views.spec.ts` enforce it.
9. **Wire names are kept.** `agent_setup.portal_url` in `/api/v1/discover`,
   the exposure route class and public-clients route value `portal`, and the
   startup log's zap field `portal_url` keep their names and now mean "the
   public pages". The UI labels the route Public pages.
10. **Two status rules, both kept.** The Status tab's mark and the public
    pages answer "is it serving my developers" from `/api/v1/stats`, where
    `degraded` still reads as serving. The Overview's status capsule answers
    "does anything need my attention" from `/api/v1/admin/*` and acts on
    `degraded`. The two can differ at the same moment by design; the
    capsule's tooltip says it counts what needs attention and points to
    Status for whether Depsilo is serving.

This reverses the 2026-11 decision that the Portal and Setup keep their own
look (`frontend-components.md`, the dir-b specification's §12).

## Consequences

- One set of components, tokens and tests. The Portal app, its stylesheet,
  `useDocumentSurface`, StatusDot, QueryErrorState, UpstreamGroupedPanel, the
  surface-invariance test and the Connect page are deleted, not shimmed.
- Readability exceptions on the public pages: CodeBlock commands at 13px mono
  with a generous line height and the AI prompt at 14/22.
- The anonymous shell chunk is a few kB larger than the old Portal shell; the
  initial-asset budget dropped because the Portal palette and its surface
  rules were deleted rather than kept beside the console values.
- A signed-in operator sees developers' Quick Start exactly as developers do;
  no admin-only field is added to a public page.
- Naming: "Portal" is retired in prose, UI and Go output (the startup summary
  prints `Web UI:`, the tray offers Open Depsilo and Open Overview). "Admin"
  remains the short name of the management area and its `/admin` paths, and
  `admin` remains a role. The website changes with the release that ships
  this.

## Conflicts found and how they were resolved

1. `docs/development/architecture.md` said `App.tsx` applied the setup gate to
   every route, while the code gated only `/admin/*`. The code was right (the
   README, `deployment.md`, `development/quick-start.md` and
   `compatibility.md` depend on it); `architecture.md` is rewritten.
2. `compatibility.md` applies its `/api/v1` deprecation policy from 0.16.0,
   while the owner's direction is that there are no users to keep compatible.
   This change avoids the question by renaming no wire field or value (item 9).
3. `frontend-components.md` and `PRODUCT.md` said the Portal and Setup keep
   `:root` values and their own look. The owner's request of 2026-12-16
   overrides them; both are rewritten.
4. `internal/api/auth.go` and `internal/server/startup_summary.go` told the
   operator to "Finish setup in the Portal", although setup lives at `/admin`.
   Both now say to open `/admin` to finish setup.

## Alternatives rejected

- **Move management to root paths** (`/cache`, `/security`): breaks the
  sign-in redirects, the tray, CLI hints and the website, and reserves names
  that extra indexes use. No benefit for the merge.
- **Keep two apps with a shared style only:** still two shells and two bars;
  the owner asked for one.
- **Send signed-in visitors from `/` to the Overview:** developers and
  operators share one Quick Start link; the Overview is its own tab.
- **Keep `/admin/connect` beside Quick Start:** two client guides that drift.
