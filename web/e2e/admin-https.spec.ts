import AxeBuilder from '@axe-core/playwright'

import type { DashboardResponse, HTTPSStatus } from '../src/lib/adminApi.types'
import { adminApiDefaults, expect, mockAdminApi, setUiPreferences, test } from './fixtures/admin-api'

const defaultDashboard = adminApiDefaults['GET /api/v1/admin/dashboard'] as DashboardResponse
const guideUrl = 'https://github.com/depsilo/depsilo/blob/master/docs/deployment.md#https-from-certificate-files'

function certificate(overrides: Partial<HTTPSStatus>): HTTPSStatus {
  return { active: true, names: ['depsilo.example.com'], not_after: '2026-12-01T08:00:00Z', problem: null, detail: '', ...overrides }
}

test('the Overview and the Attention page say what is wrong with the HTTPS certificate', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  let https = certificate({ problem: 'expired' })
  await mockAdminApi(page, { 'GET /api/v1/admin/dashboard': () => ({ ...defaultDashboard, https }) })
  await page.goto('/admin')

  const item = page.locator('[data-dashboard-attention] [data-attention-item="https"]')
  await expect(item).toHaveAttribute('data-attention-tone', 'danger')
  await expect(item).toContainText('The HTTPS certificate is not valid')
  await expect(item).toContainText('plain HTTP still works')
  const guide = item.getByRole('link', { name: 'HTTPS guide' })
  await expect(guide).toHaveAttribute('href', guideUrl)
  await expect(guide).toHaveAttribute('target', '_blank')
  const axe = await new AxeBuilder({ page }).include('[data-dashboard-attention]').withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(axe.violations).toEqual([])

  // A long path wraps inside the row on a phone.
  https = certificate({ active: false, names: [], not_after: null, problem: 'unusable', detail: 'open /root/.depsilo/tls/privkey.pem: permission denied' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/admin/attention')
  const row = page.locator('[data-attention-item="https"]')
  await expect(row).toContainText('HTTPS is off; plain HTTP still works. open /root/.depsilo/tls/privkey.pem: permission denied')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  https = certificate({})
  await page.reload()
  await expect(page.getByText('No active operational risks')).toBeVisible()
  await expect(page.locator('[data-attention-item]')).toHaveCount(0)
})
