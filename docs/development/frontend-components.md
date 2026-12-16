# Frontend component ownership

The one web app (public pages, Setup, sign-in, and the management
workspaces; [ADR-0013](../adr/0013-one-web-app.md)) uses the shadcn
`base-nova` component family under
`web/src/components/ui/`. `web/components.json` records the registry style and
aliases. Base UI owns interactive behavior; the checked-in component source
owns project styling and small accessibility adaptations. This is shadcn's
source-distribution model, not a separate versioned component runtime.

## One generic component layer

Import generic controls directly from `@/components/ui/*`. Compose Field,
FieldLabel, a control, and FieldDescription/FieldError at the form boundary.
Use Dialog/Sheet for modal content, Popover for clickable information, Tooltip
for short labels, and Tabs/ToggleGroup/Toggle for the corresponding selection
semantics. For button-style navigation, compose `Button` with
`render={<Link ... />}`, `nativeButton={false}`, and `role="link"`. Retain
ordinary links for inline navigation.

The former Button/Badge/Input/Select/Switch/Modal/Drawer/Tabs/Tooltip wrappers
and V2 aliases are removed. Do not recreate an adapter solely to rename props,
forward children, or restyle a standard component. Fix shared behavior in its
owning `ui` file and keep page layout at the caller.

Standard source includes these deliberate project adaptations:

- Form controls use Base UI Field relationships. Explicit accessible names
  take precedence over generated labels; validation feedback keeps its ID.
- NativeSelect remains available for native form semantics. Rich connection
  selectors use Select; both resolve popup colors through the same theme.
- Tooltip copy takes an explicit size from `--ui-tooltip-text` and
  `--ui-tooltip-leading`, never the inherited root font: 12/18 (`:root` in
  `web/src/index.css`), since the type scale has no role below 12px. Popover
  copy is 14/20 by default; the Overview's metric definitions set the body
  (13/20) with 12/18 notes.
- Dialog and Sheet close controls are localized icon buttons
  (`size="icon"`), so they follow the button scale: 32px on a fine pointer
  and 40px on a coarse pointer or at 700px or narrower (the target rule
  below). Callers retain pending-operation dismissal guards and focus
  destinations.
- TableContainer is a named, focusable local scroll region. Table itself does
  not add another scroll wrapper. Empty/error states live outside that region.
- Capacity and bounded counts use Meter. Transfer completion uses Progress;
  unknown totals use its indeterminate state. An unknown quota has no meter.
- Alert's success/warning/error colors use existing semantic tokens. Skeleton
  and indeterminate progress respect reduced motion. An indeterminate bar
  holds still: the live dot beside it, which pulses once
  every 2s, already shows the work in progress.

## Theme and business compositions

`web/src/index.css` owns the one theme: a single console token set (the
Control room language) on `:root`, which every page reads, Quick Start,
Status, Setup, sign-in and the workspaces alike, and Base UI portals with
them. Nothing selects on a per-surface attribute. This reverses the 2026-11
rule that the Portal and Setup kept their own look (ADR-0013). Shared
primitives read tokens (`--ui-btn-*`,
`--ui-field-*`, `--ui-tooltip-*`, `--ui-badge-*`, `--ui-empty-*`), which
`web/unit/controlTokens.test.ts` checks are all declared. Route-specific
layout CSS loads with its route (the shell's `admin-shell.css`, Quick
Start's `web/src/public/quick-start/quick-start.css`, Status's
`web/src/public/status/status.css`, CodeBlock and the workspaces'
stylesheets), keeping it out of the initial shared assets. Generic components use shadcn semantic roles directly. Light tokens
live on `:root` and dark tokens once under `[data-theme="dark"]`, which
restates every literal colour while the aliases are written once. The
pre-paint script in
`web/index.html` resolves the stored preference (default: follow the system)
and sets `data-theme` and the `color-scheme` meta before first paint, so do
not repeat dark tokens under `prefers-color-scheme`. Chart series
(`--viz-*`), status tones and the brand interaction accent retain explicit
semantic roles rather than creating another generic
component layer.

Keep compositions that own product behavior or a repeated layout contract:
DataTable's typed column projection, Metric's directional delta meaning,
StatusMark's state shapes (the one status mark on every page, the Status
tab's 8px mark included), and the icon/brand catalogs. The page and panel
parts live in `web/src/admin/components/` and serve the public pages too: AdminPage draws the header band (the
title or the workspace's sub-page tabs, a status slot and the actions),
AdminPanel a panel with its 36px header bar, one chip, one action and an
optional footer, ListPanel a list's toolbar, table and pager as one panel,
KeyValueList aligned label and value rows, PanelState the loading, error and
empty bodies (PanelLoading, PanelError, PanelEmpty), and Notice the toned
notices; the public pages use the same states (StatusDot and QueryErrorState
are gone). Toast adapts the application's notification interface to the existing Sonner
provider. Overview, connection verification, upstream, policy, and request
components remain product modules built from shared primitives.

The Overview puts key data first (`OverviewBlocks.tsx`): the service status
capsule and the range sit in the header band, open problems lead the page,
then eight KPI tiles, request activity beside the live readouts and recent
requests, upstream health beside fetches by upstream, top packages and
ecosystems, and security, storage and runtime last. Container queries in
`overview.css` set each block's span, so a block never changes row. The two
data series, what the cache answered and what went to an Upstream, use
`--viz-hit` and `--viz-fetched` on the Overview and wherever else a request's
cache result shows, such as the access log, and nothing else uses them; the
other `--viz-*` roles draw tracks, grids, axes and neutral marks. The pair
keeps 3:1 against the panel in both themes, which
`web/e2e/admin-token-contrast.spec.ts` measures. Status always pairs a colour
with a glyph (StatusMark).

The activity chart is plain stacked columns, not a charting library, because
request counts are sparse and bursty: bars need no interpolation between
buckets. Each bar is an exact sum of the trend API's buckets, re-cut to a span
that divides a day (`web/src/lib/overviewCockpit.ts`); bucket scope, sample
counts, and units are domain data and must not be replaced with demo data or
changed to match a visual example. The chart is keyboard-readable: arrows,
Home and End move a per-column readout. Its table view is the screen-reader
table in `ActivityTable.tsx`, and the list beneath the chart shows the
busiest periods or the recent bursts (`ActivityPeaks.tsx`).

Every page sizes controls and rows from one scale in `web/src/index.css`. On a fine pointer `--ui-control-xs`, `-sm`,
`-md` and `-lg` are 24, 28, 32 and 40px; a coarse pointer or a window 700px
or narrower raises them to 40, 40, 40 and 44px, and raises `--ui-target`,
the height of an interactive row such as the Overview's recent requests,
from 24 to 40px. That is the target rule (`web/AGENTS.md`): icon-only
controls reach 40px on a coarse pointer and at 700px or narrower, while on a
fine pointer the dense controls may draw at 24px. Buttons and fields read the
scale through `--ui-btn-*` and `--ui-field-*`, and an icon button
(`size="icon"`) is `md`. Quick Start, Status and Setup use the same scale.

Two readability exceptions keep the first minutes of a developer's setup easy
to copy: CodeBlock sets its commands in a 13px mono face at a 1.6-1.68 line
height, and the AI prompt body (CodeBlock's `prompt` form) is 14/22.
Everything else follows the 13/20 body.

Motion is short. Controls change colour over `--ui-transition-duration`,
120ms on every page: buttons, toggles, tabs
and segmented items, fields, selects, checkboxes, switches, table rows and
chips; a switch's thumb slides over the same time. Buttons do not move
when pressed (`--ui-btn-press: 0px`). Popups keep their own brief
entry and exit: a tooltip fades and grows from 95% over 150ms, a select menu
or a dialog takes 100ms, and a sheet slides in over 200ms above a 150ms
scrim. Meters and progress bars ease a new width over 300ms, and the
Overview's attention list eases its height over 150ms. On a settled page the
live dot, which pulses once every 2s, is the only animation that
does not stop; skeletons pulse and refresh icons spin only while data loads.
Reduced motion stops all of it (`web/src/index.css`).

The one shell (`web/src/app/AppShell.tsx`) draws a 48px top bar
(`MainLayout.tsx`, `admin-shell.css`) on every page but SSO completion,
preceded by a skip link to the main content: the brand (20px mark and the
「Depsilo」 wordmark, a link to `/`) and version, the public tabs Quick Start
and Status (the Status tab carries an 8px StatusMark from `/api/v1/stats`),
then, for a signed-in principal only, a divider and the six workspace tabs,
then the language and theme controls and either Sign in (Finish setup before
the first administrator exists) or instance management (role `admin` only)
and the account menu. The public tabs come first and never move. Management
chrome is absent, not disabled, when signed out, and appears only once
`/auth/me` resolves, never from token presence alone. When the row does not
fit, `useTopBarFit` steps through fit levels (`full`, `no-icons`,
`no-label`, `menu`, `compact`, `tight`, `minimal`), each hiding one more
thing (tab icons, then the workspace tabs' labels, which keep their icons,
names and tooltips while the public tabs keep their words, then the tabs
into the menu, instance management, the wordmark or build badge, the
preferences), and writes the level to `data-fit`. Under 1024px the
signed-in tabs always move into the navigation Sheet
(`AdminNavigationSheet.tsx`), which carries everything the bar hides; the
signed-out bar keeps its two tabs while they fit. Login and first-run Setup
render inside the shell under the public tabs, each as one centred column
(Sign in 360px, Setup 720px) with its title inside. While `/auth/me` fails
without rejecting the token, the account slot and the Sheet offer a retry and
a sign-out on this device, which drops the token without calling the server.

Anonymous browsers download the shell chunk (bar, Sheet, account menu and
toast code) but never a management page chunk or the Quick Start verify
chunk; `web/scripts/check-bundle-budget.mjs` fails when `index.html` or the
shell's static imports reach one, and `web/e2e/session-views.spec.ts` fails
when a signed-out page requests one or calls an authenticated API. A page's
sub-pages are the tabs in its header band (`AdminLocalNav.tsx`). A page can
take the whole screen with `useImmersiveMode`, which hides the bar and
requests browser fullscreen as an enhancement; the Overview offers it from its
header.

## Updating components

Review upstream source against the current `base-nova` style; never overwrite
all local files blindly. No runtime package versions changed in this migration.
Preserve the documented adaptations above, inspect the diff, then run focused
browser tests and the shared-primitive gate in [testing.md](testing.md).
That gate includes keyboard/focus, forms, mutation failures, contrast, mobile
scroll containment, and public-page, Setup and workspace flows. Also run the production UI
smoke when the embedded frontend is delivered.
