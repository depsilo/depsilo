import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'

import { expect, mockAdminApi, setUiPreferences, test } from './fixtures/admin-api'
import { OVERVIEW_NOW, overviewScenario, type OverviewScenario } from './fixtures/overview-scenarios'

interface Open { theme?: 'light' | 'dark'; locale?: 'zh' | 'en'; width?: number; height?: number }

async function openOverview(page: Page, name: OverviewScenario, { theme = 'light', locale = 'zh', width = 1616, height = 827 }: Open = {}) {
  await page.clock.setFixedTime(OVERVIEW_NOW)
  await setUiPreferences(page, theme, locale)
  await mockAdminApi(page, overviewScenario(name))
  await page.setViewportSize({ width, height })
  await page.goto('/admin')
  // Wait for the Overview itself, not only for no loading view: the session
  // gate's loading view may not have mounted yet.
  await expect(page.locator('[data-ov-slot="kpis"]')).toBeVisible()
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
  await page.evaluate(() => document.fonts.ready)
}

const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!

// The owner's window (brief R-LAYOUT, topnav-spec "Content"): the header band
// through the Upstream row fits above the fold, key data first.
test('the first screen at 1616x827 holds the header band to the Upstream row', async ({ page }) => {
  await openOverview(page, 'busy')
  const header = await box(page, '[data-admin-page-header]')
  const kpis = await box(page, '[data-ov-slot="kpis"]')
  const fleet = await box(page, '[data-ov-slot="fleet"]')
  const fetches = await box(page, '[data-ov-slot="fetches"]')
  expect(header.y).toBeLessThan(kpis.y)
  expect(kpis.y).toBeLessThan(fleet.y)
  expect(fleet.y + fleet.height).toBeLessThanOrEqual(827)
  expect(fetches.y + fetches.height).toBeLessThanOrEqual(827)
  // Every KPI tile is 96px (R-KPI-2).
  const tiles = await page.locator('[data-dashboard-kpis] > [data-tile]').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height))
  expect(tiles).toEqual(Array(8).fill(96))
})

// Rows share both edges (R-LAYOUT-4): Live fills its fixed slots beside
// Activity, and the Fetches cap balances against the fleet (balance.ts).
for (const name of ['busy', 'sparse', 'trouble'] as const) {
  test(`${name}: panels sharing a row end level, Live slots and the Fetches cap balance`, async ({ page }) => {
    await openOverview(page, name)
    for (const [a, b] of [['activity', 'live'], ['fleet', 'fetches'], ['packages', 'ecosystems']]) {
      const [left, right] = [await box(page, `[data-ov-slot="${a}"] > *`), await box(page, `[data-ov-slot="${b}"] > *`)]
      expect(Math.abs(left.y - right.y), `${a}|${b} top`).toBeLessThanOrEqual(0.5)
      expect(Math.abs(left.y + left.height - right.y - right.height), `${a}|${b} bottom`).toBeLessThanOrEqual(0.5)
    }
    const live = page.locator('[data-dashboard-recent-requests]')
    const slots = Number(await live.getAttribute('data-live-slots'))
    await expect(live.locator('.live-slot')).toHaveCount(slots)
    expect(slots).toBeLessThanOrEqual(8)
    const fetches = page.locator('[data-dashboard-origin-upstreams]')
    const cap = Number(await fetches.getAttribute('data-cap'))
    expect(cap).toBeGreaterThanOrEqual(4)
    expect(cap).toBeLessThanOrEqual(8)
    expect(Number(await fetches.getAttribute('data-fetches-rows'))).toBeLessThanOrEqual(cap)
  })
}

// R-TEST-1: no horizontal page scroll from 320 to 1920, zh and en, and no
// clipped KPI value or cut text that has no other way to be read.
for (const locale of ['zh', 'en'] as const) {
  test(`${locale}: no horizontal scroll from 320 to 1920`, async ({ page }) => {
    for (const name of ['busy', 'trouble', 'crowded'] as const) {
      await openOverview(page, name, { locale })
      for (const width of [320, 390, 768, 1024, 1280, 1440, 1616, 1920]) {
        await page.setViewportSize({ width, height: 900 })
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth), `${name} ${width}`).toBe(width)
        const clipped = await page.locator('[data-dashboard-kpis] [data-tile-value]').evaluateAll(values =>
          values.filter(value => value.scrollWidth > value.clientWidth + 1).map(value => value.textContent))
        expect(clipped, `${name} ${width}`).toEqual([])
        // Spec §10: protection rows and B2 item titles and details never cut
        // their text (no ellipsis, no clamp), at any width.
        const cut = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(
          '.ov-att-title, .ov-att-detail, .ov-att-more, .ov-att-more-titles, .rs-prot-name, .rs-prot-value',
        )].filter(node => {
          const style = getComputedStyle(node)
          const oneLineEllipsis = style.textOverflow === 'ellipsis' && style.whiteSpace === 'nowrap' && style.overflowX !== 'visible'
          return node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1 || oneLineEllipsis || style.webkitLineClamp !== 'none'
        }).map(node => node.textContent))
        expect(cut, `${name} ${width} cut text`).toEqual([])
        // The B2 overflow line (crowded hides items at every width) wraps
        // instead of being cut and ends with its 全部事项 link, inside the line.
        if (name === 'crowded' && [390, 1024, 1280].includes(width)) {
          const more = page.locator('[data-attention-overflow]')
          await expect(more, `${name} ${width} overflow line`).toHaveCount(1)
          const line = await more.evaluate(node => {
            const outer = node.getBoundingClientRect()
            const last = node.lastElementChild as HTMLElement
            const link = last.getBoundingClientRect()
            const nodes = [node, ...node.querySelectorAll<HTMLElement>('*')]
            return {
              // Scroll overflow on the line and its text (a link's touch-target
              // ::after widens the link's own scroll box); no ellipsis or clamp anywhere.
              cut: [node, ...node.querySelectorAll<HTMLElement>('.ov-att-more-titles')].some(text => text.scrollWidth > text.clientWidth + 1)
                || nodes.some(child => getComputedStyle(child).textOverflow === 'ellipsis' || getComputedStyle(child).webkitLineClamp !== 'none'),
              endsWithLink: last.matches('a[href$="/attention"]'),
              linkInside: link.width > 0 && link.left >= outer.left - 0.5 && link.right <= outer.right + 0.5 && link.bottom <= outer.bottom + 0.5,
            }
          })
          expect(line, `${name} ${width} overflow line`).toEqual({ cut: false, endsWithLink: true, linkInside: true })
        }
        // The items of one B2 grid row stay aligned: tops, title lines and bottoms are level.
        const rows = await page.locator('.ov-att-item').evaluateAll(items => {
          const byTop = new Map<number, { title: number; bottom: number }[]>()
          for (const item of items) {
            const box = item.getBoundingClientRect()
            const title = Math.round(item.querySelector('.ov-att-title')!.getBoundingClientRect().top)
            byTop.set(Math.round(box.top), [...(byTop.get(Math.round(box.top)) ?? []), { title, bottom: Math.round(box.bottom) }])
          }
          return [...byTop.values()]
        })
        for (const row of rows) {
          expect(new Set(row.map(item => item.bottom)).size, `${name} ${width} B2 row bottoms`).toBe(1)
          expect(new Set(row.map(item => item.title)).size, `${name} ${width} B2 title lines`).toBe(1)
        }
      }
    }
  })
}

// R-TEST-4: axe, colour contrast included, in both themes and the states
// that use the most colour.
for (const theme of ['light', 'dark'] as const) {
  for (const name of ['busy', 'trouble'] as const) {
    test(`${theme} ${name} Overview passes axe`, async ({ page }) => {
      await openOverview(page, name, { theme, width: 1440, height: 900 })
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
      expect(results.violations.map(violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(' ')).join(', ')}`)).toEqual([])
    })
  }
}
