# Depsilo Brand Assets

`docs/brand/` holds the only masters of the Depsilo brand assets. The web UI,
the desktop app, the documentation and release material copy from here; do
not maintain a second set of graphics downstream. The repository keeps no PNG
exports or social images: render them from these SVG masters when needed.

## Mark

The official mark is an **open repository boundary around a cache module**:
two blue walls outline an unclosed hexagon, and a green module, the cached
dependency, sits in the middle. The open boundary stands for an open,
auditable repository boundary; the green module for dependencies that are
cached and reused. Together they say what Depsilo does: dependencies come into
the repository and are reused. The mark avoids common motifs such as initials,
database cylinders, package boxes, shields or lightning bolts. Never close the
two walls into a solid hexagon.

The wordmark is always written **Depsilo**. The descriptor is **Repository
Cache Control** and the brand line is **Dependencies closer. Builds faster.**
The Chinese name 依仓 may appear as a localized description, but it never
replaces the wordmark. The mark itself carries no tagline.

## Assets

| File | Background | Use |
| --- | --- | --- |
| `icon-light.svg` | Light | Light UI; master of the standalone icon |
| `icon-dark.svg` | Dark | Dark UI and dark release material |
| `logo-horizontal-light.svg` | Light | Website header and horizontal document banners |
| `logo-horizontal-dark.svg` | Dark | Dark headers and horizontal banners |
| `logo-stacked-light.svg` | Light | README, splash screen and About page |
| `logo-stacked-dark.svg` | Dark | Dark README and showcase use |
| `web/src/assets/favicon.svg` | Automatic | Optically corrected version whose shell blue follows the system theme; Vite gives it a content-hashed URL at build time |

A file name names the background the file is made for, not the lightness of
the artwork. The mark is in color and uses the same blue and green on light
and dark backgrounds; the dark versions change only the foreground color of
the wordmark and descriptor, and the lightness of the favicon's shell blue.

The wordmark and descriptor are **converted to outlines** (from Inter, the
`@fontsource-variable/inter` package in `web/node_modules/`), so no published
asset depends on font fallback. Keep it that way when regenerating them: never
write `<text>` into an official asset.

## Color

| Token | Value | Role |
| --- | --- | --- |
| Electric Blue | `#3B82F6` | Primary brand color; speed and infrastructure |
| Deep Blue | `#2563EB` | Structure and depth |
| Cache Green | `#22C55E` | Cache hits and stored dependencies |
| Deep Green | `#16A34A` | Depth of the cache module |
| Ink | `#0F172A` | Wordmark, typography and dark backgrounds |
| Slate | `#64748B` | Secondary text |
| Surface | `#E5E7EB` | Borders and neutral surfaces |

On light backgrounds the wordmark is Ink. On dark backgrounds the wordmark is
white and the descriptor `#CBD5E1` / `#94A3B8`. Status colors stay with the
product's design tokens: never change what a warning, error or health color
means to match the brand.

## Usage rules

- Clear space: keep at least 0.25× the mark's width free around it. In compact
  UI, do not let neighboring icons or text into the opening of the mark.
- Minimum size: the symbol at 16px (24px recommended); the horizontal wordmark
  140px wide (180px recommended), and at least 240px with the descriptor.
- Do not close the mark into a solid hexagon, recolor the cache module to show
  a status, add shadows, stretch, rotate or outline it, or place the color mark
  on a low-contrast blue or green background.
- The mark must stay legible at 16, 24, 28 and 32px. Where the UI pairs the
  icon with text, write `Depsilo` with its official capitalization.
- The web app's top bar shows the mark at 20px beside the wordmark
  「Depsilo」 on every page, signed in or out; the brand links to Quick
  Start (`/`).
- Never use the logo as a status icon; health, cache hits and warnings keep
  their own semantic components.
- SVGs are self-contained: no remote fonts, filters or other network
  resources.
- When a master changes, update `web/src/components/Logo.tsx`,
  `web/src/assets/favicon.svg` and `assets/macos/icon.svg` (the Linux install
  script reuses it) to match, and check them on light and dark backgrounds and
  at the minimum sizes. Vite serves the favicon under a content-hashed URL, so
  browsers fetch a changed icon at once, without clearing caches or renaming
  the file.

## Brand and product theme

The product UI takes its colors from the one design token set on `:root` in
`web/src/index.css`, which every page of the web app reads, including the
`--logo-mark` tokens that `Logo.tsx` uses, and those tokens evolve
independently of this guide. A brand update changes the mark, the wordmark,
the favicon, the app icons and the brand copy; it does not change the
product's semantic tokens or page layouts.
