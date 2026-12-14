import type { Request } from '@playwright/test'

import type { SecurityVulnerability } from '../src/lib/adminApi.types'
import { expect, mockAdminApi, test } from './fixtures/admin-api'

const suggestion = (id: number, packageName = `fixture-package-${id}`): SecurityVulnerability => ({
  id,
  osv_id: `OSV-2026-${id}`,
  ecosystem: 'pypi',
  package_name: packageName,
  affected_ranges: '>=1.0.0 <1.0.1',
  severity: 'high',
  cvss_score: 8.1,
  summary: 'Fixture vulnerability',
  details: 'Fixture vulnerability details',
  aliases: '',
  references: '',
  published_at: '2026-07-10T00:00:00Z',
  modified_at: '2026-07-10T00:00:00Z',
  created_at: '2026-07-10T00:00:00Z',
  updated_at: '2026-07-10T00:00:00Z',
})

test('Security uses stable Operator page chrome with one page heading across views', async ({ page }) => {
  await page.goto('/admin/security')

  await expect(page.getByRole('tablist')).toHaveCount(0)
  const adminPage = page.locator('[data-admin-page]')
  await expect(adminPage).toHaveCount(1)
  await expect(adminPage).toHaveAttribute('data-admin-page-width', 'fluid')
  await expect(adminPage.locator('[data-admin-page-description]')).toContainText(
    /查看漏洞情报与拦截建议|Review vulnerability intelligence/,
  )
  await expect(page.locator('h1:visible')).toHaveCount(1)
  await expect(adminPage.locator('[data-admin-page-title]')).toHaveText(/漏洞情报|Vulnerability intelligence/)
  await expect(page.locator('[data-admin-topbar]')).toHaveCount(1)

  for (const view of ['vulnerabilities', 'suggestions', 'import']) {
    await page.getByRole('group', { name: /情报视图|Intelligence view/ }).locator(`[data-view="${view}"]`).click()
    await expect(adminPage).toHaveCount(1)
    await expect(page.locator('h1:visible')).toHaveCount(1)
    await expect(adminPage.locator('[data-admin-page-title]')).toHaveText(/漏洞情报|Vulnerability intelligence/)
  }
})

test('Security vulnerability search keeps draft input local and submits a trimmed page-one query', async ({ page }) => {
  const requests: Array<{ page: string | null; perPage: string | null; packageName: string | null }> = []
  await mockAdminApi(page, {
    'GET /api/v1/admin/security/vulnerabilities': (request: Request) => {
      const params = new URL(request.url()).searchParams
      requests.push({
        page: params.get('page'),
        perPage: params.get('per_page'),
        packageName: params.get('package'),
      })
      return { items: [], total: 41, page: Number(params.get('page') ?? 1) }
    },
  })
  await page.goto('/admin/security')
  await page.getByRole('group', { name: /情报视图|Intelligence view/ }).locator('[data-view="vulnerabilities"]').click()

  await expect.poll(() => requests.length).toBe(1)
  const pagination = page.locator('[data-admin-pagination]')
  await pagination.getByRole('button', { name: /下一页|Next/ }).click()
  await expect.poll(() => requests.at(-1)).toEqual({ page: '2', perPage: '20', packageName: null })

  const search = page.getByLabel(/包名搜索|Package search/)
  await search.fill('  fixture-package  ')
  await expect(search).toHaveValue('  fixture-package  ')
  await page.waitForTimeout(400)
  expect(requests).toHaveLength(2)

  await page.getByRole('button', { name: /^(搜索|Search)$/ }).click()
  await expect.poll(() => requests.at(-1)).toEqual({
    page: '1',
    perPage: '20',
    packageName: 'fixture-package',
  })
  expect(requests).toHaveLength(3)
})

test('Security suggestions use total-count pagination and disable Next on the last page', async ({ page }) => {
  const requestedPages: number[] = []
  await mockAdminApi(page, {
    'GET /api/v1/admin/security/suggestions': (request: Request) => {
      const currentPage = Number(new URL(request.url()).searchParams.get('page') ?? 1)
      requestedPages.push(currentPage)
      return {
        items: [suggestion(currentPage === 1 ? 1 : 21)],
        total: 21,
        page: currentPage,
      }
    },
  })
  await page.goto('/admin/security')
  await page.getByRole('group', { name: /情报视图|Intelligence view/ }).locator('[data-view="suggestions"]').click()

  const pagination = page.locator('[data-admin-pagination]')
  await expect(pagination).toBeVisible()
  await expect(pagination.getByRole('button', { name: /上一页|Previous/ })).toBeDisabled()
  const next = pagination.getByRole('button', { name: /下一页|Next/ })
  await expect(next).toBeEnabled()
  await next.click()

  await expect.poll(() => requestedPages).toEqual([1, 2])
  await expect(pagination).toContainText(/2\s*\/\s*2|2\s+of\s+2/i)
  await expect(pagination.getByRole('button', { name: /上一页|Previous/ })).toBeEnabled()
  await expect(pagination.getByRole('button', { name: /下一页|Next/ })).toBeDisabled()
})

test('Security views are deep-linkable, preserve back navigation, and canonicalize an invalid tab', async ({ page }) => {
  await page.goto('/admin/security?tab=suggestions')
  const views = page.getByRole('group', { name: /情报视图|Intelligence view/ })
  const pressed = (value: string) => expect(views.locator(`[data-view="${value}"]`)).toHaveAttribute('aria-pressed', 'true')
  await pressed('suggestions')

  await views.locator('[data-view="import"]').click()
  await expect(page).toHaveURL(/\/admin\/security\?tab=import$/)
  await pressed('import')

  await page.goBack()
  await expect(page).toHaveURL(/\/admin\/security\?tab=suggestions$/)
  await pressed('suggestions')

  // An invalid tab is replaced, not pushed, so Back leaves the page.
  await page.goto('/admin')
  await page.goto('/admin/security?tab=not-a-security-tab')
  await expect(page).toHaveURL(/\/admin\/security$/)
  await pressed('overview')
  await page.goBack()
  await expect(page).toHaveURL(/\/admin$/)
})

test('Security suggestions direct blocking to manual rules and preserve a failed dismissal for retry', async ({ page }) => {
  let requestCount = 0
  await mockAdminApi(page, {
    'GET /api/v1/admin/security/suggestions': {
      items: [suggestion(1, 'unsafe-package')],
      total: 1,
      page: 1,
    },
    'POST /api/v1/admin/security/suggestions/1/dismiss': () => {
      requestCount += 1
      if (requestCount === 1) {
        return {
          status: 503,
          body: { code: 'DISMISS_UNAVAILABLE', message: 'Suggestion service is temporarily unavailable' },
        }
      }
      return { status: 'dismissed' }
    },
  })
  await page.goto('/admin/security?tab=suggestions')

  await expect(page.getByText(/完整 OSV 受影响集合目前无法无损投影|complete affected sets cannot be projected losslessly/)).toBeVisible()
  await expect(page.getByRole('link', { name: /打开包规则|Open package rules/ })).toHaveAttribute('href', '/admin/rules')
  await expect(page.getByRole('button', { name: /^(阻止|Block)$/ })).toHaveCount(0)

  await page.getByRole('button', { name: /^(忽略|Dismiss)$/ }).click()
  const dialog = page.getByRole('dialog', { name: /要忽略这条安全建议吗|Dismiss this security suggestion/ })
  const confirm = dialog.getByRole('button', { name: /忽略建议|Dismiss suggestion/ })
  await expect(dialog).toContainText('unsafe-package')
  expect(requestCount).toBe(0)

  await confirm.click()
  await expect(dialog.getByRole('alert')).toContainText('Suggestion service is temporarily unavailable')
  await expect(confirm).toBeEnabled()

  await confirm.click()
  await expect(dialog).not.toBeVisible()
  expect(requestCount).toBe(2)
})

test('Security reports an API scan already in progress as a busy disabled action', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/admin/security/dashboard': {
      total_vulnerabilities: 1,
      affected_packages: 1,
      by_severity: { critical: 1, high: 0, medium: 0, low: 0 },
      last_scan_at: '2026-07-10T00:00:00Z',
      scan_in_progress: true,
    },
  })
  await page.goto('/admin/security')

  const scan = page.getByRole('button', { name: /扫描中|Scanning/ })
  await expect(scan).toBeVisible()
  await expect(scan).toHaveAttribute('aria-busy', 'true')
  await expect(scan).toBeDisabled()
  const critical = page.getByRole('meter', { name: /严重$/ })
  await expect(critical).toHaveAttribute('aria-valuenow', '1')
  await expect(critical).toHaveAttribute('aria-valuemax', '1')
  // Severity bars compare counts against the largest observed count; they
  // must not expose these counts as vulnerability percentages.
  await expect(critical).toHaveAttribute('aria-valuetext', '1')
  await expect(page.getByRole('meter', { name: /高危$/ })).toHaveCount(0)
})

test('Security suggestion rows do not create root overflow at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  const longPackageName = 'a-deliberately-long-security-package-name-that-must-wrap-within-the-operator-workspace'
  await mockAdminApi(page, {
    'GET /api/v1/admin/security/suggestions': {
      items: [suggestion(1, longPackageName)],
      total: 1,
      page: 1,
    },
  })
  await page.goto('/admin/security')
  await page.getByRole('group', { name: /情报视图|Intelligence view/ }).locator('[data-view="suggestions"]').click()

  await expect(page.getByText(longPackageName)).toBeVisible()
  await expect(page.getByRole('link', { name: /打开包规则|Open package rules/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /忽略|Dismiss/ })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('Security capability overview renders source-bound and safety-disabled facts', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/admin/capabilities/summary': {
      version: 'dev',
      commit: 'unknown',
      build_date: 'unknown',
      capabilities: [
        {
          name: 'minimum_release_age',
          ecosystem: 'npm',
          support: 'supported',
          mode: 'block',
          data_status: 'source_bound',
        },
        {
          name: 'minimum_release_age',
          ecosystem: 'maven',
          support: 'safety_disabled',
          mode: 'off',
          data_status: 'never_synced',
        },
        {
          name: 'minimum_release_age',
          ecosystem: 'conda',
          support: 'supported',
          mode: 'block',
          data_status: 'approximate',
        },
        {
          name: 'minimum_release_age',
          ecosystem: 'docker',
          support: 'supported',
          mode: 'block',
          data_status: 'observed',
        },
      ],
    },
  })
  await page.goto('/admin/security')

  const section = page.getByRole('region', { name: /运行时能力状态|Runtime capability status/ })
  await expect(section).toContainText(/来源已绑定|Source-bound/)
  // One matrix: ecosystems down, capabilities across (each header with its
  // n/total), a cell is the mark + short word with the data state under it.
  const headers = section.getByRole('columnheader')
  await expect(headers.filter({ hasText: '最小发布年龄' })).toContainText('3/4')
  const npm = section.locator('[data-capability-fact="npm"]')
  await expect(npm.getByRole('cell').nth(0)).toHaveText('拦截来源已绑定')
  await expect(section.locator('[data-capability-fact="maven"]').getByRole('cell').nth(0)).toHaveText('安全暂停从未同步')
  await expect(section).not.toContainText('supported')
  await expect(section).toContainText(/安全暂停|Safety paused/)
  await expect(section).toContainText(/从未同步|Never synced/)
  await expect(section).toContainText(/近似（Last-Modified）|Approximate \(Last-Modified\)/)
  await expect(section).toContainText(/首次观测（非发布时间）|First observed \(not publish time\)/)
  await expect(section).toContainText('npm')
  await expect(section).toContainText('Maven')
  await expect(section).toContainText('Conda')
  await expect(section).toContainText('Docker')
})

test('Security capability overview explains the disabled Docker age gate', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/admin/capabilities/summary': {
      version: 'dev',
      commit: 'unknown',
      build_date: 'unknown',
      capabilities: [
        {
          name: 'minimum_release_age',
          ecosystem: 'docker',
          support: 'safety_disabled',
          mode: 'off',
          data_status: 'never_synced',
        },
      ],
    },
  })
  await page.goto('/admin/security')

  const section = page.getByRole('region', { name: /运行时能力状态|Runtime capability status/ })
  await expect(section).toContainText(
    /Docker registry 不提供可用的发布时间|Docker registries expose no usable publish time/,
  )
})
