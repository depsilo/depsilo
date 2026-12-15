import { expect, test } from './fixtures/admin-api'

const portalAppModule = /\/(?:src\/portal\/PortalApp\.tsx|assets\/PortalApp-[^/?]+\.js)(?:\?.*)?$/
const monitorModule = /\/(?:src\/portal\/pages\/Monitor\.tsx|assets\/Monitor-[^/?]+\.js)(?:\?.*)?$/
const adminShellModule = /\/(?:src\/admin\/AdminShell\.tsx|assets\/AdminShell-[^/?]+\.js)(?:\?.*)?$/
const usersModule = /\/(?:src\/admin\/pages\/Users\.tsx|assets\/Users-[^/?]+\.js)(?:\?.*)?$/

test('top-level lazy route failure refreshes the same URL and recovers', async ({ page }) => {
  let moduleRequests = 0
  await page.addInitScript(() => {
    const count = Number(sessionStorage.getItem('route-document-loads') || '0')
    sessionStorage.setItem('route-document-loads', String(count + 1))
  })
  await page.route(portalAppModule, async route => {
    moduleRequests += 1
    if (moduleRequests === 1) {
      await route.abort('failed')
      return
    }
    await route.continue()
  })

  await page.goto('/?source=route-boundary#quickstart')

  const failure = page.getByRole('alert')
  await expect(failure).toContainText('页面无法加载')
  await expect(failure).toContainText('页面资源可能已更新或暂时不可用')
  await expect(failure).toBeFocused()
  await expect(page.locator('header')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('route-document-loads'))).toBe('1')

  await failure.getByRole('button', { name: '刷新页面' }).click()

  await expect(page).toHaveURL(/\/\?source=route-boundary#quickstart$/)
  await expect(page.getByRole('heading', { name: '快速开始' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('route-document-loads'))).toBe('2')
  expect(moduleRequests).toBeGreaterThanOrEqual(2)
})

test('nested lazy route failure preserves the Portal shell and recovers after refresh', async ({ page }) => {
  let moduleRequests = 0
  await page.route(monitorModule, async route => {
    moduleRequests += 1
    if (moduleRequests === 1) {
      await route.abort('failed')
      return
    }
    await route.continue()
  })

  await page.goto('/monitor?source=route-boundary#upstreams')

  await expect(page.locator('header')).toBeVisible()
  await expect(page.getByRole('link', { name: '快速开始' })).toBeVisible()
  const failure = page.locator('main').getByRole('alert')
  await expect(failure).toContainText('页面无法加载')
  await expect(failure).toBeFocused()

  await failure.getByRole('button', { name: '刷新页面' }).click()

  await expect(page).toHaveURL(/\/monitor\?source=route-boundary#upstreams$/)
  await expect(page.locator('header')).toBeVisible()
  await expect(page.getByRole('heading', { name: '实时监控' })).toBeVisible()
  expect(moduleRequests).toBeGreaterThanOrEqual(2)
})

test('nested Admin route failure keeps the shell and the page band, then recovers after refresh', async ({ page }) => {
  let moduleRequests = 0
  await page.route(usersModule, async route => {
    moduleRequests += 1
    if (moduleRequests === 1) {
      await route.abort('failed')
      return
    }
    await route.continue()
  })

  await page.goto('/admin/users?source=route-boundary')

  await expect(page.locator('[data-admin-topbar]')).toBeVisible()
  const failure = page.locator('[data-admin-main]').getByRole('alert')
  await expect(failure).toContainText('页面无法加载')
  await expect(failure).toBeFocused()
  // The Admin draws it in its own language: the route's band (here the
  // instance tabs) over a danger Notice, not the Portal's bordered box.
  await expect(page.locator('[data-admin-page-band] [data-admin-page-navigation="instance"]')).toBeVisible()
  await expect(failure.locator('[data-notice="danger"]')).toBeVisible()
  await expect(failure).toHaveCSS('box-shadow', 'none')

  await failure.getByRole('button', { name: '刷新页面' }).click()

  await expect(page).toHaveURL(/\/admin\/users\?source=route-boundary$/)
  await expect(page.getByRole('button', { name: '添加用户' })).toBeVisible()
  await expect(page.locator('[data-route-state="error"]')).toHaveCount(0)
  expect(moduleRequests).toBeGreaterThanOrEqual(2)
})

test('an Admin page waiting for its chunk keeps its band over a loading panel', async ({ page }) => {
  let releaseModule: () => void = () => undefined
  const moduleGate = new Promise<void>(resolve => { releaseModule = resolve })
  await page.route(usersModule, async route => {
    await moduleGate
    await route.continue()
  })

  await page.goto('/admin/users')

  const loading = page.locator('[data-admin-main] [data-route-state="loading"]')
  await expect(loading.locator('[data-admin-page-navigation="instance"]')).toBeVisible()
  await expect(loading.locator('[data-panel-state="loading"]')).toHaveAttribute('aria-busy', 'true')

  releaseModule()

  await expect(page.getByRole('button', { name: '添加用户' })).toBeVisible()
  await expect(loading).toHaveCount(0)
})

test('a full-screen Admin route failure shows a titled notice and recovers after refresh', async ({ page }) => {
  let moduleRequests = 0
  await page.route(adminShellModule, async route => {
    moduleRequests += 1
    if (moduleRequests === 1) {
      await route.abort('failed')
      return
    }
    await route.continue()
  })

  await page.goto('/admin/cache?source=route-boundary')

  const failure = page.getByRole('alert').filter({ hasText: '页面无法加载' })
  await expect(failure.getByRole('heading', { level: 1, name: '页面无法加载' })).toHaveCSS('font-size', '16px')
  await expect(failure.locator('[data-notice="danger"]')).toContainText('页面资源可能已更新或暂时不可用')
  await expect(failure).toBeFocused()
  await expect(page.locator('[data-admin-topbar]')).toHaveCount(0)

  await failure.getByRole('button', { name: '刷新页面' }).click()

  await expect(page).toHaveURL(/\/admin\/cache\?source=route-boundary$/)
  await expect(page.locator('[data-admin-topbar]')).toBeVisible()
  expect(moduleRequests).toBeGreaterThanOrEqual(2)
})
