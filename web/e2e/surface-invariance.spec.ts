import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { expect, expectResolvedUiPreferences, mockAdminApi, setUiPreferences, test, type UiTheme } from './fixtures/admin-api'

// Brief R-TEST-2: the Admin's visual language is scoped to
// html[data-surface='admin'], so the Portal and first-run Setup must keep
// their computed styles. The fixture holds the computed styles of a fixed
// element list on /, /monitor and the Setup step, light and dark, recorded
// from master before the Admin redesign. Record it again only for a change
// that is meant to restyle the Portal or Setup:
//   SURFACE_FIXTURE_RECORD=1 npx playwright test e2e/surface-invariance.spec.ts

const fixturePath = fileURLToPath(new URL('./fixtures/surface-invariance.json', import.meta.url))
const recording = process.env.SURFACE_FIXTURE_RECORD === '1'

const properties = [
  'background-color', 'color', 'font-size', 'font-family', 'font-weight', 'line-height', 'padding', 'border-radius', 'box-shadow',
] as const

// A rendered height depends on line wrapping and on the CJK fallback font,
// which differ between macOS and the Linux CI runners. Controls declare their
// height, so only theirs is compared.
const heightSelectors: readonly string[] = ['button', 'input', 'select', '[data-slot=button]', '[data-slot=input]']

// The first three visible matches of each selector.
const selectors = [
  'body', '#root > *', 'header', 'nav', 'main', 'footer', 'h1', 'h2', 'h3', 'p', 'a', 'button',
  'input', 'select', 'textarea', 'label', 'summary', 'code', 'pre', 'table', 'th', 'td',
  '[data-slot=card]', '[data-slot=badge]', '[data-slot=button]', '[data-slot=input]', '[data-slot=empty]',
  '[role=tab]', '[role=status]', 'svg',
]

type Snapshot = Record<string, Record<string, string>>

const cases = [
  { id: 'portal-home', path: '/', setup: false },
  { id: 'portal-monitor', path: '/monitor', setup: false },
  { id: 'setup', path: '/admin', setup: true },
] as const

/** Keep every request on the dev server's own files and the mocked API, so
    nothing reaches a backend behind the dev proxy. */
async function confineRequests(page: Page, baseURL: string) {
  const origin = new URL(baseURL).origin
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname.startsWith('/api/v1/') || url.pathname === '/ready') return route.fallback()
    const isAsset = /^\/(src|@|node_modules|assets)\b/.test(url.pathname) || /\.[a-z0-9]+$/i.test(url.pathname)
    if (route.request().resourceType() === 'document' || isAsset) return route.continue()
    return route.abort()
  })
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(({ selectorList, propertyList, heightList }) => {
    const result: Record<string, Record<string, string>> = {}
    for (const selector of selectorList) {
      const visible = [...document.querySelectorAll<HTMLElement | SVGElement>(selector)].filter(element => {
        const rect = element.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== 'hidden'
      })
      visible.slice(0, 3).forEach((element, index) => {
        const style = getComputedStyle(element)
        const names = heightList.includes(selector) ? [...propertyList, 'height'] : propertyList
        result[`${selector} #${index}`] = Object.fromEntries(names.map(name => [name, style.getPropertyValue(name)]))
      })
    }
    return result
  }, { selectorList: selectors, propertyList: [...properties], heightList: [...heightSelectors] })
}

const recorded: Record<string, Snapshot> = {}
const fixture: Record<string, Snapshot> = recording ? {} : JSON.parse(readFileSync(fixturePath, 'utf8'))

test.describe.configure({ mode: recording ? 'serial' : 'parallel' })
test.use({ initialToken: null, viewport: { width: 1440, height: 1000 } })

for (const { id, path, setup } of cases) {
  for (const theme of ['light', 'dark'] as UiTheme[]) {
    test(`${id} ${theme} keeps its computed styles`, async ({ page, baseURL }) => {
      await confineRequests(page, baseURL ?? '')
      if (setup) {
        await mockAdminApi(page, {
          'GET /api/v1/setup/status': { needs_setup: true, token_required: false, listen_port: 23333, token_command: 'depsilo setup token', config_exists: false },
        })
      }
      await setUiPreferences(page, theme, 'zh')
      await page.goto(path)
      await expectResolvedUiPreferences(page, theme, 'zh')
      await expect(page.locator('h1').first()).toBeVisible()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      await page.waitForLoadState('networkidle')
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.surface ?? 'none')).not.toBe('admin')

      const current = await snapshot(page)
      const key = `${id} ${theme}`
      if (recording) {
        recorded[key] = current
        return
      }
      expect(Object.keys(current).length).toBeGreaterThan(20)
      expect(current).toEqual(fixture[key])
    })
  }
}

test.afterAll(() => {
  if (recording && Object.keys(recorded).length === cases.length * 2) {
    writeFileSync(fixturePath, `${JSON.stringify(recorded, null, 1)}\n`)
  }
})
