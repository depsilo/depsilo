import { readdirSync } from 'node:fs'
import type { Page, Request } from '@playwright/test'

import { adminApiDefaults, expect, mockAdminApi, test } from './fixtures/admin-api'

// What the one web app shows by session: signed out exactly the two public
// pages and a sign-in button; signed in the same bar plus the workspaces.
// Anonymous visitors never read an authenticated API and never load a
// management page.

const forbiddenAnonymousRequest = /^\/api\/v1\/(?:auth\/me|admin\/|now(?:\/|$)|packages(?:\/|$)|events(?:\/|$))/
// Every management page, from the pages directory: the module the dev server
// serves, or the production chunk named after it. Sign-in is the one page an
// anonymous visitor opens.
const managementPages = readdirSync(new URL('../src/admin/pages/', import.meta.url))
  .filter(file => /^[A-Z]\w*\.tsx$/.test(file) && file !== 'Login.tsx')
  .map(file => file.slice(0, -'.tsx'.length))
const managementPageModule = new RegExp(`/(?:src/admin/pages/(?!Login\\.tsx)[^/]+\\.tsx|assets/(?:${managementPages.join('|')})-[^/]+\\.js)$`)

/** Every request the page makes that an anonymous visitor must never make. */
function recordForbiddenRequests(page: Page) {
  const forbidden: string[] = []
  page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (forbiddenAnonymousRequest.test(pathname) || managementPageModule.test(pathname)) forbidden.push(pathname)
  })
  return forbidden
}

function topNavigation(page: Page) {
  return page.getByRole('navigation', { name: '主导航' })
}

const readonlyPrincipal = {
  ...(adminApiDefaults['GET /api/v1/auth/me'] as Record<string, unknown>),
  id: 2, username: 'reader', role: 'readonly', can_write: false, can_manage_credentials: false,
}

test.describe('signed out', () => {
  test.use({ initialToken: null })

  for (const width of [1440, 320]) {
    test(`cold visits show two tabs and sign-in and read no authenticated API at ${width}px`, { tag: '@smoke' }, async ({ page }) => {
      const forbidden = recordForbiddenRequests(page)
      await page.setViewportSize({ width, height: 900 })
      for (const route of ['/', '/monitor']) {
        await page.goto(route)
        await expect(page.locator('[data-admin-main] h1')).toBeVisible()
        const navigation = width < 1024
          ? (await page.getByRole('button', { name: '打开导航' }).click(), page.getByRole('dialog', { name: '主导航' }))
          : topNavigation(page)
        await expect(navigation.locator('[data-admin-nav-group]')).toHaveCount(2)
        await expect(navigation.locator('[data-admin-nav-group="quickStart"]')).toHaveAttribute('href', '/')
        await expect(navigation.locator('[data-admin-nav-group="status"]')).toHaveAttribute('href', '/monitor')
        await expect(navigation.locator('[data-admin-nav-divider]')).toHaveCount(0)
        await expect(page.locator('[data-sign-in]').first()).toHaveText('登录')
        await expect(page.locator('[data-sign-in]').first()).toHaveAttribute('href', '/admin/login')
        await expect(page.locator('[data-admin-instance-link], [data-admin-account-trigger]')).toHaveCount(0)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        if (width < 1024) await page.keyboard.press('Escape')
      }
      // Let the polls and late chunks settle before reading the log.
      await page.waitForLoadState('networkidle')
      expect(forbidden).toEqual([])
    })
  }

  test('before setup the public pages render and the button finishes setup inside the shell', async ({ page, api }) => {
    const forbidden = recordForbiddenRequests(page)
    api.overrides['GET /api/v1/setup/status'] = {
      needs_setup: true, token_required: false, listen_port: 23333, token_command: 'depsilo setup token', config_exists: false,
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByRole('heading', { name: '快速开始', level: 1 })).toBeVisible()
    const finishSetup = page.locator('[data-sign-in]')
    await expect(finishSetup).toHaveText('完成初始设置')
    await expect(finishSetup).toHaveAttribute('href', '/admin')
    await page.waitForLoadState('networkidle')
    expect(forbidden).toEqual([])

    await finishSetup.click()
    await expect(page).toHaveURL(/\/admin$/)
    await expect(page.locator('[data-admin-main]').getByRole('heading', { name: '初始化 Depsilo' })).toBeVisible()
    await expect(topNavigation(page).locator('[data-admin-nav-group]')).toHaveCount(2)
  })

  test('a setup finished elsewhere never reopens the wizard from a stale answer', async ({ page, api }) => {
    let needsSetup = true
    let setupReads = 0
    api.overrides['GET /api/v1/setup/status'] = () => {
      setupReads += 1
      return { needs_setup: needsSetup, token_required: false, listen_port: 23333, token_command: 'depsilo setup token', config_exists: false }
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.locator('[data-sign-in]')).toHaveText('完成初始设置')
    needsSetup = false
    const before = setupReads
    await page.locator('[data-sign-in]').click()
    // The gate asks again before deciding: the instance is configured now.
    await expect(page).toHaveURL(/\/admin\/login$/)
    await expect(page.getByRole('heading', { name: '登录', level: 1 })).toBeVisible()
    await expect(page.getByRole('heading', { name: '初始化 Depsilo' })).toHaveCount(0)
    expect(setupReads).toBeGreaterThan(before)
  })

  test('the bar offers no sign-in on the page it would open', async ({ page, api }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/admin/login')
    await expect(page.getByRole('heading', { name: '登录', level: 1 })).toBeVisible()
    await expect(page.locator('[data-sign-in]')).toHaveCount(0)

    api.overrides['GET /api/v1/setup/status'] = {
      needs_setup: true, token_required: false, listen_port: 23333, token_command: 'depsilo setup token', config_exists: false,
    }
    await page.goto('/admin')
    await expect(page.locator('[data-admin-main]').getByRole('heading', { name: '初始化 Depsilo' })).toBeVisible()
    await expect(page.locator('[data-sign-in]')).toHaveCount(0)
    await page.getByRole('link', { name: '快速开始' }).click()
    await expect(page.locator('[data-sign-in]')).toHaveText('完成初始设置')
  })

  test('a deep link signs in and comes back', async ({ page, api }) => {
    let authenticated = false
    api.overrides['GET /api/v1/auth/me'] = () => authenticated
      ? adminApiDefaults['GET /api/v1/auth/me']
      : { status: 401, body: { code: 'UNAUTHORIZED', message: 'signed out' } }
    api.overrides['POST /api/v1/auth/login'] = () => {
      authenticated = true
      return { token: 'fresh-session-token', expires_at: 1_900_000_000, user: { id: 1, username: 'admin', role: 'admin' } }
    }
    await page.goto('/admin/compile-cache')
    await expect(page).toHaveURL(/\/admin\/login$/)
    // Sign-in renders inside the shared bar, under the public tabs.
    await expect(topNavigation(page).locator('[data-admin-nav-group]')).toHaveCount(2)
    await page.getByLabel('用户名').fill('admin')
    await page.getByLabel('密码').fill('correct-password')
    await page.getByRole('button', { name: '登录' }).click()
    await expect(page).toHaveURL(/\/admin\/compile-cache$/)
    await expect(topNavigation(page).locator('[data-admin-nav-group]')).toHaveCount(8)
  })

  test('signing in from a public page lands on the Overview', async ({ page, api }) => {
    let authenticated = false
    api.overrides['GET /api/v1/auth/me'] = () => authenticated
      ? adminApiDefaults['GET /api/v1/auth/me']
      : { status: 401, body: { code: 'UNAUTHORIZED', message: 'signed out' } }
    api.overrides['POST /api/v1/auth/login'] = () => {
      authenticated = true
      return { token: 'fresh-session-token', expires_at: 1_900_000_000, user: { id: 1, username: 'admin', role: 'admin' } }
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/monitor')
    await page.locator('[data-sign-in]').click()
    await page.getByLabel('用户名').fill('admin')
    await page.getByLabel('密码').fill('correct-password')
    await page.getByRole('button', { name: '登录' }).click()
    await expect(page).toHaveURL(/\/admin$/)
    await expect(page.locator('main [data-query-key="now"]')).toBeVisible()
  })
})

/** Records how many top-bar tabs every DOM change shows, from the first paint. */
async function recordTabCounts(page: Page) {
  await page.addInitScript(() => {
    const counts: number[] = []
    ;(window as unknown as { __tabCounts: number[] }).__tabCounts = counts
    const record = () => {
      const count = document.querySelectorAll('[data-admin-topbar] [data-admin-nav-group]').length
      if (counts[counts.length - 1] !== count) counts.push(count)
    }
    new MutationObserver(record).observe(document, { childList: true, subtree: true })
  })
  return () => page.evaluate(() => (window as unknown as { __tabCounts: number[] }).__tabCounts)
}

test.describe('signed in', () => {
  test('a read-only operator sees eight tabs and no gear; instance routes are denied', async ({ page, api }) => {
    api.overrides['GET /api/v1/auth/me'] = readonlyPrincipal
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(topNavigation(page).locator('[data-admin-nav-group]')).toHaveCount(8)
    expect(await topNavigation(page).locator('[data-admin-nav-group]').evaluateAll(links => links.map(link => link.getAttribute('data-admin-nav-group'))))
      .toEqual(['quickStart', 'status', 'overview', 'upstreams', 'cache', 'logs', 'security', 'projects'])
    await expect(page.locator('[data-admin-instance-link]')).toHaveCount(0)
    await expect(page.locator('[data-sign-in]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '账户菜单：reader' })).toBeVisible()

    await page.goto('/admin/users')
    await expect(page.locator('[data-admin-access="denied"]')).toBeVisible()
  })

  test('an administrator also sees the instance gear', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(topNavigation(page).locator('[data-admin-nav-group]')).toHaveCount(8)
    await expect(page.locator('[data-admin-instance-link]')).toHaveAttribute('href', '/admin/users')
  })

  test('signed-in visits to / and /admin stay put even before the first client is connected', async ({ page, api }) => {
    api.overrides['GET /api/v1/admin/onboarding/status'] = { ...(adminApiDefaults['GET /api/v1/admin/onboarding/status'] as object), status: 'not_started' }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(topNavigation(page).locator('[data-admin-nav-group]')).toHaveCount(8)
    await expect(page.getByRole('heading', { name: '快速开始', level: 1 })).toBeVisible()
    await expect(page).toHaveURL(/\/$/)
    await expect(topNavigation(page).locator('[data-admin-nav-group="quickStart"]')).toHaveAttribute('aria-current', 'page')
    // No onboarding redirect: the Overview's guide is the reminder.
    await page.goto('/admin')
    await expect(page.getByRole('heading', { name: '总览', level: 1 })).toBeVisible()
    await expect(page).toHaveURL(/\/admin$/)
  })

  test('tabs appear only once the principal resolves and never drop afterwards', async ({ page, api }) => {
    let release: (value: unknown) => void = () => undefined
    const principal = new Promise<unknown>(resolve => { release = resolve })
    api.overrides['GET /api/v1/auth/me'] = () => principal
    const tabCounts = await recordTabCounts(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.locator('[data-session-pending]')).toBeVisible()
    await expect(topNavigation(page).locator('[data-admin-nav-group]')).toHaveCount(2)
    release(adminApiDefaults['GET /api/v1/auth/me'])
    await expect(topNavigation(page).locator('[data-admin-nav-group]')).toHaveCount(8)
    expect((await tabCounts()).filter(count => count > 0)).toEqual([2, 8])
  })

  test('logging out from a workspace lands on the signed-out Quick Start', async ({ page, api }) => {
    api.overrides['POST /api/v1/auth/logout'] = {}
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/admin/projects')
    await page.getByRole('button', { name: '账户菜单：admin' }).click()
    await page.locator('[data-admin-account-menu]').getByRole('button', { name: '退出登录' }).click()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('heading', { name: '快速开始', level: 1 })).toBeVisible()
    await expect(topNavigation(page).locator('[data-admin-nav-group]')).toHaveCount(2)
    await expect(page.locator('[data-sign-in]')).toHaveText('登录')
  })
})

test.describe('another tab', () => {
  test('a token swapped in another tab drops the previous principal and asks who the new one is', async ({ page, api, context }) => {
    const principalFor = (authorization: string | undefined) => authorization === 'Bearer token-reader' ? readonlyPrincipal : adminApiDefaults['GET /api/v1/auth/me']
    api.overrides['GET /api/v1/auth/me'] = (request: Request) => principalFor(request.headers().authorization)
    const principalChecks: string[] = []
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/v1/auth/me') principalChecks.push(request.headers().authorization ?? '')
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/admin/projects')
    await expect(page.getByRole('button', { name: '账户菜单：admin' })).toBeVisible()
    await expect(page.locator('[data-admin-instance-link]')).toHaveCount(1)

    const other = await context.newPage()
    await mockAdminApi(other, { 'GET /api/v1/auth/me': (request: Request) => principalFor(request.headers().authorization) })
    await other.goto('/')
    await other.evaluate(() => localStorage.setItem('token', 'token-reader'))

    await expect(page.getByRole('button', { name: '账户菜单：reader' })).toBeVisible()
    await expect(page.locator('[data-admin-instance-link]')).toHaveCount(0)
    expect(principalChecks).toContain('Bearer token-reader')
    await other.close()
  })
})

test.describe('a stored token that no longer works', () => {
  test('a rejected token on a public page turns the view signed out without a redirect or a blank status', async ({ page, api }) => {
    let statsRequests = 0
    api.overrides['GET /api/v1/auth/me'] = { status: 401, body: { code: 'UNAUTHORIZED', message: 'expired' } }
    api.overrides['GET /api/v1/stats'] = () => {
      statsRequests += 1
      return adminApiDefaults['GET /api/v1/stats']
    }
    const tabCounts = await recordTabCounts(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.locator('[data-sign-in]')).toHaveText('登录')
    await expect(page).toHaveURL(/\/$/)
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
    await expect(page.locator('[data-admin-nav-group="status"] [data-status-mark]')).toHaveAttribute('data-status-mark', 'ok')
    await expect(page.getByRole('region', { name: '服务状态' })).toBeVisible()
    await page.waitForLoadState('networkidle')
    // Expiry drops only the private queries: the public stats are not refetched.
    expect(statsRequests).toBe(1)
    expect(Math.max(...await tabCounts())).toBe(2)
  })

  test('a rejected token on a management page redirects to sign-in and comes back', async ({ page, api }) => {
    let authenticated = false
    api.overrides['GET /api/v1/auth/me'] = () => authenticated
      ? adminApiDefaults['GET /api/v1/auth/me']
      : { status: 401, body: { code: 'UNAUTHORIZED', message: 'expired' } }
    api.overrides['POST /api/v1/auth/login'] = () => {
      authenticated = true
      return { token: 'fresh-session-token', expires_at: 1_900_000_000, user: { id: 1, username: 'admin', role: 'admin' } }
    }
    await page.goto('/admin/upstreams')
    await expect(page).toHaveURL(/\/admin\/login$/)
    await page.getByLabel('用户名').fill('admin')
    await page.getByLabel('密码').fill('correct-password')
    await page.getByRole('button', { name: '登录' }).click()
    await expect(page).toHaveURL(/\/admin\/upstreams$/)
  })

  test('a failed session check offers a retry in the bar on / and a notice in the shell on a workspace', async ({ page, api }) => {
    let calls = 0
    api.overrides['GET /api/v1/auth/me'] = () => {
      calls += 1
      return calls === 1
        ? { status: 503, body: { code: 'UNAVAILABLE', message: 'session store unavailable' } }
        : adminApiDefaults['GET /api/v1/auth/me']
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const retry = page.locator('[data-session-retry]')
    await expect(retry).toHaveText('会话校验失败 · 重试')
    await expect(page.getByRole('heading', { name: '快速开始', level: 1 })).toBeVisible()
    await expect(topNavigation(page).locator('[data-admin-nav-group]')).toHaveCount(2)
    await retry.click()
    await expect(topNavigation(page).locator('[data-admin-nav-group]')).toHaveCount(8)

    calls = 0
    const pageModules: string[] = []
    page.on('request', request => {
      const { pathname } = new URL(request.url())
      if (managementPageModule.test(pathname)) pageModules.push(pathname)
    })
    await page.goto('/admin/cache')
    const failure = page.locator('[data-admin-auth-state="error"]')
    await expect(failure.getByRole('alert')).toContainText('无法加载当前用户信息。')
    await expect(page.locator('[data-admin-topbar]')).toBeVisible()
    // Until the session is known the workspace draws no sub-page tabs and
    // fetches none of its pages.
    await expect(page.locator('[data-admin-page-navigation]')).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    expect(pageModules).toEqual([])
    await failure.getByRole('button', { name: '重试' }).click()
    await expect(page.locator('[data-admin-page-navigation="cache"]')).toBeVisible()
  })

  test('while the session cannot be checked the reader can sign out on this device, in the bar and the Sheet', async ({ page, api }) => {
    let checks = 0
    api.overrides['GET /api/v1/auth/me'] = () => {
      checks += 1
      return { status: 503, body: { code: 'UNAVAILABLE', message: 'session store unavailable' } }
    }
    const logouts: string[] = []
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/v1/auth/logout') logouts.push(request.url()) })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/monitor')
    await expect(page.locator('[data-session-retry]')).toBeVisible()
    await page.getByRole('button', { name: '在此设备退出登录' }).click()
    // The page stays, the token goes, the bar is signed out, and the server
    // that is not answering is not asked to log out.
    await expect(page).toHaveURL(/\/monitor$/)
    await expect(page.locator('[data-sign-in]').first()).toHaveText('登录')
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
    const checksAfterSignOut = checks
    await page.waitForLoadState('networkidle')
    expect(checks).toBe(checksAfterSignOut)
    expect(logouts).toEqual([])

    // On a phone the same choice sits in the Sheet; from a workspace it lands on Quick Start.
    await page.evaluate(() => localStorage.setItem('token', 'stale-token'))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/admin/cache')
    await expect(page.locator('[data-admin-auth-state="error"]')).toBeVisible()
    await page.getByRole('button', { name: '打开导航' }).click()
    await page.getByRole('dialog', { name: '主导航' }).getByRole('button', { name: '在此设备退出登录' }).click()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('heading', { name: '快速开始', level: 1 })).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
  })
})
