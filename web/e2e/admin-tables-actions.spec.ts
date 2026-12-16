import type { Page } from '@playwright/test'
import type {
  AccessLogListResponse,
  AccessLogDetail,
  AdminUpstreamListResponse,
  AuditLogListResponse,
} from '../src/lib/adminApi.types'
import { blocklistEcosystem, blocklistStatus, expect, mockAdminApi, test } from './fixtures/admin-api'

const populated = {
  'GET /api/v1/admin/logs': {
    items: [{ id: 1, adapter_type: 'pypi', method: 'GET', package_name: 'requests', cache_key: 'pypi/requests', version: '', hit: true, cache_result: 'hit', latency_ms: 12, upstream: 'tuna', status_code: 200, client_ip: '127.0.0.1', bytes_sent: 1024, upstream_requests: 0, upstream_bytes: 0, created_at: '2026-07-10T00:00:00Z' }],
    total: 1, page: 1, page_size: 50, ecosystems: null,
  } satisfies AccessLogListResponse,
  'GET /api/v1/admin/audit-logs': {
    items: [{ id: 1, ecosystem: 'pypi', package_name: 'requests', version: '2.32.0', action: 'download', cache_result: 'blocked', latency_ms: 12, bytes_sent: 1024, client_ip: '127.0.0.1', user_agent: 'fixture', upstream_url: 'https://pypi.example/simple', status_code: 403, created_at: '2026-07-10T00:00:00Z' }],
    total: 1, page: 1, ecosystems: [],
  } satisfies AuditLogListResponse,
  'GET /api/v1/admin/cache': { items: [{ id: 1, adapter_type: 'pypi', package_name: 'requests', key: 'pypi/requests', size: 1024, hit_count: 2, expires_at: '2026-07-11T00:00:00Z', last_accessed: '2026-07-10T00:00:00Z' }], total: 1 },
  'GET /api/v1/admin/quarantine/events': { items: [{ id: 1, ecosystem: 'pypi', package: 'unsafe', version: '1.0.0', action: 'blocked', reason: 'minimum age', threshold_seconds: 86400, age_at_call_seconds: 60, actor_id: 1, client_ip: '127.0.0.1', created_at: '2026-07-10T00:00:00Z' }], total: 1 },
  'GET /api/v1/admin/rules': { items: [{ id: 1, ecosystem: 'pypi', package_name: 'unsafe', version: '*', action: 'deny', reason: 'blocked', created_by: 'admin', created_at: '2026-07-10T00:00:00Z', updated_at: '2026-07-10T00:00:00Z' }], total: 1 },
  'GET /api/v1/admin/users': [{ id: 2, username: 'operator', role: 'readonly', enabled: true, last_login_at: null, created_at: '2026-07-10T00:00:00Z' }],
  'GET /api/v1/admin/tokens': [{ id: 9, user_id: 1, name: 'ci', permissions: 'readonly', expires_at: null, last_used_at: null, created_at: '2026-07-10T00:00:00Z' }],
  'GET /api/v1/admin/upstreams': { items: [{ id: 1, adapter_type: 'pypi', name: 'tuna', url: 'https://pypi.example/simple', proxy: '', priority: 1, probe_mode: 'active', probe_interval: '30m', via: '', healthy: true, avg_latency_ms: 12, success_rate: 1, last_checked_at: '2026-07-10T00:00:00Z', has_observations: true, runtime_sample_count: 1, worker_running: true, proxy_source: '', last_failure: null, repos: [], forward_credentials: false, builtin: false, official: false, in_use: true, created_at: '2026-07-10T00:00:00Z', updated_at: '2026-07-10T00:00:00Z' }], total: 1 } satisfies AdminUpstreamListResponse,
}

const cases = [
  { path: '/admin/logs', endpoint: 'GET /api/v1/admin/logs', table: true, actionCount: 1 },
  { path: '/admin/audit', endpoint: 'GET /api/v1/admin/audit-logs', table: true, actionCount: 0 },
  { path: '/admin/cache', endpoint: 'GET /api/v1/admin/cache', table: true, actionCount: 2 },
  { path: '/admin/rules', endpoint: 'GET /api/v1/admin/rules', table: true, actionCount: 0 },
  { path: '/admin/users', endpoint: 'GET /api/v1/admin/users', table: true, actionCount: 2 },
  // Upstreams intentionally uses cards. Its actions still follow the shared icon-button contract.
  { path: '/admin/upstreams', endpoint: 'GET /api/v1/admin/upstreams', table: false, actionCount: 3 },
] as const

async function expectNoFocusableRows(page: Page) {
  await expect.poll(async () => {
    await page.locator('body').press('Home')
    for (let index = 0; index < 40; index += 1) {
      await page.keyboard.press('Tab')
      if (await page.evaluate(() => document.activeElement?.tagName === 'TR')) return false
    }
    return true
  }).toBe(true)
  await expect(page.locator('tr[tabindex]')).toHaveCount(0)
}

async function expectWithinViewport(page: Page, selector: string, width: number) {
  const bounds = await page.locator(selector).boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1)
}

async function navigateClient(page: Page, path: string) {
  await page.evaluate((nextPath) => {
    window.history.pushState({}, '', nextPath)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, path)
}

for (const routeCase of cases) {
  test(`${routeCase.path} keeps data and row actions accessible at 390px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockAdminApi(page, {
      [routeCase.endpoint]: populated[routeCase.endpoint],
      'GET /api/v1/admin/tokens': populated['GET /api/v1/admin/tokens'],
      // The phone row's chevron opens the request detail, which loads the record.
      'GET /api/v1/admin/logs/1': {
        ...populated['GET /api/v1/admin/logs'].items[0],
        request_id: 'req-1',
        cache_reason: 'cached_response_used',
        policy_decision: 'unknown',
        policy_reason: 'not_recorded',
        delivery_result: 'unknown',
        delivery_reason: 'response_completion_not_recorded',
      } satisfies AccessLogDetail,
    })
    await page.goto(routeCase.path)

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

    if (routeCase.path === '/admin/rules') {
      const mobileList = page.getByRole('list', { name: /包治理规则表格|Package governance rules table/ })
      await expect(mobileList).toBeVisible()
      const review = mobileList.getByRole('button', { name: 'unsafe', exact: true })
      await expect(review).toHaveAccessibleName('unsafe')
      await review.focus()
      await page.keyboard.press('Enter')
      const detail = page.getByRole('dialog', { name: 'unsafe', exact: true })
      await expect(detail.getByRole('button', { name: /编辑规则|Edit Rule/ })).toBeVisible()
      await expect(detail.getByRole('button', { name: /^(删除|Delete)$/ })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(detail).toBeHidden()
      await expect(page.locator('[data-table-viewport]')).toBeHidden()
      // Above the card breakpoint, dense rule data still scrolls only inside
      // the named table region rather than extending the document canvas.
      await page.setViewportSize({ width: 768, height: 844 })
      const ruleTable = page.getByRole('region', { name: /包治理规则表格|Package governance rules table/ })
      await expect(ruleTable).toBeVisible()
      expect(await ruleTable.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(768)
      await page.setViewportSize({ width: 390, height: 844 })
      await expect(mobileList).toBeVisible()
    } else if (routeCase.path === '/admin/logs' || routeCase.path === '/admin/audit') {
      // Phones read the logs as ruled rows (package, outcome, then time and
      // facts) with the detail chevron; the wide table returns from sm up and
      // still scrolls only inside its named region.
      const name = routeCase.path === '/admin/logs' ? /访问日志表格|Access logs table/ : /审计日志表格|Audit logs table/
      const mobileList = page.getByRole('list', { name })
      await expect(mobileList).toBeVisible()
      await expect(mobileList.getByText('requests', { exact: true })).toBeVisible()
      await expect(page.locator('[data-table-viewport]')).toBeHidden()
      await mobileList.getByRole('button', { name: /查看详情|详情|details/i }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toBeHidden()
      await page.setViewportSize({ width: 768, height: 844 })
      const region = page.getByRole('region', { name })
      await expect(region).toBeVisible()
      expect(await region.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(768)
      await page.setViewportSize({ width: 390, height: 844 })
      await expect(mobileList).toBeVisible()
    } else if (routeCase.table) {
      const region = page.locator('[data-table-viewport]').first()
      await expect(region).toBeVisible()
      await expect(region).toHaveAttribute('aria-label', /.+/)
      expect(await region.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
      if (routeCase.path === '/admin/users') {
        // The API-token table below is populated, named, and scrolls locally.
        const tokensTable = page.getByRole('region', { name: /API Token 表格|API tokens table/ })
        await expect(tokensTable).toBeVisible()
        expect(await tokensTable.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
        await expect(tokensTable.locator('tbody tr')).toHaveCount(1)
      }
    } else {
      await expect(page.getByText('tuna')).toBeVisible()
      await expect(page.locator('[data-table-viewport]')).toHaveCount(0)
    }

    const iconButtons = page.locator('main [data-icon-button]:visible')
    await expect(iconButtons).toHaveCount(routeCase.actionCount)
    for (const action of await iconButtons.all()) {
      await expect(action).toHaveAccessibleName(/.+/)
      const box = await action.boundingBox()
      expect(box?.width).toBeGreaterThanOrEqual(40)
      expect(box?.height).toBeGreaterThanOrEqual(40)
    }
    await expectNoFocusableRows(page)
  })
}

test('wide-table query states stay in the mobile canvas and only data mounts a scroll region', async ({ page }) => {
  const width = 320
  let mode: 'loading' | 'empty' | 'error' | 'populated' = 'loading'
  let releaseLoading!: () => void
  const loadingResponse = new Promise<AccessLogListResponse>((resolve) => {
    releaseLoading = () => resolve({ items: [], total: 0, page: 1, page_size: 50, ecosystems: null })
  })

  await page.setViewportSize({ width, height: 844 })
  await mockAdminApi(page, {
    'GET /api/v1/admin/logs': async () => {
      if (mode === 'loading') return loadingResponse
      if (mode === 'error') return { status: 500, body: { code: 'FAILED', message: 'fixture table failure' } }
      if (mode === 'populated') return populated['GET /api/v1/admin/logs']
      return { items: [], total: 0, page: 1, page_size: 50, ecosystems: null } satisfies AccessLogListResponse
    },
  })

  await page.goto('/admin/logs')
  // Measure the page's own query state. The route-chunk fallback is also
  // aria-busy under <main> and is replaced moments later, so a selector that
  // can match it races with that swap.
  const loadingSelector = '[data-admin-page-content] [aria-busy="true"]'
  await expect(page.locator(loadingSelector).filter({ hasText: /加载|Loading/ })).toBeVisible()
  await expect(page.locator('[data-table-viewport]')).toHaveCount(0)
  await expectWithinViewport(page, loadingSelector, width)

  mode = 'empty'
  releaseLoading()
  await expect(page.getByText(/暂无日志|No logs/, { exact: true })).toBeVisible()
  await expect(page.locator('[data-table-viewport]')).toHaveCount(0)

  mode = 'error'
  await navigateClient(page, '/admin/logs?package=fixture-error')
  const error = page.getByRole('alert').filter({ hasText: 'fixture table failure' })
  await expect(error).toBeVisible()
  await expect(page.locator('[data-table-viewport]')).toHaveCount(0)
  await expectWithinViewport(page, 'main [role="alert"]', width)

  mode = 'populated'
  await navigateClient(page, '/admin/logs?package=requests')
  // Phones get the ruled row list; the table region stays unmounted from view.
  const table = page.getByRole('list', { name: /访问日志表格|Access logs table/ })
  await expect(table).toBeVisible()
  await expect(page.locator('[data-table-viewport]')).toBeHidden()

  await navigateClient(page, '/admin/audit')
  await expect(table).toHaveCount(0)
  mode = 'error'
  await navigateClient(page, '/admin/logs?package=requests')
  const stale = page.getByText(/数据已过期|Stale data/, { exact: true })
  await expect(stale).toBeVisible()
  await expect(table).toBeVisible()
  await expect(table.getByText(/数据已过期|Stale data/, { exact: true })).toHaveCount(0)
  await expectWithinViewport(page, 'main [class*="rounded-"][class*="border"]:has-text("数据已过期")', width)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
})

test('access log details keep the selected request explainable', async ({ page }) => {
  const detail = {
    id: 1,
    adapter_type: 'pypi',
    method: 'GET',
    cache_key: 'pypi/requests.whl',
    package_name: 'requests',
    version: '',
    hit: true,
    upstream: 'tuna',
    latency_ms: 12,
    status_code: 200,
    client_ip: '127.0.0.1',
    bytes_sent: 1024,
    upstream_requests: 0,
    upstream_bytes: 0,
    created_at: '2026-07-10T00:00:00Z',
    request_id: 'req-detail-1',
    cache_result: 'hit',
    cache_reason: 'cached_response_used',
    policy_decision: 'unknown',
    policy_reason: 'not_recorded',
    delivery_result: 'unknown',
    delivery_reason: 'response_completion_not_recorded',
  } satisfies AccessLogDetail
  await mockAdminApi(page, {
    'GET /api/v1/admin/logs': populated['GET /api/v1/admin/logs'],
    'GET /api/v1/admin/logs/1': detail,
  })
  await page.goto('/admin/logs')
  await page.getByRole('button', { name: /查看请求详情|View request details/ }).click()
  // The drawer carries a screen-reader title ("请求详情") alongside the visible
  // package heading, so scope the assertion to the loaded detail.
  const detailDrawer = page.getByRole('dialog', { name: /请求详情|Request details/ })
  await expect(detailDrawer).toBeVisible()
  await expect(detailDrawer.getByRole('heading', { name: 'requests', exact: true })).toBeVisible()
  await expect(page.getByText('req-detail-1', { exact: true })).toBeVisible()
  await expect(page.getByText(/未记录|Not recorded/, { exact: true }).first()).toBeVisible()
  await expect(detailDrawer.getByText(/关联审计事件|Related audit events/)).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL(/\/admin\/logs$/)
})

test('empty states for wide Admin tables do not create local scroll regions at 320px', async ({ page }) => {
  const width = 320
  await page.setViewportSize({ width, height: 844 })
  const emptyCases = [
    { path: '/admin/logs', text: /暂无日志|No logs/ },
    { path: '/admin/audit', text: /暂无审计日志|No audit logs/ },
    { path: '/admin/cache', text: /暂无缓存数据|No cache entries/ },
  ]

  for (const emptyCase of emptyCases) {
    await page.goto(emptyCase.path)
    const emptyState = page.getByText(emptyCase.text, { exact: true })
    await expect(emptyState).toBeVisible()
    await expect(page.locator('[data-table-viewport]')).toHaveCount(0)
  }
})

test('project and security data use accessible mobile actions and named local table scroll regions', async ({ page }) => {
  const duplicateKeyWarnings: string[] = []
  page.on('console', message => {
    if (message.text().includes('Encountered two children with the same key')) {
      duplicateKeyWarnings.push(message.text())
    }
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await mockAdminApi(page, {
    'GET /api/v1/admin/projects': {
      items: [{ id: 7, name: 'api', slug: 'api', description: 'API', package_count: 3, last_activity_at: '2026-07-10T00:00:00Z', created_at: '2026-07-10T00:00:00Z', updated_at: '2026-07-10T00:00:00Z' }],
      total: 1,
    },
    'GET /api/v1/admin/projects/7': { id: 7, name: 'api', slug: 'api', description: 'API', package_count: 3, last_activity_at: '2026-07-10T00:00:00Z', proxy_url: 'https://depsilo.example/p/api', ecosystem_breakdown: { pypi: 3 }, created_at: '2026-07-10T00:00:00Z', updated_at: '2026-07-10T00:00:00Z' },
    'GET /api/v1/admin/projects/7/packages': { items: [{ ecosystem: 'pypi', package_name: 'requests', version: '2.32.0', first_seen_at: '2026-07-10T00:00:00Z', last_seen_at: '2026-07-10T00:00:00Z', download_count: 3 }], total: 1, page: 1 },
    'GET /api/v1/admin/security/vulnerabilities': {
      items: [
        { id: 3, osv_id: 'OSV-2026-1', ecosystem: 'pypi', package_name: 'unsafe', version: '1.0.0', severity: 'high', cvss_score: 8.1, summary: 'fixture', details: 'fixture', affected_ranges: '>=1.0.0 <1.0.1', aliases: '', references: '', published_at: '2026-07-10T00:00:00Z', modified_at: '2026-07-10T00:00:00Z', created_at: '2026-07-10T00:00:00Z' },
        { id: 4, osv_id: 'OSV-2026-1', ecosystem: 'npm', package_name: 'unsafe-js', version: '2.0.0', severity: 'medium', cvss_score: 6.1, summary: 'fixture two', details: 'fixture two', affected_ranges: '>=2.0.0 <2.0.1', aliases: '', references: '', published_at: '2026-07-10T00:00:00Z', modified_at: '2026-07-10T00:00:00Z', created_at: '2026-07-10T00:00:00Z' },
      ],
      total: 21,
      page: 1,
    },
  })

  await page.goto('/admin/projects')
  const projectsTable = page.getByRole('region', { name: /项目表格|Projects table/ })
  await expect(projectsTable).toBeVisible()
  expect(await projectsTable.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  await expect(page.getByRole('button', { name: /查看 api|View api/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /删除 api|Delete api/ })).toBeVisible()
  await page.getByRole('button', { name: /查看 api|View api/ }).click()
  const packagesTable = page.getByRole('region', { name: /项目包表格|Project packages table/ })
  await expect(packagesTable).toBeVisible()
  expect(await packagesTable.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  await expect(packagesTable.locator('tbody tr')).toHaveCount(1)
  await expect(packagesTable.locator('tr[tabindex]')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

  await page.goto('/admin/security')
  await page.getByRole('group', { name: /情报视图|Intelligence view/ }).locator('[data-view="vulnerabilities"]').click()
  const securityList = page.getByRole('list', { name: /安全漏洞表格|Security vulnerabilities table/ })
  await expect(securityList).toBeVisible()
  await expect(securityList.getByRole('listitem')).toHaveCount(2)
  const review = securityList.getByRole('button', { name: 'unsafe · OSV-2026-1', exact: true })
  await review.focus()
  await page.keyboard.press('Enter')
  const advisory = page.getByRole('dialog', { name: 'OSV-2026-1', exact: true })
  await expect(advisory).toContainText('fixture')
  await expect(advisory.getByRole('link', { name: /复核并起草包规则|Review and draft a Package Rule/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(advisory).toBeHidden()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.setViewportSize({ width: 768, height: 844 })
  const securityTable = page.getByRole('region', { name: /安全漏洞表格|Security vulnerabilities table/ })
  await expect(securityTable).toBeVisible()
  await expect(securityTable.locator('tbody tr')).toHaveCount(2)
  await expect(securityTable.getByText('unsafe', { exact: true })).toBeVisible()
  await expect(securityTable.getByText('unsafe-js', { exact: true })).toBeVisible()
  await expect(securityTable.locator('tr[tabindex]')).toHaveCount(0)
  expect(duplicateKeyWarnings).toEqual([])
  expect(await securityTable.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  await expect(page.getByRole('button', { name: /上一页|Previous/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /下一页|Next/ })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(768)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(securityList).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('upstream row checks keep independent loading state when responses finish out of order', async ({ page }) => {
  const alpha = { ...populated['GET /api/v1/admin/upstreams'].items[0], id: 1, name: 'alpha', url: 'https://alpha.example/simple' }
  const beta = { ...alpha, id: 2, name: 'beta', url: 'https://beta.example/simple' }
  let alphaStarted!: () => void
  let betaStarted!: () => void
  let releaseAlpha!: () => void
  let releaseBeta!: () => void
  const alphaRequestStarted = new Promise<void>(resolve => { alphaStarted = resolve })
  const betaRequestStarted = new Promise<void>(resolve => { betaStarted = resolve })
  const alphaResponse = new Promise<void>(resolve => { releaseAlpha = resolve })
  const betaResponse = new Promise<void>(resolve => { releaseBeta = resolve })

  await mockAdminApi(page, {
    'GET /api/v1/admin/upstreams': { items: [alpha, beta], total: 2 },
    'POST /api/v1/admin/upstreams/1/check': async () => {
      alphaStarted()
      await alphaResponse
      return { upstream: alpha, check: { healthy: true, latency_ms: 12, checked_at: '2026-07-10T00:01:00Z', error: null } }
    },
    'POST /api/v1/admin/upstreams/2/check': async () => {
      betaStarted()
      await betaResponse
      return { upstream: beta, check: { healthy: true, latency_ms: 14, checked_at: '2026-07-10T00:01:00Z', error: null } }
    },
  })
  await page.goto('/admin/upstreams')

  const alphaCheck = page.getByRole('button', { name: /检测 alpha|Check alpha/ })
  const betaCheck = page.getByRole('button', { name: /检测 beta|Check beta/ })
  await alphaCheck.click()
  await betaCheck.click()
  await Promise.all([alphaRequestStarted, betaRequestStarted])
  await expect(alphaCheck).toHaveAttribute('aria-busy', 'true')
  await expect(betaCheck).toHaveAttribute('aria-busy', 'true')

  releaseBeta()
  await expect(betaCheck).not.toHaveAttribute('aria-busy', 'true')
  await expect(alphaCheck).toHaveAttribute('aria-busy', 'true')

  releaseAlpha()
  await expect(alphaCheck).not.toHaveAttribute('aria-busy', 'true')
})

test('direct user enables keep independent loading state when responses finish out of order', async ({ page }) => {
  const alpha = { id: 2, username: 'operator-alpha', role: 'readonly', enabled: false, last_login_at: null, created_at: '2026-07-10T00:00:00Z', updated_at: '2026-07-10T00:00:00Z' }
  const beta = { ...alpha, id: 3, username: 'operator-beta' }
  let alphaStarted!: () => void
  let betaStarted!: () => void
  let releaseAlpha!: () => void
  let releaseBeta!: () => void
  const alphaRequestStarted = new Promise<void>(resolve => { alphaStarted = resolve })
  const betaRequestStarted = new Promise<void>(resolve => { betaStarted = resolve })
  const alphaResponse = new Promise<void>(resolve => { releaseAlpha = resolve })
  const betaResponse = new Promise<void>(resolve => { releaseBeta = resolve })

  await mockAdminApi(page, {
    'GET /api/v1/admin/users': [alpha, beta],
    'PUT /api/v1/admin/users/2': async () => {
      alphaStarted()
      await alphaResponse
      return { ...alpha, enabled: true }
    },
    'PUT /api/v1/admin/users/3': async () => {
      betaStarted()
      await betaResponse
      return { ...beta, enabled: true }
    },
  })
  await page.goto('/admin/users')

  const alphaRow = page.getByRole('row', { name: /operator-alpha/ })
  const betaRow = page.getByRole('row', { name: /operator-beta/ })
  const alphaToggle = alphaRow.getByRole('button', { name: /启用 operator-alpha|Enable operator-alpha/ })
  const betaToggle = betaRow.getByRole('button', { name: /启用 operator-beta|Enable operator-beta/ })
  await alphaToggle.click()
  await betaToggle.click()
  await Promise.all([alphaRequestStarted, betaRequestStarted])
  await expect(alphaToggle).toHaveAttribute('aria-busy', 'true')
  await expect(betaToggle).toHaveAttribute('aria-busy', 'true')

  releaseBeta()
  await expect(betaRow.getByRole('button', { name: /禁用 operator-beta|Disable operator-beta/ })).not.toHaveAttribute('aria-busy', 'true')
  await expect(alphaToggle).toHaveAttribute('aria-busy', 'true')

  releaseAlpha()
  await expect(alphaRow.getByRole('button', { name: /禁用 operator-alpha|Disable operator-alpha/ })).not.toHaveAttribute('aria-busy', 'true')
})

test('quarantine uses direct mobile lists and preserves named desktop table regions', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockAdminApi(page, {
    'GET /api/v1/admin/quarantine/approvals': {
      items: [{ id: 2, ecosystem: 'pypi', package: 'trusted', version: '1.0.0', reason: 'reviewed', approved_by: 1, created_at: '2026-07-10T00:00:00Z' }],
      total: 1,
    },
    'GET /api/v1/admin/blocklist/status': blocklistStatus({}, [blocklistEcosystem('pypi', { state: 'current', entries: 1, advisories: 1 })]),
    'GET /api/v1/admin/blocklist/overrides': {
      items: [{ id: 4, ecosystem: 'pypi', package: 'false-positive', version: '1.0.0', reason: 'reviewed', created_by: 1, created_at: '2026-07-10T00:00:00Z', expires_at: '2099-07-11T00:00:00Z' }],
    },
  })
  await page.goto('/admin/quarantine')

  await page.getByRole('group', { name: /拦截视图|Blocking view/ }).locator('[data-view="approvals"]').click()
  const approvals = page.getByRole('region', { name: /供应链隔离放行表格|Quarantine approvals table/ })
  const approvalList = page.locator('[data-quarantine-mobile-list="approvals"]')
  await expect(approvalList).toBeVisible()
  await expect(approvals).toBeHidden()

  await page.getByRole('group', { name: /拦截视图|Blocking view/ }).locator('[data-view="blocklist"]').click()
  const overrides = page.getByRole('region', { name: /恶意包名单豁免表格|Malware override table/ })
  const overrideList = page.locator('[data-quarantine-mobile-list="overrides"]')
  await expect(overrideList).toBeVisible()
  await expect(overrides).toBeHidden()

  await page.setViewportSize({ width: 639, height: 900 })
  await expect(overrideList).toBeVisible()
  await expect(overrides).toBeHidden()

  await page.setViewportSize({ width: 640, height: 900 })
  await expect(overrideList).toBeHidden()
  await expect(overrides).toBeVisible()
  expect(await overrides.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)

  await page.getByRole('group', { name: /拦截视图|Blocking view/ }).locator('[data-view="approvals"]').click()
  await expect(approvalList).toBeHidden()
  await expect(approvals).toBeVisible()
  expect(await approvals.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
})
