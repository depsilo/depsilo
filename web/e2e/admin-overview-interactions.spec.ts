import type { Page } from '@playwright/test'

import { expect, mockAdminApi, setUiPreferences, test } from './fixtures/admin-api'
import { OVERVIEW_NOW, overviewScenario } from './fixtures/overview-scenarios'
import type { DashboardResponse } from '../src/lib/adminApi.types'

async function openBusy(page: Page, overrides: Record<string, unknown> = {}) {
  await page.clock.setFixedTime(OVERVIEW_NOW)
  await setUiPreferences(page, 'light', 'zh')
  await mockAdminApi(page, { ...overviewScenario('busy'), ...overrides })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0)
}

// B0 (R-HDR-3, OWNER Q11): the capsule's text is its accessible name, it
// opens the status dialog with the verdict and the four basic checks, and
// focus returns to it.
test('the status capsule opens the checks dialog by keyboard and returns focus', async ({ page }) => {
  await openBusy(page)
  const capsule = page.locator('[data-dashboard-status]')
  await expect(capsule).toHaveAccessibleName('服务正常')
  await expect(capsule).toHaveAttribute('aria-haspopup', 'dialog')
  await capsule.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '服务状态详情' })
  await expect(dialog.locator('.ov-dialog-verdict')).toHaveText('服务正常')
  const checks = dialog.getByRole('list', { name: '基础检查' }).locator('[data-check]')
  await expect(checks).toHaveCount(4)
  expect(await checks.evaluateAll(rows => rows.map(row => row.getAttribute('data-check-tone')))).toEqual(['ok', 'ok', 'ok', 'ok'])
  await expect(dialog.locator('[data-check="upstreams"]')).toContainText('13 在用 · 15 备用')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(capsule).toBeFocused()
})

test('the capsule says it is checking while health loads, and names isolated mode without a problem', async ({ page }) => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const busy = overviewScenario('busy')
  const dashboard = busy['GET /api/v1/admin/dashboard'] as DashboardResponse
  await page.clock.setFixedTime(OVERVIEW_NOW)
  await mockAdminApi(page, {
    ...busy,
    'GET /api/v1/admin/dashboard': async () => { await gate; return { ...dashboard, offline: true } },
  })
  await page.goto('/admin')
  const capsule = page.locator('[data-dashboard-status]')
  await expect(capsule).toHaveText('正在检查服务状态')
  await expect(capsule).toHaveAttribute('data-tone', 'neutral')
  await expect(capsule).toHaveAttribute('aria-busy', 'true')
  release()
  // Isolated mode is a mode, not a problem: no item, no tone change (R-STATE-7).
  await expect(capsule).toHaveText('服务正常 · 隔离模式')
  await expect(capsule).toHaveAttribute('data-tone', 'ok')
  await expect(page.locator('[data-dashboard-attention]')).toHaveCount(0)
})

// R-KPI-7: every tile label is the trigger of its definition; one popover at
// a time; the delta sentence and its basis live there, Escape returns focus.
test('every KPI label opens its definition, one at a time', async ({ page }) => {
  await openBusy(page)
  const labels = page.locator('[data-dashboard-kpis] .kpi-label')
  await expect(labels).toHaveCount(8)
  for (let index = 0; index < 8; index += 1) {
    const label = labels.nth(index)
    await label.focus()
    await page.keyboard.press('Enter')
    const help = page.locator('[data-dashboard-metric-help]')
    await expect(help).toHaveCount(1)
    await expect(help).toBeVisible()
    await expect(help.locator('.kpi-help-body p').first()).not.toBeEmpty()
    await page.keyboard.press('Escape')
    await expect(help).toHaveCount(0)
    await expect(label).toBeFocused()
  }
  const served = page.locator('[data-tile="served"] .kpi-label')
  await served.click()
  const help = page.getByRole('dialog', { name: '客户端下载', exact: true })
  await expect(help).toContainText('较前 30 天上升 17%')
  await expect(help.locator('.kpi-help-basis')).toBeVisible()
  // Opening another closes the first.
  await page.locator('[data-tile="hit-rate"] .kpi-label').click()
  await expect(page.locator('[data-dashboard-metric-help]')).toHaveCount(1)
  await expect(page.getByRole('dialog', { name: '命中率', exact: true })).toBeVisible()
})

// R-CHART: the per-column readout follows the keyboard (arrows, Home, End),
// is announced politely, and leaves on blur.
test('the Activity readout reads each column by keyboard', async ({ page }) => {
  await openBusy(page)
  const trends = page.locator('[data-dashboard-trends]')
  const chart = trends.locator('[data-trend-chart]')
  const tip = trends.locator('[data-trend-tooltip]')
  const active = trends.locator('.act-col[data-active]')
  const announced = chart.locator('[aria-live="polite"]')
  await expect.poll(() => trends.locator('.act-col').count()).toBeGreaterThan(20)
  const columns = await trends.locator('.act-col').count()

  await chart.focus()
  await expect(tip).toBeVisible()
  await expect(active).toHaveCount(1)
  const indexOf = () => active.evaluate(node => [...node.parentElement!.querySelectorAll('.act-col')].indexOf(node))
  expect(await indexOf()).toBe(columns - 1)
  const lastReadout = await tip.innerText()
  await expect(announced).toHaveText(lastReadout.split('\n').filter(Boolean).join(', '))

  await page.keyboard.press('ArrowLeft')
  await expect.poll(indexOf).toBe(columns - 2)
  await expect(tip).not.toHaveText(lastReadout)
  await page.keyboard.press('Home')
  await expect.poll(indexOf).toBe(0)
  await page.keyboard.press('End')
  await expect.poll(indexOf).toBe(columns - 1)
  await expect(tip.locator('p').first()).toBeVisible()

  await chart.blur()
  await expect(tip).toHaveCount(0)
  await expect(active).toHaveCount(0)
  // The same numbers as a table for screen readers (R-CHART-9).
  await expect(trends.locator('table')).toHaveCount(1)
})
