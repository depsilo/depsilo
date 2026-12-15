# Frontend component ownership

Admin, Portal, and Setup share the shadcn `base-nova` component family under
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
  `--ui-tooltip-leading`, never the inherited root font: 14px on the Portal
  and Setup (`:root` in `web/src/index.css`), 12/18 under the Admin
  (`web/src/admin/admin-theme.css`), whose type scale has no role below
  12px. Popover copy is 14/20 by default; the Overview's metric definitions
  set the Admin body (13/20) with 12/18 notes.
- Dialog and Sheet close controls are localized icon buttons
  (`size="icon"`), so they follow the button scale: 40px on the Portal and
  Setup, and in the Admin 32px on a fine pointer and 40px on a coarse pointer
  or at 700px or narrower (the target rule below). Callers retain
  pending-operation dismissal guards and focus destinations.
- TableContainer is a named, focusable local scroll region. Table itself does
  not add another scroll wrapper. Empty/error states live outside that region.
- Capacity and bounded counts use Meter. Transfer completion uses Progress;
  unknown totals use its indeterminate state. An unknown quota has no meter.
- Alert's success/warning/error colors use existing semantic tokens. Skeleton
  and indeterminate progress respect reduced motion. In the Admin an
  indeterminate bar holds still: the live dot beside it, which pulses once
  every 2s, already shows the work in progress.

## Theme and business compositions

`web/src/index.css` owns the shared theme: its `:root` tokens are what the
Portal and first-run Setup render. The Admin's language re-points the same
names under `:root[data-surface='admin']` in `web/src/admin/admin-theme.css`,
which `AdminApp.tsx` imports, so it loads with the lazy Admin chunk and stays
out of the initial shared assets. `useDocumentSurface` marks `<html>` with the
mounted surface, so Base UI portals read the same values. Shared primitives
read tokens (`--ui-btn-*`, `--ui-field-*`, `--ui-tooltip-*`, `--ui-badge-*`,
`--ui-empty-*`), and nothing under `web/src/components/` selects on
`[data-surface]`: an Admin-only rule for a shared part goes in
`admin-theme.css`. The tokens' `:root` defaults keep the Portal and Setup as
they were, which `web/unit/controlTokens.test.ts` and
`web/e2e/surface-invariance.spec.ts` check. Route-specific layout CSS
loads with its route (including PortalApp, ConnectProject and the Admin
workspaces' stylesheets), keeping it out of the initial shared assets.
Generic components use shadcn semantic roles directly. Light tokens live on
`:root` and dark tokens once under `[data-theme="dark"]`; the Admin restates
its dark values once, under
`:root[data-surface='admin'][data-theme='dark']`. The pre-paint script in
`web/index.html` resolves the stored preference (default: follow the system)
and sets `data-theme` and the `color-scheme` meta before first paint, so do
not repeat dark tokens under `prefers-color-scheme`. Chart series
(`--viz-*`), status tones, the brand interaction accent and Portal branding
retain explicit semantic roles rather than creating another generic
component layer.

Keep compositions that own product behavior or a repeated layout contract:
DataTable's typed column projection, Metric's directional delta meaning,
StatusMark's state shapes (the Admin's marks; the Portal keeps StatusDot's
health dot), and the icon/brand catalogs. The Admin's page and panel parts
live in `web/src/admin/components/`: AdminPage draws the header band (the
title or the workspace's sub-page tabs, a status slot and the actions),
AdminPanel a panel with its 36px header bar, one chip, one action and an
optional footer, ListPanel a list's toolbar, table and pager as one panel,
KeyValueList aligned label and value rows, PanelState the loading, error and
empty bodies (PanelLoading, PanelError, PanelEmpty), and Notice the toned
notices. QueryErrorState's retry state remains for the Portal's Monitor.
Toast adapts the application's notification interface to the existing Sonner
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

The Admin sizes controls and rows from one scale in
`web/src/admin/admin-theme.css`. On a fine pointer `--ui-control-xs`, `-sm`,
`-md` and `-lg` are 24, 28, 32 and 40px; a coarse pointer or a window 700px
or narrower raises them to 40, 40, 40 and 44px, and raises `--ui-target`,
the height of an interactive row such as the Overview's recent requests,
from 24 to 40px. That is the Admin's target rule (`web/AGENTS.md`): icon-only
controls reach 40px on a coarse pointer and at 700px or narrower, while on a
fine pointer the dense controls may draw at 24px. Buttons and fields read the
scale through `--ui-btn-*` and `--ui-field-*`, and an icon button
(`size="icon"`) is `md`. The Portal and Setup keep their own sizes, the
`:root` values in `web/src/index.css`.

Motion is short. Controls change colour over `--ui-transition-duration`,
120ms in the Admin and 150ms on the Portal and Setup: buttons, toggles, tabs
and segmented items, fields, selects, checkboxes, switches, table rows and
chips; a switch's thumb slides over the same time. Admin buttons do not move
when pressed (`--ui-btn-press: 0px`). Popups keep their own brief
entry and exit: a tooltip fades and grows from 95% over 150ms, a select menu
or a dialog takes 100ms, and a sheet slides in over 200ms above a 150ms
scrim. Meters and progress bars ease a new width over 300ms, and the
Overview's attention list eases its height over 150ms. On a settled Admin
page the live dot, which pulses once every 2s, is the only animation that
does not stop; skeletons pulse and refresh icons spin only while data loads.
Reduced motion stops all of it (`web/src/index.css`).

The Admin shell is a 48px top bar (`MainLayout.tsx`, `admin-shell.css`),
preceded by a skip link to the main content: the brand and version, the six
workspace tabs, then the portal link, the language and theme controls,
instance management (administrators only) and the account menu. When the
row does not fit, `useTopBarFit` steps through fit levels, each hiding one
more thing (tab icons, the portal label, then the tabs, the links, the
wordmark and the preferences), and writes the level to `data-fit`. Under
1024px the tabs always move into the navigation Sheet
(`AdminNavigationSheet.tsx`), which carries everything the bar hides. A page's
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
scroll containment, and Admin/Portal/Setup flows. Also run the production UI
smoke when the embedded frontend is delivered.
