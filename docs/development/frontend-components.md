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
  `--ui-tooltip-leading` (`web/src/index.css`), never the inherited root
  font: 14px on the Portal and Setup, 12/18 under the Admin, whose type
  scale has no role below 12px. Popover copy is 14/20 by default; the
  Overview's metric definitions set the Admin body (13/20) with 12/18 notes.
- Dialog and Sheet close controls are localized and have a 40px target.
  Callers retain pending-operation dismissal guards and focus destinations.
- TableContainer is a named, focusable local scroll region. Table itself does
  not add another scroll wrapper. Empty/error states live outside that region.
- Capacity and bounded counts use Meter. Transfer completion uses Progress;
  unknown totals use its indeterminate state. An unknown quota has no meter.
- Alert's success/warning/error colors use existing semantic tokens. Skeleton
  and indeterminate progress respect reduced motion.

## Theme and business compositions

`web/src/index.css` owns the theme. Route-specific layout CSS loads with its
route (including PortalApp, Dashboard, and ConnectProject), keeping it out of
the initial shared assets. Generic components use shadcn semantic
roles directly; Dashboard surfaces and status colors also resolve through
this shared theme. Light tokens live on `:root` and dark tokens once under
`[data-theme="dark"]`: the pre-paint script in `web/index.html` resolves the
stored preference (default: follow the system) and sets `data-theme` and the
`color-scheme` meta before first paint, so do not repeat dark tokens under
`prefers-color-scheme`. Chart
series, the blue Dashboard action accent, and Portal branding retain explicit
semantic roles rather than creating another generic component layer.

Keep compositions that own product behavior or a repeated layout contract:
DataTable's typed column projection, QueryErrorState's retry state,
SectionHeader's responsive heading/action layout, Metric's directional delta
meaning, StatusDot's health mapping, and the icon/brand catalogs. Toast adapts
the application's notification interface to the existing Sonner provider.
Dashboard, connection verification, upstream, policy, and request components
remain product modules built from shared primitives.

The Overview is a dense cockpit: eight period tiles, then cards for traffic,
upstreams and storage, and what needs an operator. Its two data series, what
the cache answered and what went to an Upstream, keep `--dash-hit` and
`--dash-miss` everywhere on the page and nothing else uses them; the pair is
checked for colour-vision separation and 3:1 contrast on both card surfaces.
Status always pairs a colour with a glyph.

The activity chart is plain stacked columns, not a charting library, because
request counts are sparse and bursty: bars need no interpolation between
buckets. Each bar is an exact sum of the trend API's buckets, re-cut to a span
that divides a day (`web/src/lib/overviewCockpit.ts`); bucket scope, sample
counts, and units are domain data and must not be replaced with demo data or
changed to match a visual example. The chart is keyboard-readable, and the
"recent bursts" list beneath it is its table view.

Interactive rows on the Overview size from `--dash-target`: 24px for a fine
pointer, 40px on touch devices and below the 700px container width. That is
the Admin's target rule (`web/AGENTS.md`): icon-only controls reach 40px on a
coarse pointer and at 700px or narrower, while on a fine pointer the dense
controls may draw at 24px (the `--ui-control-*` scale in `web/src/index.css`).

The Admin shell is a 48px top bar (`MainLayout.tsx`, `admin-shell.css`): the
brand and version, the workspace tabs, then the portal link, instance
management, the language and theme controls and the account menu. When the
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
