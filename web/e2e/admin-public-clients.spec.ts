import AxeBuilder from '@axe-core/playwright'

import type { DashboardResponse, PublicClients } from '../src/lib/adminApi.types'
import { adminApiDefaults, expect, mockAdminApi, setUiPreferences, test } from './fixtures/admin-api'

const defaultDashboard = adminApiDefaults['GET /api/v1/admin/dashboard'] as DashboardResponse
const guideUrl = 'https://github.com/depsilo/depsilo/blob/master/docs/deployment.md#instances-reachable-from-the-internet'

/** Five public networks seen today; the Overview lists three and sums the rest with the overflow. */
function seenToday(): PublicClients {
  const today = new Date()
  const at = (hours: number, minutes: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate(), hours, minutes, 5).toISOString()
  const network = (name: string, requests: number, routes: PublicClients['networks'][number]['routes'], last: number) => ({
    network: name, first_seen_at: at(0, 2), last_seen_at: at(0, last), requests, routes,
  })
  return {
    networks: [
      network('203.0.113.0/24', 1284, ['package', 'portal'], 40),
      network('2001:db8:aa::/48', 3, ['admin'], 30),
      network('198.51.100.0/24', 1, ['api'], 20),
      network('192.0.2.0/24', 2, ['package'], 10),
      network('203.0.114.0/24', 1, ['package'], 5),
    ],
    other: { first_seen_at: at(0, 3), last_seen_at: at(0, 4), requests: 4, routes: ['package'] },
    acknowledgement: null,
  }
}

test('the Overview names the public networks and acknowledges them after a confirmation', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  let publicClients = seenToday()
  const acknowledgements: string[] = []
  await mockAdminApi(page, {
    'GET /api/v1/admin/dashboard': () => ({ ...defaultDashboard, public_clients: publicClients }),
    'POST /api/v1/admin/public-clients/acknowledgement': () => {
      acknowledgements.push('POST')
      publicClients = { ...publicClients, acknowledgement: { by: 'admin', at: new Date().toISOString() } }
      return publicClients
    },
  })
  await page.goto('/admin')

  const attention = page.locator('[data-dashboard-attention]')
  const item = attention.locator('[data-attention-item="public-clients"]')
  await expect(item).toContainText('Clients from public networks reached this instance')
  // Title, the networks, one fact line and the actions (brief §3.4 B2, R-COPY-3).
  await expect(item).toContainText('203.0.113.0/24 and 5+ more · 1,295 requests · last 00:40:05')
  await expect(item).toHaveAttribute('data-attention-tone', 'warning')
  const networks = item.getByRole('list', { name: 'Public networks seen since the service started' })
  await expect(networks.getByRole('listitem')).toHaveCount(3)
  const first = networks.locator('[data-public-network="203.0.113.0/24"]')
  await expect(first).toContainText('Packages, Public pages')
  await expect(first).toContainText(/First 00:02:05 · last 00:40:05 · 1,284 requests/)
  await expect(networks.locator('[data-public-network="192.0.2.0/24"]')).toHaveCount(0)
  // Two unlisted networks (3 requests) and the overflow (4 requests).
  await expect(item.locator('[data-public-clients-more]')).toHaveText('7 more requests from other public networks')
  const guide = item.getByRole('link', { name: 'How to restrict access' })
  await expect(guide).toHaveAttribute('href', guideUrl)
  await expect(guide).toHaveAttribute('target', '_blank')
  await expect(attention.locator('[data-attention-clear]')).toHaveCount(0)

  const axe = await new AxeBuilder({ page }).include('[data-dashboard-attention]').withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(axe.violations).toEqual([])

  // Cancelling sends nothing.
  await item.getByRole('button', { name: 'Acknowledge' }).click()
  let dialog = page.getByRole('dialog', { name: 'Acknowledge access from public networks?' })
  await expect(dialog).toContainText('Nothing is blocked either way')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  expect(acknowledgements).toEqual([])

  await item.getByRole('button', { name: 'Acknowledge' }).click()
  dialog = page.getByRole('dialog', { name: 'Acknowledge access from public networks?' })
  await dialog.getByRole('button', { name: 'Acknowledge' }).click()
  await expect(page.locator('[data-sonner-toast][data-type="success"]')).toContainText('Access from public networks acknowledged')
  expect(acknowledgements).toEqual(['POST'])
  await expect(dialog).toHaveCount(0)
  await expect(attention.locator('[data-attention-item="public-clients"]')).toHaveCount(0)
})

test('the Attention page lists the same notice, and a read-only account cannot acknowledge it', async ({ page }) => {
  await setUiPreferences(page, 'dark', 'zh')
  await mockAdminApi(page, {
    'GET /api/v1/auth/me': {
      id: 2, username: 'viewer', role: 'readonly', enabled: true, auth_method: 'jwt', token_permissions: null, can_write: false,
      permission_source: 'local', login_method: 'password', can_manage_credentials: false,
    },
    'GET /api/v1/admin/dashboard': { ...defaultDashboard, public_clients: seenToday() },
  })
  await page.goto('/admin/attention')

  const item = page.locator('[data-attention-queue="public-clients"]')
  await expect(item).toContainText('有来自公网的客户端访问了本实例')
  await expect(item.locator('[data-public-network="203.0.113.0/24"]')).toContainText('包下载、公开页面')
  await expect(item).toContainText('如确系有意对公网开放，可由管理员确认知悉。')
  await expect(item.getByRole('button', { name: '确认知悉' })).toHaveCount(0)
  await expect(page.getByText('当前没有需要处理的运行风险')).toHaveCount(0)
})

test.describe('Settings', () => {
  test.use({ timezoneId: 'Asia/Shanghai' })

  test('shows who acknowledged and when, and withdraws it after a confirmation', async ({ page }) => {
    await setUiPreferences(page, 'light', 'en')
    let state: PublicClients = { networks: [], other: null, acknowledgement: { by: 'ops', at: '2026-12-11T08:20:00Z' } }
    const withdrawals: string[] = []
    await mockAdminApi(page, {
      'GET /api/v1/admin/public-clients': () => state,
      'DELETE /api/v1/admin/public-clients/acknowledgement': () => {
        withdrawals.push('DELETE')
        state = { ...state, acknowledgement: null }
        return state
      },
    })
    await page.goto('/admin/settings')
    await page.getByRole('tab', { name: 'Public access' }).click()

    const section = page.locator('[data-settings-public-clients]')
    await expect(section.getByRole('heading', { name: 'Access from public networks' })).toBeVisible()
    await expect(section.locator('[data-public-clients-acknowledgement]')).toHaveText(/^Acknowledged by ops on Dec 11, 2026, 4:20\sPM\.$/)
    await expect(section.getByRole('link', { name: 'How to restrict access' })).toHaveAttribute('href', guideUrl)
    // The tab belongs to the database, so it offers no configuration save.
    await expect(page.getByRole('button', { name: /^Save all changes$/ })).toHaveCount(0)

    await section.getByRole('button', { name: 'Withdraw acknowledgement' }).click()
    const dialog = page.getByRole('dialog', { name: 'Withdraw the acknowledgement?' })
    await expect(dialog).toContainText('The withdrawal is audited.')
    await dialog.getByRole('button', { name: 'Withdraw acknowledgement' }).click()
    await expect(page.locator('[data-sonner-toast][data-type="success"]')).toContainText('Acknowledgement withdrawn')
    expect(withdrawals).toEqual(['DELETE'])
    await expect(section.locator('[data-public-clients-acknowledgement]')).toContainText('Not acknowledged.')
    await expect(section.getByRole('button', { name: 'Withdraw acknowledgement' })).toHaveCount(0)
  })
})
