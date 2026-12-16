import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { adminRouteManifest } from '../src/admin/routes'
import {
  expect,
  expectResolvedUiPreferences,
  mockAdminApi,
  setUiPreferences,
  test,
  type UiLocale,
  type UiTheme,
} from './fixtures/admin-api'

interface AccessibilityCase {
  route: string
  width: number
  theme: UiTheme
  locale: UiLocale
}

async function assertAxe(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(result.violations).toEqual([])
}

async function assertAccessibleDocument(page: Page, width: number) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  // Icon-only controls (React writes the bare data-icon-button prop as "true",
  // so match the attribute's presence) and every control in the bar's right
  // cluster: 40x40 on a coarse pointer or at 700px and narrower, else >=24x24.
  const undersized = await page.locator('[data-icon-button]:visible, .admin-topbar-end > :visible').evaluateAll(controls => {
    const minimum = window.matchMedia('(pointer: coarse), (max-width: 700px)').matches ? 40 : 24
    return controls.flatMap(control => {
      const rect = control.getBoundingClientRect()
      if (rect.width >= minimum && rect.height >= minimum) return []
      const name = control.getAttribute('aria-label') ?? control.textContent?.trim() ?? control.tagName
      return [`${name}: ${Math.round(rect.width)}x${Math.round(rect.height)} < ${minimum}`]
    })
  })
  expect(undersized).toEqual([])
  expect(await page.locator('[data-icon-button]:visible, .admin-topbar-end > :visible').count()).toBeGreaterThan(0)
  expect(await page.locator('#root *:visible').evaluateAll(elements => elements.filter(element => {
    const spacing = getComputedStyle(element).letterSpacing
    return spacing !== 'normal' && Math.abs(Number.parseFloat(spacing)) > 0.01
  }).length)).toBe(0)
  await assertAxe(page)
}

async function assertAccessibleRoute(page: Page, testCase: AccessibilityCase) {
  const { route, width, theme, locale } = testCase
  await page.setViewportSize({ width, height: width <= 390 ? 844 : 1000 })
  await setUiPreferences(page, theme, locale)
  await page.goto(route)
  await expectResolvedUiPreferences(page, theme, locale)
  await expect(page.locator('h1')).toBeVisible()
  await assertAccessibleDocument(page, width)
}

test('every registered Admin route passes the desktop accessibility contract', async ({ page }) => {
  test.setTimeout(120_000)
  const width = 1440
  const theme = 'dark'
  const locale = 'en'
  await page.setViewportSize({ width, height: 1000 })
  await setUiPreferences(page, theme, locale)

  for (const route of adminRouteManifest) {
    await test.step(`${route.id}: ${route.href}`, async () => {
      await page.goto(route.href)
      await expectResolvedUiPreferences(page, theme, locale)
      await expect(page.locator('h1')).toBeVisible()
      await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(1)
      await assertAccessibleDocument(page, width)
    })
  }
})

const representativeAdminCases = [
  { route: '/admin', width: 390, theme: 'light', locale: 'zh' },
  { route: '/admin/upstreams', width: 390, theme: 'light', locale: 'zh' },
  { route: '/admin/security', width: 390, theme: 'light', locale: 'zh' },
  { route: '/admin/settings', width: 390, theme: 'light', locale: 'zh' },
] satisfies readonly AccessibilityCase[]

for (const testCase of representativeAdminCases) {
  test(`${testCase.route} ${testCase.width} ${testCase.theme} ${testCase.locale} passes the Admin accessibility contract`, async ({ page }) => {
    await assertAccessibleRoute(page, testCase)
  })
}

test.describe('unauthenticated Admin login', () => {
  test.use({ initialToken: null })

  test('/admin/login passes the accessibility contract', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await setUiPreferences(page, 'light', 'zh')
    await page.goto('/admin/login')
    await expectResolvedUiPreferences(page, 'light', 'zh')
    await expect(page.locator('h1')).toBeVisible()
    await assertAxe(page)
  })
})

test('opened mobile Admin drawer passes axe and restores trigger focus', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/admin')

  const trigger = page.getByRole('button', { name: /打开导航/ })
  await trigger.click()
  const drawer = page.getByRole('dialog', { name: /主导航/ })
  await expect(drawer).toBeVisible()
  await expect(drawer.getByRole('link', { name: '总览', exact: true })).toBeFocused()
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])

  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
})

// The public pages with a mixed set of mirrors (healthy, degraded, failed,
// unobserved, in use and standby), so every status word, tone and chip shows.
const publicStats = {
  service: { status: 'healthy', version: 'v0.16.0', uptime_seconds: 90_000 },
  today: { total_requests: 40, hit_count: 30, miss_count: 10, hit_rate: 0.75, bytes_served: 4_096_000, bytes_saved: 3_072_000 },
  week: { total_requests: 300, hit_count: 240, hit_rate: 0.8, bytes_saved: 20_480_000 },
  cache: { total_files: 120, total_size_bytes: 52_428_800 },
  series: { interval_minutes: 5, points: [] },
  upstreams: [
    { id: 1, name: 'pypi-mirror', adapter: 'pypi', url: 'https://pypi.example', healthy: true, avg_latency_ms: 40, success_rate: 1, has_observations: true, in_use: true },
    { id: 2, name: 'slow mirror', adapter: 'npm', url: 'https://slow.example', healthy: true, avg_latency_ms: 1400, success_rate: 0.97, has_observations: true, in_use: true },
    { id: 3, name: 'ruby-china', adapter: 'rubygems', url: 'https://gems.ruby-china.com', healthy: false, avg_latency_ms: 0, success_rate: 0, has_observations: true, in_use: true },
    { id: 4, name: 'official', adapter: 'go', url: 'https://proxy.golang.org', healthy: false, avg_latency_ms: 0, success_rate: 0, has_observations: true, in_use: false },
    { id: 5, name: 'new mirror', adapter: 'go', url: 'https://new.example', healthy: true, avg_latency_ms: 0, success_rate: 1, has_observations: false, in_use: true },
  ],
}

for (const signedIn of [false, true]) {
  test.describe(`public pages ${signedIn ? 'signed in' : 'signed out'}`, () => {
    if (!signedIn) test.use({ initialToken: null })

    for (const route of ['/', '/monitor']) {
      for (const theme of ['light', 'dark'] as const) {
        for (const width of [1440, 390]) {
          test(`${route} ${width} ${theme} passes the accessibility contract`, async ({ page }) => {
            await mockAdminApi(page, { 'GET /api/v1/stats': publicStats })
            await assertAccessibleRoute(page, { route, width, theme, locale: width === 390 ? 'zh' : 'en' })
          })
        }
      }
    }
  })
}

test.describe('first-run Setup', () => {
  test.use({ initialToken: null })

  for (const width of [320, 1440]) {
    test(`Setup at ${width}px passes axe without widening the page`, async ({ page }) => {
      await mockAdminApi(page, {
        'GET /api/v1/setup/status': { needs_setup: true, token_required: true, listen_port: 23333, token_command: 'depsilo setup token', config_exists: false },
      })
      await page.setViewportSize({ width, height: width <= 390 ? 844 : 1000 })
      await setUiPreferences(page, 'light', 'zh')
      await page.goto('/admin')
      await expect(page.getByRole('button', { name: '完成初始化' })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await assertAxe(page)
    })
  }
})
