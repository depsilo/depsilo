import type { Page } from '@playwright/test'
import { expect, expectResolvedUiPreferences, setUiPreferences, test } from './fixtures/admin-api'

// Brief R-TEST-3: the Admin colour tokens meet their contrast floors in both
// themes, measured from the computed tokens rather than from the literals in
// index.css, so an alias or a theme block that drifts is caught too. The
// brief's spec names map onto this codebase's roles: ink / ink-2 / ink-3 are
// --foreground / --foreground-2 / --muted-foreground; panel, canvas, hover
// and sunken are --card, --background, --accent and --muted; -fg is -text and
// -soft is -fill; a status mark is the bare --ok / --warn / --danger.

const textInks = ['--foreground', '--foreground-2', '--muted-foreground']
const surfaces = ['--card', '--background', '--accent', '--muted']
const tones = ['ok', 'warn', 'danger']

const pairs: Array<[foreground: string, background: string, minimum: number]> = [
  ...textInks.flatMap(ink => surfaces.map(surface => [ink, surface, 4.5] as [string, string, number])),
  ['--muted-foreground', '--brand-soft', 4.5],
  ['--brand-text', '--brand-soft', 4.5],
  ['--brand-text', '--card', 4.5],
  ...tones.flatMap(tone => ['--card', '--background', `--${tone}-fill`].map(surface => [`--${tone}-text`, surface, 4.5] as [string, string, number])),
  ...[...tones.map(tone => `--${tone}`), '--viz-hit', '--viz-fetched', '--viz-neutral'].map(mark => [mark, '--card', 3] as [string, string, number]),
  ['--viz-neutral', '--viz-track', 3],
  ['--input', '--card', 3],
  ['--input', '--background', 3],
  ['--focus-ring', '--card', 3],
  ['--focus-ring', '--background', 3],
  ['--tooltip-ink', '--tooltip-bg', 4.5],
  // The primary button's label, at rest and on its hover fill.
  ['--primary-foreground', '--primary', 4.5],
  ['--primary-foreground', '--ui-btn-primary-hover', 4.5],
]

/** Each token resolved by the browser (aliases and color-mix included) to opaque sRGB. */
async function resolveTokens(page: Page, names: string[]) {
  return page.evaluate(tokenNames => {
    const probe = document.createElement('div')
    document.body.append(probe)
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('no 2d context')
    const resolved: Record<string, [number, number, number, number]> = {}
    for (const name of tokenNames) {
      probe.style.color = `var(${name})`
      const computed = getComputedStyle(probe).color
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = computed
      context.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
      resolved[name] = [r, g, b, a]
    }
    probe.remove()
    return resolved
  }, names)
}

function luminance([r, g, b]: [number, number, number, number]) {
  const channel = (value: number) => {
    const c = value / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrast(a: [number, number, number, number], b: [number, number, number, number]) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme} Admin tokens meet their contrast floors`, async ({ page }) => {
    await setUiPreferences(page, theme, 'en')
    await page.goto('/admin')
    await expectResolvedUiPreferences(page, theme, 'en')
    await expect(page.locator('html')).toHaveAttribute('data-surface', 'admin')

    const names = [...new Set(pairs.flatMap(([foreground, background]) => [foreground, background]))]
    const colours = await resolveTokens(page, names)
    for (const name of names) expect(colours[name][3], `${name} is opaque`).toBe(255)

    const failures = pairs.flatMap(([foreground, background, minimum]) => {
      const ratio = contrast(colours[foreground], colours[background])
      return ratio >= minimum ? [] : [`${foreground} on ${background}: ${ratio.toFixed(2)} < ${minimum}`]
    })
    expect(failures).toEqual([])
  })
}
