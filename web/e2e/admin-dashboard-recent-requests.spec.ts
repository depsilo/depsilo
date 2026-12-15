import { expect, mockAdminApi, test } from './fixtures/admin-api'
import type { AccessLog, AccessLogDetail } from '../src/lib/adminApi.types'

function log(overrides: Partial<AccessLog> & Pick<AccessLog, 'id' | 'package_name'>): AccessLog {
  return {
    adapter_type: 'pypi',
    method: 'GET',
    cache_key: 'pypi/simple/requests/requests-2.32.4.whl',
    version: '2.32.4',
    hit: true,
    cache_result: 'hit',
    upstream: '',
    latency_ms: 18,
    status_code: 200,
    client_ip: '192.168.1.100',
    bytes_sent: 2_097_152,
    upstream_requests: 0,
    upstream_bytes: 0,
    created_at: new Date(Date.now() - 120_000).toISOString(),
    ...overrides,
    id: overrides.id,
    package_name: overrides.package_name,
  }
}

const detail: AccessLogDetail = {
  ...log({ id: 1, package_name: 'requests' }),
  request_id: 'req-fixture-1',
  cache_result: 'miss',
  cache_reason: 'cached_response_not_used',
  policy_decision: 'allow',
  policy_reason: 'no_matching_rule',
  delivery_result: 'complete',
  delivery_reason: 'stream_completed',
  upstream_requests: 1,
  upstream_bytes: 2_000_000,
}

test('Overview lists the latest client requests independent of the statistics range', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/admin/logs': {
      items: [
        log({ id: 2, package_name: 'numpy', version: '2.1.0' }),
        log({ id: 1, package_name: 'requests', version: '2.32.4', cache_result: 'miss', hit: false, upstream: 'tuna', latency_ms: 240, bytes_sent: 4_194_304 }),
      ],
      total: 2,
      page: 1,
      page_size: 5,
    },
  })
  const logRequests: URL[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/v1/admin/logs') logRequests.push(url)
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')

  const table = page.locator('[data-dashboard-recent-requests]')
  await expect(table.getByRole('heading', { name: /最近请求/ })).toBeVisible()
  // The panel itself must say it is a live tail, otherwise operators read the
  // rows as belonging to the selected statistics period: its scope chip says
  // 实时 where the range-scoped panels name their range (R-COPY-3).
  await expect(table.locator('[data-slot="card-header"]')).toContainText('实时')
  await expect(table.locator('[data-recent-request-id]')).toHaveCount(2)
  const missRow = table.locator('[data-recent-request-id="1"]')
  await expect(missRow).toContainText('requests@2.32.4')
  // An upstream fetch names its outcome in text and the upstream it came from,
  // so the status is never carried by the dot colour alone.
  await expect(missRow).toHaveAttribute('data-outcome', 'miss')
  await expect(missRow.locator('.live-oc')).toHaveText('回源')
  await expect(missRow).toContainText('tuna · 240 ms')
  await expect(missRow).toContainText('4.0 MB')
  await expect(table.locator('[data-recent-request-id="2"][data-outcome="hit"] .live-oc')).toHaveText('命中')
  await expect(table.getByRole('link', { name: /全部日志/ })).toHaveAttribute('href', '/admin/logs')

  // Changing the statistics range must not scope or empty the live tail.
  await page.getByRole('group', { name: '统计周期' }).getByRole('button', { name: '7 天', exact: true }).click()
  await expect(page.getByRole('group', { name: '统计周期' }).getByRole('button', { name: '7 天', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(table.locator('[data-recent-request-id]')).toHaveCount(2)
  expect(logRequests.length).toBeGreaterThan(0)
  for (const url of logRequests) {
    expect([...url.searchParams.keys()].sort()).toEqual(['page', 'page_size'])
  }
})

test('request rows open a centered detail dialog that closes with Escape', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/admin/logs': {
      items: [log({ id: 1, package_name: 'requests' })],
      total: 1,
      page: 1,
      page_size: 5,
    },
    'GET /api/v1/admin/logs/1': detail,
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')

  // The row is the button that opens the request's details.
  const row = page.locator('[data-recent-request-id="1"]')
  await expect(row).toHaveRole('button')
  await row.click()

  const dialog = page.locator('[data-slot="dialog-content"]')
  await expect(dialog.getByText('请求详情')).toBeVisible()
  await expect(dialog).toContainText('req-fixture-1')
  // A policy block writes no access-log row and request outcomes no longer
  // enter the audit chain, so the dialog has no related-audit tab.
  await expect(dialog.getByRole('tab')).toHaveCount(2)
  await expect(page.locator('[data-slot="sheet-content"]')).toHaveCount(0)

  const geometry = await dialog.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return { center: rect.left + rect.width / 2, viewport: window.innerWidth / 2 }
  })
  expect(Math.abs(geometry.center - geometry.viewport)).toBeLessThan(2)

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(row).toBeFocused()
})

test('a failed detail read shows the danger notice with Retry, then the details', async ({ page }) => {
  let detailRequests = 0
  await mockAdminApi(page, {
    'GET /api/v1/admin/logs': {
      items: [log({ id: 1, package_name: 'requests' })],
      total: 1,
      page: 1,
      page_size: 5,
    },
    'GET /api/v1/admin/logs/1': () => {
      detailRequests += 1
      return detailRequests === 1
        ? { status: 500, body: { code: 'INTERNAL', message: 'fixture detail failure' } }
        : detail
    },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')
  await page.locator('[data-recent-request-id="1"]').click()

  // The failed read is the Admin's danger Notice (PanelError), not the
  // bordered Alert, and Retry reads the request again.
  const dialog = page.locator('[data-slot="dialog-content"]')
  const failure = dialog.locator('[data-query-state="error"]')
  await expect(failure.getByRole('alert')).toContainText('fixture detail failure')
  await expect(failure.getByRole('alert')).toHaveAttribute('data-notice', 'danger')
  await expect(dialog.locator('[data-slot="alert"]')).toHaveCount(0)

  await failure.getByRole('button', { name: '重试' }).click()
  await expect(dialog).toContainText('req-fixture-1')
  await expect(failure).toHaveCount(0)
  expect(detailRequests).toBe(2)
})
