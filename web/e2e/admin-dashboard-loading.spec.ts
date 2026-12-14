import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'

import { adminApiDefaults, expect, mockAdminApi, setUiPreferences, test } from './fixtures/admin-api'
import { OVERVIEW_NOW, overviewScenario } from './fixtures/overview-scenarios'
import type { AccessLog, DashboardTrendPoint, NowResponse } from '../src/lib/adminApi.types'

/** Rows the Overview's live request tail shows (Dashboard RECENT_REQUESTS). */
const RECENT_ROWS = 8

function recentLog(id: number): AccessLog {
  return {
    id,
    adapter_type: 'pypi',
    method: 'GET',
    cache_key: `pypi/simple/pkg-${id}/pkg-${id}-1.0.0.whl`,
    package_name: `pkg-${id}`,
    version: '1.0.0',
    hit: true,
    cache_result: 'hit',
    upstream: '',
    latency_ms: 18,
    status_code: 200,
    client_ip: '192.168.1.100',
    bytes_sent: 2_097_152,
    upstream_requests: 0,
    upstream_bytes: 0,
    created_at: new Date(Date.now() - id * 60_000).toISOString(),
  }
}

/**
 * Hourly buckets across the fixture's 30-day range, with three isolated busy
 * hours that add up to the period's 1,200 requests. One hour per burst keeps
 * each burst inside a single clock-aligned bar in any time zone.
 */
function trendPoints(): DashboardTrendPoint[] {
  const start = Date.parse('2026-09-03T00:00:00Z') / 1000
  const busyHours = new Set([100, 400, 700])
  return Array.from({ length: 720 }, (_, hour) => {
    const requests = busyHours.has(hour) ? 400 : 0
    const hits = busyHours.has(hour) ? 368 : 0
    return {
      bucket: start + hour * 3600,
      requests,
      hits,
      misses: requests - hits,
      hit_rate: requests > 0 ? hits / requests : 0,
      bytes_served: requests * 611_669,
      bytes_hit: hits * 611_669,
      bytes_miss: (requests - hits) * 611_669,
      upstream_requests: requests - hits,
      upstream_bytes: (requests - hits) * 611_669,
      sum_latency_ms: requests * 42,
      avg_latency_ms: requests > 0 ? 42 : 0,
      errors: 0,
    }
  })
}

function busyNow(): NowResponse {
  const now = adminApiDefaults['GET /api/v1/now'] as NowResponse
  const minute = Math.floor(now.now_unix / 60) * 60
  return {
    ...now,
    rate: { ...now.rate, requests_per_min: 40, has_data: true, service_requests_per_sec: 0.7, service_bytes_per_sec: 2_400_000 },
    sparkline: Array.from({ length: 30 }, (_, index) => ({ t: minute - index * 60, requests: 20 + (index % 7) * 5, hits: 18 })),
  }
}

async function height(locator: Locator): Promise<number> {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return box!.height
}

// First load must hold its shape: the skeletons match the settled regions, and
// no tile claims a storage/measurement fact before its payload exists.
test('Overview first-load skeletons cover the settled layout', async ({ page }) => {
  await setUiPreferences(page, 'light', 'zh')
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const afterRelease = (key: string, body: unknown = adminApiDefaults[key]) => async () => {
    await pending
    return body
  }
  await mockAdminApi(page, {
    'GET /ready': afterRelease('GET /ready'),
    // A busy instance: the Live readouts and the 30-minute strip, the band
    // geometry the skeletons reserve (spec §8: B5 skeleton at 330).
    'GET /api/v1/now': afterRelease('GET /api/v1/now', busyNow()),
    'GET /api/v1/admin/runtime': afterRelease('GET /api/v1/admin/runtime'),
    'GET /api/v1/admin/dashboard': afterRelease('GET /api/v1/admin/dashboard'),
    'GET /api/v1/admin/dashboard/trends': afterRelease('GET /api/v1/admin/dashboard/trends', { points: trendPoints() }),
    // A full tail, so the settled card can be compared with the slots its
    // skeleton reserved.
    'GET /api/v1/admin/logs': afterRelease('GET /api/v1/admin/logs', {
      items: Array.from({ length: RECENT_ROWS }, (_, index) => recentLog(index + 1)),
      total: RECENT_ROWS,
      page: 1,
      page_size: RECENT_ROWS,
    }),
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')
  const status = page.locator('[data-dashboard-status]')
  await expect(status).toHaveText('正在检查服务状态')
  await expect(status).not.toContainText('服务正常')
  await status.click()
  const details = page.getByRole('dialog', { name: '服务状态详情' })
  await expect(details).toBeVisible()
  await expect(details).toContainText('未知')
  await page.keyboard.press('Escape')
  await expect(status).toBeFocused()

  // Loading: the recent-request card reserves one slot per row of the tail.
  const recent = page.locator('[data-dashboard-recent-requests]')
  await expect(recent).toHaveAttribute('aria-busy', 'true')
  const skeletonRows = recent.locator('.ov-skeleton-rows > *')
  await expect(skeletonRows).toHaveCount(RECENT_ROWS)
  const recentLoadingHeight = await height(recent)

  // Loading: no period tile claims a measured figure (a zero included) before
  // the statistics payload exists; each one is busy instead.
  const tiles = page.locator('[data-dashboard-kpis]')
  for (const id of ['cache', 'origin', 'served', 'hit-rate', 'latency', 'time-saved', 'errors']) {
    await expect(tiles.locator(`[data-tile="${id}"]`)).toHaveAttribute('aria-busy', 'true')
  }
  await expect(tiles.locator('[data-tile-value]')).toHaveCount(0)
  await expect(tiles.locator('[data-tile="latency"]')).not.toContainText('ms')

  // Loading: the cache tile must not claim a missing quota before the sample.
  const cache = tiles.locator('[data-tile="cache-usage"]')
  await expect(cache).toHaveAttribute('aria-busy', 'true')
  await expect(cache).not.toContainText('未设置缓存配额')
  await expect(cache).not.toContainText('0 B')
  await expect(page.locator('[data-dashboard-onboarding]')).toHaveCount(0)
  await expect(page.locator('[data-dashboard-benefits]')).not.toContainText('0 B')

  // Loading: the activity card already occupies the chart's footprint and
  // announces that statistics are loading.
  const trends = page.locator('[data-dashboard-trends]')
  await expect(trends).toHaveAttribute('aria-busy', 'true')
  await expect(trends.getByRole('status', { name: '正在加载统计' })).toBeVisible()
  await expect(trends.locator('[data-trend-chart]')).toHaveCount(0)
  const trendsLoadingHeight = await height(trends)

  // Loading: every first load passes through this state, and an audit of any
  // Admin page can sample it, so it meets the same contract as settled pages.
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])

  // Settled: the same regions render real content at a comparable height.
  release()
  await expect(recent).not.toHaveAttribute('aria-busy', 'true')
  await expect(recent.locator('[data-recent-request-id]')).toHaveCount(RECENT_ROWS)
  await expect(recent.locator('.ov-skeleton-rows')).toHaveCount(0)

  const served = page.locator('[data-testid="traffic-served-total"]')
  await expect(served).not.toHaveAttribute('aria-busy', 'true')
  await expect(served.locator('[data-tile-value]')).toHaveText(/^700\s*MB$/)
  await expect(served).toContainText('1,200 次请求')
  await expect(cache.locator('[data-tile-value]')).toHaveText('3%')
  await expect(cache).toContainText('512 MB / 20.0 GB')

  await expect(trends).not.toHaveAttribute('aria-busy', 'true')
  await expect(trends.locator('[data-trend-chart]')).toBeVisible()
  await expect(trends.locator('.act-col[data-requests="400"]')).toHaveCount(3)
  await expect(trends.locator('[data-activity-bursts] li')).toHaveCount(3)
  await expect(status).toHaveText('服务正常')

  // Comparable height: the reserved footprint keeps the cards below from
  // jumping when data arrives, so a reader's place on the page survives the
  // first load. A few pixels of row-metric difference are tolerated.
  expect(Math.abs(await height(recent) - recentLoadingHeight)).toBeLessThanOrEqual(12)
  expect(Math.abs(await height(trends) - trendsLoadingHeight)).toBeLessThanOrEqual(12)
})

// Settle the Overview, then hold every query and reload: the cold load a
// returning operator sees (shapeMemory). Returns the release and a reader of
// slot tops and heights.
async function coldReload(page: Page, scenario: 'sparse' | 'trouble') {
  await page.clock.setFixedTime(OVERVIEW_NOW)
  await setUiPreferences(page, 'light', 'zh')
  await mockAdminApi(page, overviewScenario(scenario))
  await page.setViewportSize({ width: 1616, height: 827 })
  await page.goto('/admin')
  const grid = page.locator('[data-dashboard-root]')
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
  await expect(grid).toHaveAttribute('data-ov-layout', scenario === 'trouble' ? 'busy' : 'sparse')
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route(/\/api\/v1\/(admin\/(dashboard|logs|runtime|upstreams|security|cache|blocklist|capabilities)|now|stats)/, async route => {
    await pending
    await route.fallback()
  })
  await page.reload()
  await expect(grid).toHaveAttribute('data-ov-layout', 'loading')
  await expect(page.locator('[data-dashboard-trends]').getByRole('status', { name: '正在加载统计' })).toBeVisible()
  const slots = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('[data-ov-slot]')].map(slot => {
    const box = slot.getBoundingClientRect()
    return [slot.dataset.ovSlot!, { top: Math.round(box.y), height: Math.round(box.height) }]
  })))
  return { grid, release, slots }
}

const BELOW = ['kpis', 'activity', 'live', 'fleet', 'packages', 'security']

// A returning operator on a nearly idle instance (the owner's): the skeletons
// take the shape the page last settled at (shapeMemory), so the blocks keep
// their places when the data lands instead of collapsing from the busy shape.
test('a cold reload of a sparse Overview keeps every block where it settles', async ({ page }) => {
  const { grid, release, slots } = await coldReload(page, 'sparse')
  const loading = await slots()
  release()
  await expect(grid).toHaveAttribute('data-ov-layout', 'sparse')
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
  const settled = await slots()
  for (const name of BELOW) {
    expect(loading[name]?.top, `${name} while loading`).toBeGreaterThan(0)
    expect(Math.abs(settled[name].top - loading[name].top), `${name} top`).toBeLessThanOrEqual(4)
  }
})

// R-STATE-5, spec §8: B2 reserves nothing while the status loads, and no
// titled 需要关注 panel appears before the status is known. Every block keeps
// its position while loading; when B2 arrives the blocks below it move down
// by exactly B2's height plus the grid gap, and nothing else shifts.
test('a cold reload of an Overview in trouble moves the blocks below B2 by its height only', async ({ page }) => {
  const { grid, release, slots } = await coldReload(page, 'trouble')
  await expect(page.locator('[data-ov-slot="attention"]')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '需要关注' })).toHaveCount(0)
  const loading = await slots()
  release()
  await expect(grid).toHaveAttribute('data-ov-layout', 'busy')
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
  await expect(page.locator('[data-attention-form="panel"]')).toHaveCount(1)
  const settled = await slots()
  const gap = await grid.evaluate(node => Number.parseFloat(getComputedStyle(node).rowGap))
  const push = settled.attention.height + gap
  expect(settled.context.top, 'context top').toBe(loading.context.top)
  expect(settled.context.height, 'context height').toBe(loading.context.height)
  expect(settled.baseline?.height ?? 0, 'baseline line kept its slot').toBe(loading.baseline?.height ?? 0)
  expect(Math.abs(settled.kpis.top - loading.kpis.top - push), 'kpis move by B2 + gap').toBeLessThanOrEqual(1)
  for (const name of BELOW) {
    expect(loading[name]?.top, `${name} while loading`).toBeGreaterThan(0)
    expect(Math.abs(settled[name].top - loading[name].top - push), `${name} moves by B2 + gap only`).toBeLessThanOrEqual(4)
  }
})
