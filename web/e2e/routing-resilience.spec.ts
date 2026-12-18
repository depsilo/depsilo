import AxeBuilder from '@axe-core/playwright'

import { adminApiDefaults, expect, mockAdminApi, test } from './fixtures/admin-api'

test('setup status failure blocks the /admin subtree until a validated retry succeeds', { tag: '@smoke' }, async ({ page }) => {
  let setupAttempts = 0
  let authRequests = 0
  let statsRequests = 0
  let adminCacheRequests = 0
  let releaseConfigured!: (value: unknown) => void
  const configured = new Promise<unknown>(resolve => { releaseConfigured = resolve })
  const appModuleRequests: string[] = []

  page.on('request', request => {
    const pathname = new URL(request.url()).pathname
    if (/\/src\/(?:admin\/pages\/[^/]+|setup\/SetupWizard)\.tsx$/.test(pathname)) {
      appModuleRequests.push(pathname)
    }
  })
  await mockAdminApi(page, {
    'GET /api/v1/setup/status': () => {
      setupAttempts += 1
      return setupAttempts === 1
        ? { status: 503, body: { code: 'UNAVAILABLE', message: 'setup status unavailable' } }
        : configured
    },
    'GET /api/v1/auth/me': () => {
      authRequests += 1
      return adminApiDefaults['GET /api/v1/auth/me']
    },
    'GET /api/v1/stats': () => {
      statsRequests += 1
      return adminApiDefaults['GET /api/v1/stats']
    },
    'GET /api/v1/admin/cache/distribution': () => {
      adminCacheRequests += 1
      return adminApiDefaults['GET /api/v1/admin/cache/distribution']
    },
  })

  await page.goto('/admin/cache?search=requests#results')

  const failure = page.getByRole('alert')
  await expect(failure).toContainText('无法确认 Depsilo 是否已完成初始化')
  await expect(failure).toBeFocused()
  await expect(page).toHaveURL(/\/admin\/cache\?search=requests#results$/)
  // The shared bar stays usable (its public stats poll and session check),
  // while nothing of the management page loads.
  await expect(page.locator('[data-admin-topbar]')).toBeVisible()
  await expect.poll(() => statsRequests).toBeGreaterThan(0)
  expect(setupAttempts).toBe(1)
  expect(adminCacheRequests).toBe(0)
  expect(appModuleRequests).toEqual([])

  const retry = failure.getByRole('button')
  await retry.click()
  await expect(page.locator('[data-setup-gate-state]')).toHaveAttribute(
    'data-setup-gate-state',
    'unavailable',
  )
  await expect(retry).toBeDisabled()
  await expect(retry).toHaveAttribute('aria-busy', 'true')
  await expect(retry).toHaveText('检查中...')
  await expect.poll(() => setupAttempts).toBe(2)

  releaseConfigured({ needs_setup: false, token_required: false, future_field: true })

  await expect(page.locator('[data-admin-page-navigation="cache"]')).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/cache\?search=requests#results$/)
  await expect.poll(() => authRequests).toBeGreaterThan(0)
  await expect.poll(() => adminCacheRequests).toBeGreaterThan(0)
})

const malformedSetupStatuses: Array<[string, unknown]> = [
  ['null', null],
  ['object without fields', {}],
  ['missing token_required', { needs_setup: false }],
  ['string needs_setup', { needs_setup: 'false', token_required: false }],
  ['array', []],
]

for (const [name, response] of malformedSetupStatuses) {
  test(`malformed setup status (${name}) fails closed`, async ({ page }) => {
    let dashboardRequests = 0
    await mockAdminApi(page, {
      'GET /api/v1/setup/status': response,
      'GET /api/v1/admin/dashboard': () => {
        dashboardRequests += 1
        return adminApiDefaults['GET /api/v1/admin/dashboard']
      },
    })

    await page.goto('/admin')

    await expect(page.getByRole('alert')).toContainText('无法确认 Depsilo 是否已完成初始化')
    await expect(page.locator('main [data-query-key="now"]')).toHaveCount(0)
    expect(dashboardRequests).toBe(0)
  })
}

test('setup-required status owns an Admin deep link before page data can load', async ({ page }) => {
  let cacheRequests = 0
  const pageModuleRequests: string[] = []
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname
    if (/\/src\/admin\/pages\/[^/]+\.tsx$/.test(pathname)) pageModuleRequests.push(pathname)
  })
  await mockAdminApi(page, {
    'GET /api/v1/setup/status': { needs_setup: true, token_required: true, listen_port: 23333, token_command: 'depsilo setup token', config_exists: false },
    'GET /api/v1/admin/cache/distribution': () => {
      cacheRequests += 1
      return adminApiDefaults['GET /api/v1/admin/cache/distribution']
    },
  })

  await page.goto('/admin/cache?source=setup#blocked')

  // The wizard renders inside the shared shell, under the top bar.
  await expect(page.locator('[data-admin-main]').getByRole('heading', { name: '初始化 Depsilo' })).toBeVisible()
  await expect(page.getByRole('button', { name: '完成初始化' })).toBeVisible()
  await expect(page.locator('[data-admin-topbar]')).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/cache\?source=setup#blocked$/)
  expect(cacheRequests).toBe(0)
  expect(pageModuleRequests).toEqual([])
})

test.describe('signed-out unknown paths', () => {
  test.use({ initialToken: null })

  test('keep the shell with the public tabs and lead back to Quick Start', async ({ page }) => {
    const pageModuleRequests: string[] = []
    page.on('request', request => {
      const pathname = new URL(request.url()).pathname
      if (/\/src\/(?:public(?:\/[^/]+)?|admin\/pages)\/[^/]+\.tsx$/.test(pathname)) {
        pageModuleRequests.push(pathname)
      }
    })

    await page.goto('/does-not-exist?source=404#missing')

    await expect(page.locator('[data-admin-topbar]')).toBeVisible()
    const navigation = page.getByRole('navigation', { name: '主导航' })
    await expect(navigation).toBeVisible()
    await expect(navigation.getByRole('link')).toHaveCount(2)
    await expect(navigation.locator('a[aria-current]')).toHaveCount(0)
    await expect(navigation.locator('a button')).toHaveCount(0)
    const notFound = page.locator('[data-route-state="not-found"]')
    await expect(notFound.getByRole('heading', { name: '页面不存在' })).toBeVisible()
    await expect(notFound).toBeFocused()
    expect(pageModuleRequests).toEqual([])
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])

    await notFound.getByRole('link', { name: '返回快速开始' }).click()

    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('heading', { name: '快速开始' })).toBeVisible()
    await expect(navigation.getByRole('link', { name: '快速开始' })).toHaveAttribute('aria-current', 'page')
    expect(pageModuleRequests.some(pathname => pathname.endsWith('/QuickStart.tsx'))).toBe(true)
    expect(pageModuleRequests.filter(pathname => pathname.includes('/admin/pages/'))).toEqual([])
  })
})

test('authenticated Admin unknown paths render 404 inside the shell without dashboard work', async ({ page }) => {
  let dashboardRequests = 0
  const pageModuleRequests: string[] = []
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname
    if (/\/src\/admin\/pages\/.+\.tsx$/.test(pathname)) pageModuleRequests.push(pathname)
  })
  await mockAdminApi(page, {
    'GET /api/v1/admin/dashboard': () => {
      dashboardRequests += 1
      return adminApiDefaults['GET /api/v1/admin/dashboard']
    },
  })

  await page.goto('/admin/does-not-exist?source=404#missing')

  await expect(page.locator('[data-admin-shell]')).toBeVisible()
  await expect(page.locator('[data-admin-topbar]')).toHaveCount(1)
  const notFound = page.locator('[data-route-state="not-found"]')
  await expect(notFound.getByRole('heading', { level: 1, name: '页面不存在' })).toBeVisible()
  await expect(notFound).toBeFocused()
  // The Admin's 404 is a page like any other: the title in the header band
  // (18/26), one panel saying why, and the way back as a Button.
  await expect(notFound.locator('[data-admin-page-band] [data-admin-page-title]')).toHaveText('页面不存在')
  await expect(notFound.locator('[data-admin-page-title]')).toHaveCSS('font-size', '18px')
  await expect(notFound.locator('[data-admin-page-navigation]')).toHaveCount(0)
  await expect(notFound.locator('[data-panel-state="empty"]')).toContainText('当前地址没有对应页面')
  await expect(notFound.getByRole('link', { name: '返回总览' })).toHaveAttribute('data-slot', 'button')
  await expect(notFound).not.toContainText('404')
  expect(dashboardRequests).toBe(0)
  expect(pageModuleRequests).toEqual([])
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])

  await notFound.getByRole('link', { name: '返回总览' }).click()

  await expect(page).toHaveURL(/\/admin$/)
  await expect.poll(() => dashboardRequests).toBe(1)
})

test('a failed principal read holds the Admin on a retryable danger notice', async ({ page }) => {
  let principalRequests = 0
  await mockAdminApi(page, {
    'GET /api/v1/auth/me': () => {
      principalRequests += 1
      return principalRequests === 1
        ? { status: 500, body: { code: 'INTERNAL', message: 'fixture principal failure' } }
        : adminApiDefaults['GET /api/v1/auth/me']
    },
  })

  await page.goto('/admin')

  const failure = page.locator('[data-admin-auth-state="error"]')
  const notice = failure.getByRole('alert')
  await expect(notice).toContainText('无法加载当前用户信息。')
  await expect(notice).toHaveAttribute('data-notice', 'danger')
  await expect(page.locator('[data-slot="alert"]')).toHaveCount(0)
  // The notice sits inside the shell, under the bar, which offers only the public tabs.
  await expect(page.locator('[data-admin-topbar]')).toBeVisible()
  await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link')).toHaveCount(2)
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])

  await notice.getByRole('button', { name: '重试' }).click()

  await expect(page.locator('main [data-query-key="now"]')).toBeVisible()
  await expect(failure).toHaveCount(0)
  expect(principalRequests).toBeGreaterThanOrEqual(2)
})

test('Admin title derivation follows case-insensitive route matching', async ({ page }) => {
  await page.goto('/ADMIN/CACHE')

  // The Cache workspace page label is "缓存对象" (nav.cacheManage); the
  // page heading should resolve the mixed-case route to that destination.
  await expect(page.locator('[data-admin-page-title]')).toHaveText('缓存对象')
  await expect(page.locator('[data-route-state="not-found"]')).toHaveCount(0)
})

test.describe('unauthenticated Admin routing', () => {
  test.use({ initialToken: null })

  test('unknown paths reach login before any management page or 404', async ({ page }) => {
    const protectedModuleRequests: string[] = []
    page.on('request', request => {
      const pathname = new URL(request.url()).pathname
      if (/\/src\/admin\/pages\/(?!Login)[^/]+\.tsx$/.test(pathname)) {
        protectedModuleRequests.push(pathname)
      }
    })

    await page.goto('/admin/does-not-exist?source=404#missing')

    await expect(page).toHaveURL(/\/admin\/login$/)
    await expect(page.getByRole('heading', { name: '登录', level: 1 })).toBeVisible()
    // Sign-in renders inside the shell under the public tabs.
    await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link')).toHaveCount(2)
    await expect(page.locator('[data-route-state="not-found"]')).toHaveCount(0)
    expect(protectedModuleRequests).toEqual([])
  })
})
