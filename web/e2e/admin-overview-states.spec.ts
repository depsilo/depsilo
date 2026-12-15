import type { Page } from '@playwright/test'

import { expect, mockAdminApi, setUiPreferences, test } from './fixtures/admin-api'
import { OVERVIEW_NOW, overviewScenario, type OverviewScenario } from './fixtures/overview-scenarios'

/** Opens /admin on one spec §8 state at the owner's window and waits until no block is busy. */
async function openOverview(page: Page, name: OverviewScenario, viewport = { width: 1616, height: 827 }) {
  await page.clock.setFixedTime(OVERVIEW_NOW)
  await setUiPreferences(page, 'light', 'zh')
  await mockAdminApi(page, overviewScenario(name))
  await page.setViewportSize(viewport)
  await page.goto('/admin')
  await expect(page.locator('[data-ov-layout]')).not.toHaveAttribute('data-ov-layout', 'loading')
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
}

const slots = (page: Page) => page.locator('[data-ov-slot]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-ov-slot')))
const ALL_BLOCKS = ['kpis', 'activity', 'live', 'fleet', 'fetches', 'packages', 'ecosystems', 'security', 'storage', 'runtime']

// Busy (spec §8): every block, values with deltas, the peaks list, 8 Live
// rows, and no warning or danger colour anywhere on a healthy page.
test('busy Overview renders every block and no trouble tone', async ({ page }) => {
  await openOverview(page, 'busy')
  await expect(page.locator('[data-ov-layout]')).toHaveAttribute('data-ov-layout', 'busy')
  expect(await slots(page)).toEqual(['context', ...ALL_BLOCKS])
  await expect(page.locator('[data-dashboard-status]')).toHaveText('服务正常')
  await expect(page.locator('[data-dashboard-status]')).toHaveAttribute('data-tone', 'ok')
  await expect(page.locator('[data-ov-slot="context"]')).toHaveText('箭头对比前 30 天')
  await expect(page.locator('[data-dashboard-kpis] [data-tile-delta]').first()).toBeVisible()
  await expect(page.locator('[data-dashboard-trends] [data-activity-bursts] li')).toHaveCount(3)
  await expect(page.locator('[data-dashboard-recent-requests] [data-recent-request-id]')).toHaveCount(8)
  await expect(page.locator('[data-dashboard-recent-requests]')).toHaveAttribute('data-live-slots', '8')
  await expect(page.locator('[data-dashboard-live] [data-live-strip]')).toHaveCount(1)
  await expect(page.locator('main').locator('[data-tone="warning"], [data-tone="danger"], [data-attention-tone]')).toHaveCount(0)
})

// Sparse (spec §8, R-STATE-1, R-KPI-5): one request reads as counts, not
// rates; Activity is compact; Live has the idle line with the last request.
test('sparse Overview uses count forms, the compact chart and the idle line', async ({ page }) => {
  await openOverview(page, 'sparse')
  await expect(page.locator('[data-ov-layout]')).toHaveAttribute('data-ov-layout', 'sparse')
  expect(await slots(page)).toEqual(['context', ...ALL_BLOCKS])
  const kpis = page.locator('[data-dashboard-kpis]')
  await expect(kpis.locator('[data-tile="hit-rate"] [data-tile-value]')).toHaveText('0 / 1')
  await expect(kpis.locator('[data-tile="hit-rate"]').getByRole('img')).toHaveCount(0)
  await expect(kpis.locator('[data-tile="served"] [data-tile-context]')).toHaveText('1 次请求')
  await expect(kpis.locator('[data-tile="cache"]')).toContainText('尚无命中')
  const activity = page.locator('[data-dashboard-trends]')
  await expect(activity.locator('[data-compact]').first()).toBeVisible()
  await expect(activity.locator('[data-activity-bursts]')).toHaveCount(0)
  await expect(activity.locator('.act-col[data-requests="1"]')).toHaveCount(1)
  const live = page.locator('[data-dashboard-recent-requests]')
  await expect(live.locator('[data-live-state="idle"]')).toContainText('numpy')
  await expect(live.locator('[data-live-strip]')).toHaveCount(0)
  await expect(live.locator('[data-recent-request-id]')).toHaveCount(1)
  // The blank slots stay as ruled rows, fewer beside the compact chart, so
  // the row ends level (R-IA-11).
  const slotCount = Number(await live.getAttribute('data-live-slots'))
  expect(slotCount).toBeLessThan(8)
  await expect(live.locator('.live-slot')).toHaveCount(slotCount)
  await expect(page.locator('[data-dashboard-origin-upstreams] [data-fetches-rest]')).toBeVisible()
  await expect(page.locator('main').locator('[data-tone="warning"], [data-tone="danger"]')).toHaveCount(0)
})

// Trouble (spec §8): B2 appears with every item once; in-panel marks mirror
// their items (the failure and cache tiles, the fleet rows) without adding a
// second item, and the capsule count equals B2's.
test('trouble Overview lists each problem once in B2 and tones the panels that mirror it', async ({ page }) => {
  await openOverview(page, 'trouble')
  expect(await slots(page)).toEqual(['context', 'attention', 'baseline', ...ALL_BLOCKS])
  const attention = page.locator('[data-dashboard-attention]')
  const items = attention.locator('[data-attention-item]')
  const count = await items.count()
  expect(count).toBeGreaterThan(1)
  const capsule = page.locator('[data-dashboard-status]')
  await expect(capsule).toHaveText(`服务需关注 · ${count} 项待处理`)
  await expect(capsule).toHaveAttribute('data-tone', 'danger')
  await expect(attention).toContainText('上游 npmmirror（npm）不可用')
  await expect(page.getByText('上游 npmmirror（npm）不可用')).toHaveCount(1)
  const kpis = page.locator('[data-dashboard-kpis]')
  await expect(kpis.locator('[data-tile="errors"]')).toHaveAttribute('data-tone', 'danger')
  await expect(kpis.locator('[data-tile="cache-usage"]')).toHaveAttribute('data-tone', 'warning')
  await expect(page.locator('[data-dashboard-trends] [data-activity-legend]')).toContainText('失败')
  // The fleet tints only the problem rows: npm has no usable source (danger),
  // PyPI's preferred source is slow (warning); the rest stay quiet.
  const fleet = page.locator('[data-dashboard-upstreams]')
  await expect(fleet.locator('.ov-frow[data-ecosystem="npm"]')).toHaveAttribute('data-tone', 'danger')
  await expect(fleet.locator('.ov-frow[data-tone]')).toHaveCount(2)
  // The delta baseline stands alone under B2 (spec §8 B1/B2 row).
  await expect(page.locator('[data-ov-slot="baseline"]')).toHaveText('箭头对比前 30 天')
})

// Error (R-IA-10): every block keeps its place and says its own failure; a
// failed read never becomes a zero.
test('a failed first load keeps every block in place with its own error', async ({ page }) => {
  await page.clock.setFixedTime(OVERVIEW_NOW)
  const failed = { status: 500, body: { code: 'FAILED', message: 'fixture failure' } }
  await mockAdminApi(page, {
    ...overviewScenario('busy'),
    'GET /api/v1/admin/dashboard': failed,
    'GET /api/v1/admin/dashboard/trends': failed,
    'GET /api/v1/admin/dashboard/breakdown': failed,
    'GET /api/v1/admin/logs': failed,
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')
  await expect(page.locator('[data-dashboard-statistics-error]')).toContainText('统计暂不可用')
  await expect(page.locator('[data-dashboard-trends] [data-query-state="error"]')).toBeVisible()
  await expect(page.locator('[data-dashboard-recent-requests]')).toContainText('暂时无法读取最近请求。')
  await expect(page.locator('[data-dashboard-status]')).toHaveAttribute('data-health', 'unknown')
  await expect(page.locator('main')).not.toContainText(/\b0\s*B\b/)
  await expect(page.locator('[data-dashboard-onboarding]')).toHaveCount(0)

  // Each failed read is the Admin's danger Notice with Retry (PanelError),
  // the same as on every other page, never the bordered Alert.
  await expect(page.locator('main [data-slot="alert"]')).toHaveCount(0)
  const failures = await page.locator('main [data-query-state="error"]').all()
  expect(failures.length).toBeGreaterThanOrEqual(4)
  for (const failure of failures) {
    await expect(failure.getByRole('alert')).toHaveAttribute('data-notice', 'danger')
    await expect(failure.getByRole('button', { name: '重试' })).toBeVisible()
  }
})
