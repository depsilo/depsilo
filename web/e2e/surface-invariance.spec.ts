import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { expect, expectResolvedUiPreferences, mockAdminApi, setUiPreferences, test, type AdminApiOverrides, type UiTheme } from './fixtures/admin-api'

// Brief R-TEST-2: the Admin's visual language is scoped to
// html[data-surface='admin'], so the Portal and first-run Setup must keep
// their computed styles. For /, /monitor (also with a latency beat's detail
// open) and the Setup step, light and dark, the fixture holds the computed
// styles of a fixed element list, plus the type (size, line height, family,
// weight) of every visible element that holds text: a label's children
// inherit a button's line height, so that change shows on its spans, not on
// the button. It was recorded from master before the Admin redesign. Record
// it again only for a change meant to restyle the Portal or Setup, against a
// dev server of the commit that defines "before":
//   PLAYWRIGHT_REUSE_SERVER=1 PLAYWRIGHT_PORT=<port> SURFACE_FIXTURE_RECORD=1 npx playwright test e2e/surface-invariance.spec.ts

const fixturePath = fileURLToPath(new URL('./fixtures/surface-invariance.json', import.meta.url))
const recording = process.env.SURFACE_FIXTURE_RECORD === '1'

// The transition pair catches a shared control whose --ui-transition-* read
// stops resolving on the Portal: the duration would compute as 0s.
const properties = [
  'background-color', 'color', 'font-size', 'font-family', 'font-weight', 'line-height', 'letter-spacing', 'font-variant-numeric',
  'padding', 'border-radius', 'box-shadow', 'transition-property', 'transition-duration',
] as const

// A rendered height depends on line wrapping and on the CJK fallback font,
// which differ between macOS and the Linux CI runners. Controls declare their
// height, so only theirs is compared.
const heightSelectors: readonly string[] = ['button', 'input', 'select', '[data-slot=button]', '[data-slot=input]']

// The first three visible matches of each selector.
const selectors = [
  'body', '#root > *', 'header', 'nav', 'main', 'footer', 'h1', 'h2', 'h3', 'p', 'a', 'button', 'span',
  'input', 'select', 'textarea', 'label', 'summary', 'code', 'pre', 'table', 'th', 'td',
  '[data-slot=card]', '[data-slot=badge]', '[data-slot=button]', '[data-slot=input]', '[data-slot=empty]',
  '[role=tab]', '[role=status]', '[data-heartbeat-detail]', 'svg',
]

interface Snapshot {
  elements: Record<string, Record<string, string>>
  /** Each distinct `tag size/line-height family weight` among visible elements with their own text. */
  text: string[]
}

const stats = {
  service: { version: 'dev', status: 'healthy' },
  week: {},
  extra_indexes: [],
  upstreams: [{ id: 101, name: 'PyPI primary', adapter: 'pypi', url: 'https://pypi.org/simple', healthy: true, avg_latency_ms: 84, success_rate: 1 }],
}
const latencySeries = {
  '101': [101, 202, 303].map((latency_ms, index) => ({ time: new Date(Date.UTC(2026, 6, 28, 8, index * 30)).toISOString(), latency_ms, healthy: true, requests: 4 })),
}

const cases: { id: string; path: string; api?: AdminApiOverrides; open?: (page: Page) => Promise<void> }[] = [
  { id: 'portal-home', path: '/' },
  { id: 'portal-monitor', path: '/monitor' },
  {
    id: 'portal-monitor-heartbeat',
    path: '/monitor',
    api: { 'GET /api/v1/stats': stats, 'GET /api/v1/latency-series': latencySeries },
    // Keyboard focus opens the newest beat's detail.
    open: async page => {
      const heartbeat = page.locator('[data-upstream-heartbeat]').first()
      await heartbeat.focus()
      await expect(heartbeat.locator('[data-heartbeat-detail]')).toBeVisible()
    },
  },
  {
    id: 'setup',
    path: '/admin',
    api: { 'GET /api/v1/setup/status': { needs_setup: true, token_required: false, listen_port: 23333, token_command: 'depsilo setup token', config_exists: false } },
  },
]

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
    const visible = (element: Element) => {
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== 'hidden'
    }
    const elements: Record<string, Record<string, string>> = {}
    for (const selector of selectorList) {
      const matches = [...document.querySelectorAll<HTMLElement | SVGElement>(selector)].filter(visible)
      matches.slice(0, 3).forEach((element, index) => {
        const style = getComputedStyle(element)
        const names = heightList.includes(selector) ? [...propertyList, 'height'] : propertyList
        elements[`${selector} #${index}`] = Object.fromEntries(names.map(name => [name, style.getPropertyValue(name)]))
      })
    }
    const text = new Set<string>()
    for (const element of document.body.querySelectorAll('*')) {
      const ownText = [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '')
      if (!ownText || !visible(element)) continue
      const style = getComputedStyle(element)
      text.add(`${element.tagName.toLowerCase()} ${style.fontSize}/${style.lineHeight} ${style.fontFamily.split(',')[0]} ${style.fontWeight}`)
    }
    return { elements, text: [...text].sort() }
  }, { selectorList: selectors, propertyList: [...properties], heightList: [...heightSelectors] })
}

const recorded: Record<string, Snapshot> = {}
const fixture: Record<string, Snapshot> = recording ? {} : JSON.parse(readFileSync(fixturePath, 'utf8'))

test.describe.configure({ mode: recording ? 'serial' : 'parallel' })
test.use({ initialToken: null, viewport: { width: 1440, height: 1000 } })

for (const { id, path, api, open } of cases) {
  for (const theme of ['light', 'dark'] as UiTheme[]) {
    test(`${id} ${theme} keeps its computed styles`, async ({ page, baseURL }) => {
      await confineRequests(page, baseURL ?? '')
      if (api) await mockAdminApi(page, api)
      await setUiPreferences(page, theme, 'zh')
      await page.goto(path)
      await expectResolvedUiPreferences(page, theme, 'zh')
      await expect(page.locator('h1').first()).toBeVisible()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      await page.waitForLoadState('networkidle')
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.surface ?? 'none')).not.toBe('admin')
      if (open) await open(page)

      const current = await snapshot(page)
      const key = `${id} ${theme}`
      if (recording) {
        recorded[key] = current
        return
      }
      expect(Object.keys(current.elements).length).toBeGreaterThan(20)
      expect(current.text.length).toBeGreaterThan(5)
      expect(current).toEqual(fixture[key])
    })
  }
}

test.afterAll(() => {
  if (recording && Object.keys(recorded).length === cases.length * 2) {
    writeFileSync(fixturePath, `${JSON.stringify(recorded, null, 1)}\n`)
  }
})
