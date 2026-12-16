import { adminApiDefaults, test, expect, mockAdminApi, setUiPreferences } from './fixtures/admin-api'

const legacyAdminHrefs = [
  '/admin',
  '/admin/attention',
  '/admin/logs',
  '/admin/audit',
  '/admin/cache',
  '/admin/indexes',
  '/admin/compile-cache',
  '/admin/upstreams',
  '/admin/cascade',
  '/admin/upstream-updates',
  '/admin/quarantine',
  '/admin/rules',
  '/admin/security',
  '/admin/projects',
  '/admin/users',
  '/admin/settings',
] as const

const workspaceNavigation = [
  { id: 'overview', label: 'Overview', href: '/admin', routes: ['/admin'] },
  { id: 'upstreams', label: 'Upstreams', href: '/admin/upstreams', routes: ['/admin/upstreams', '/admin/cascade'] },
  { id: 'cache', label: 'Cache', href: '/admin/cache', routes: ['/admin/cache', '/admin/indexes', '/admin/compile-cache'] },
  { id: 'logs', label: 'Logs', href: '/admin/logs', routes: ['/admin/logs', '/admin/upstream-updates', '/admin/audit'] },
  { id: 'security', label: 'Security', href: '/admin/security', routes: ['/admin/security', '/admin/quarantine', '/admin/rules'] },
  { id: 'projects', label: 'Projects', href: '/admin/projects', routes: ['/admin/projects'] },
] as const

test('pending principal check holds the page inside the shell with only the public tabs', async ({ page }) => {
  let releasePrincipal: (value: unknown) => void = () => undefined
  const pendingPrincipal = new Promise<unknown>(resolve => {
    releasePrincipal = resolve
  })
  await mockAdminApi(page, {
    'GET /api/v1/auth/me': () => pendingPrincipal,
  })
  await page.goto('/admin')

  const pending = page.locator('[data-admin-auth-state="pending"]')
  await expect(pending).toBeVisible()
  await expect(pending).toHaveAttribute('aria-busy', 'true')
  await expect(pending.getByRole('status')).toContainText('加载中')
  // The shared bar stays; management tabs wait for the principal, and the
  // account slot holds a placeholder instead of a sign-in button.
  const navigation = page.getByRole('navigation', { name: '主导航' })
  await expect(navigation.getByRole('link')).toHaveCount(2)
  await expect(page.locator('[data-session-pending]')).toBeVisible()
  await expect(page.locator('[data-sign-in]')).toHaveCount(0)
  await expect(page.locator('main [data-query-key="now"]')).toHaveCount(0)

  releasePrincipal(adminApiDefaults['GET /api/v1/auth/me'])
  await expect(pending).toBeHidden()
  await expect(navigation.getByRole('link')).toHaveCount(8)
  await expect(page.locator('main [data-query-key="now"]')).toBeVisible()
})

const readonlyPrincipal = {
  id: 2, username: 'reader', role: 'readonly', enabled: true, auth_method: 'jwt', can_write: false,
} as const

test('closed navigation Sheet has no focusable offscreen links and returns focus to its button', async ({ page }) => {
  const longVersion = '0.2.0-126-g43ca7fe-dirty'
  await mockAdminApi(page, {
    'GET /api/v1/stats': { service: { version: longVersion, status: 'healthy' }, week: {}, upstreams: [] },
    'GET /api/v1/admin/capabilities/summary': {
      version: longVersion, commit: '43ca7fe1234567890abcdef1234567890abcdef123', build_date: '2026-10-20T08:12:45Z',
    },
  })
  await page.setViewportSize({ width: 320, height: 844 })
  await page.goto('/admin')
  const trigger = page.getByRole('button', { name: /打开导航/ })
  await expect(trigger).toBeVisible()
  await expect(page.locator('[data-admin-nav-surface="drawer"]')).toHaveCount(0)
  // The skip link comes first, then the menu button.
  await page.keyboard.press('Tab')
  await expect(page.locator('.admin-skip-link')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(trigger).toBeFocused()

  // The build badge stays in the bar at the narrowest width, whole and inside it.
  const version = page.locator('[data-admin-topbar] [data-admin-version]')
  await expect(version).toHaveText('dev·43ca7fe')
  await expect(page.locator('[data-admin-account-trigger]')).toBeInViewport({ ratio: 1 })
  await version.focus()
  const details = page.getByRole('tooltip')
  await expect(details).toContainText(longVersion)
  await expect(details).toContainText('43ca7fe1234567890abcdef1234567890abcdef123')
  await expect(details).toContainText('2026-10-20T08:12:45Z')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

  await trigger.focus()
  await page.keyboard.press('Enter')
  const drawer = page.getByRole('dialog', { name: /主导航/ })
  await expect(drawer).toBeVisible()
  await expect(drawer.getByRole('button', { name: '关闭' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()
  await expect(trigger).toBeFocused()
})

test('a development build label never splits its commit ID', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/admin/capabilities/summary': { version: '0.11.0-34-g1eb9578', commit: '1eb9578', build_date: '2026-11-09T09:13:51Z' },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')
  const badge = page.locator('[data-admin-topbar] [data-admin-version]')
  await expect(badge).toHaveText('dev·1eb9578')
  await page.evaluate(() => document.fonts.ready)
  // The badge is one 18px line: the label never wraps, so the commit ID stays whole.
  expect(await badge.evaluate(element => {
    const label = element.querySelector('span')!
    return { height: label.getBoundingClientRect().height, lines: label.getClientRects().length }
  })).toEqual({ height: 18, lines: 1 })
})

test('release version is readable in the bar and its build details are keyboard accessible', async ({ page }) => {
  const version = '1.12.30-rc.2'
  const commit = 'a1234567890bcdef1234567890bcdef1234567890b'
  const buildDate = '2026-10-20T08:12:45Z'
  await mockAdminApi(page, {
    'GET /api/v1/stats': { service: { version: '0.8.0', status: 'healthy' }, week: {}, upstreams: [] },
    'GET /api/v1/admin/capabilities/summary': { version, commit, build_date: buildDate },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')
  const bar = page.locator('[data-admin-topbar]')
  const badge = bar.locator('[data-admin-version]')
  await expect(badge).toHaveText(`v${version}`)
  await bar.locator('[data-admin-brand-link]').focus()
  await page.keyboard.press('Tab')
  await expect(badge).toBeFocused()
  const details = page.getByRole('tooltip')
  await expect(details).toContainText(version)
  await expect(details).toContainText(commit)
  await expect(details).toContainText(buildDate)
  // A 40px target around an 18px badge, inside the 48px bar.
  expect(await badge.evaluate(element => {
    const text = element.querySelector('span')!
    const rect = element.getBoundingClientRect()
    const barRect = element.closest('header')!.getBoundingClientRect()
    return rect.height >= 40 && text.scrollWidth <= text.clientWidth
      && rect.top >= barRect.top && rect.bottom <= barRect.bottom && barRect.height === 48
  })).toBe(true)
  await page.keyboard.press('Escape')
  await expect(details).toBeHidden()
  await expect(badge).toBeFocused()
})

test('bar version falls back to reported service version and stays unknown when both sources fail', async ({ page }) => {
  let statsAvailable = true
  await mockAdminApi(page, {
    'GET /api/v1/stats': () => statsAvailable
      ? { service: { version: '0.9.1', status: 'healthy' }, week: {}, upstreams: [] }
      : { status: 500, body: { message: 'stats unavailable' } },
    'GET /api/v1/admin/capabilities/summary': { status: 500, body: { message: 'build metadata unavailable' } },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')
  const badge = page.locator('[data-admin-topbar] [data-admin-version]')
  await expect(badge).toHaveText('v0.9.1')
  await badge.focus()
  await expect(page.getByRole('tooltip')).toContainText('0.9.1')
  statsAvailable = false
  await page.reload()
  await expect(badge).toHaveText('—')
  await expect(badge).not.toHaveAttribute('aria-busy', 'true')
})

test('account security claims no top-bar workspace', async ({ page }) => {
  await mockAdminApi(page)
  await setUiPreferences(page, 'light', 'en')
  await page.setViewportSize({ width: 1440, height: 1000 })
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  await page.goto('/admin/account')
  await expect(page.locator('[data-admin-main]')).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Overview', exact: true })).toBeVisible()
  await expect(navigation.locator('a[aria-current]')).toHaveCount(0)
})

test('desktop bar shows the workspaces as tabs and keeps destinations in page tabs', async ({ page }) => {
  await mockAdminApi(page)
  await setUiPreferences(page, 'light', 'en')
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/admin')

  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  await expect(navigation).toHaveAttribute('data-admin-nav-surface', 'topbar')
  await expect(page.locator('[data-admin-topbar] [data-admin-nav-trigger]')).toBeHidden()
  const groups = navigation.locator('[data-admin-nav-group]')
  await expect(groups).toHaveCount(8)
  // The public pages come first and never move; a divider sets the workspaces apart.
  expect(await groups.evaluateAll(elements => elements.map(element => element.getAttribute('data-admin-nav-group')))).toEqual(
    ['quickStart', 'status', ...workspaceNavigation.map(workspace => workspace.id)],
  )
  await expect(navigation.getByRole('link', { name: 'Quick Start', exact: true })).toHaveAttribute('href', '/')
  // The Status tab's service mark is part of its name: the state is never colour alone.
  await expect(navigation.getByRole('link', { name: 'Status Service online', exact: true })).toHaveAttribute('href', '/monitor')
  await expect(navigation.locator('[data-admin-nav-divider]')).toHaveCount(1)
  for (const workspace of workspaceNavigation) {
    const workspaceLink = navigation.getByRole('link', { name: workspace.label, exact: true })
    await expect(workspaceLink).toHaveText(workspace.label)
    await expect(workspaceLink).toHaveAttribute('href', workspace.href)
  }
  await expect(navigation.getByRole('link')).toHaveCount(8)
  await expect(navigation.getByRole('button')).toHaveCount(0)
  await expect(navigation.locator('a[aria-current="page"]')).toHaveAttribute('href', '/admin')

  for (const workspace of workspaceNavigation) {
    const workspaceLink = navigation.getByRole('link', { name: workspace.label, exact: true })
    const before = await workspaceLink.boundingBox()
    await workspaceLink.click()
    const tabs = page.locator(`[data-admin-page-navigation="${workspace.id}"]`)
    // Selecting a workspace (600 weight) never shifts the row.
    expect(await workspaceLink.boundingBox()).toEqual(before)
    await expect(workspaceLink).toHaveCSS('font-weight', '600')
    if (workspace.routes.length === 1) {
      await expect(page).toHaveURL(new RegExp(`${workspace.href}$`))
      await expect(tabs).toHaveCount(0)
      await expect(workspaceLink).toHaveAttribute('aria-current', 'page')
      continue
    }
    await expect(tabs).toBeVisible()
    // The sub-page tabs take the header band and stand in for the page title,
    // which stays in the accessibility tree without repeating the label.
    await expect(page.locator(`[data-admin-page-band] [data-admin-page-navigation="${workspace.id}"]`)).toHaveCount(1)
    await expect(page.locator('[data-admin-page-content] [data-admin-page-navigation]')).toHaveCount(0)
    expect(await page.locator('[data-admin-page-title]').evaluate(element => element.getBoundingClientRect().width)).toBeLessThanOrEqual(2)
    expect(await tabs.getByRole('link').evaluateAll(links => (
      links.map(link => link.getAttribute('href'))
    ))).toEqual(workspace.routes)

    for (const href of workspace.routes) {
      await tabs.locator(`a[href="${href}"]`).click()
      await expect(page).toHaveURL(new RegExp(`${href}$`))
      await expect(tabs.locator('a[aria-current="page"]')).toHaveAttribute('href', href)
      await expect(workspaceLink).toHaveAttribute('aria-current', href === workspace.href ? 'page' : 'location')
      await expect(navigation.locator('a[aria-current]')).toHaveCount(1)
    }
  }

  const instance = page.locator('[data-admin-instance-link]')
  await expect(instance).toHaveAccessibleName('System management')
  await instance.click()
  await expect(page).toHaveURL(/\/admin\/users$/)
  await expect(instance).toHaveAttribute('aria-current', 'page')
  await expect(navigation.locator('a[aria-current]')).toHaveCount(0)
  const instanceNavigation = page.locator('[data-admin-page-navigation="instance"]')
  await expect(instanceNavigation).toBeVisible()
  await expect(instanceNavigation.getByRole('link', { name: 'Authentication', exact: true })).toHaveAttribute('href', '/admin/authentication')
  await expect(instanceNavigation.locator('a')).toHaveCount(3)
  await instanceNavigation.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(instance).toHaveAttribute('aria-current', 'location')

  const visibleRouteHrefs = [
    ...workspaceNavigation.flatMap(workspace => workspace.routes),
    '/admin/users',
    '/admin/settings',
  ]
  expect([...visibleRouteHrefs].sort()).toEqual(
    legacyAdminHrefs.filter(href => href !== '/admin/attention').sort(),
  )

  await page.goto('/admin/attention')
  await expect(page.locator('[data-route-state="not-found"]')).toHaveCount(0)
  await expect(page.locator('main').getByRole('heading', { level: 1, name: 'Needs attention' })).toBeVisible()
  await expect(navigation.locator('a[href="/admin/attention"]')).toHaveCount(0)
  await expect(navigation.locator('a[aria-current="location"]')).toHaveAttribute('href', '/admin')

  await page.goto('/admin/security/unknown')
  await expect(page.locator('[data-route-state="not-found"]')).toBeVisible()
  await expect(navigation.locator('a[aria-current]')).toHaveCount(0)
})

test('the bar is sticky, 48px, and the header band starts 20px under it', async ({ page }) => {
  await mockAdminApi(page)
  await setUiPreferences(page, 'light', 'en')
  await page.setViewportSize({ width: 1616, height: 827 })
  await page.goto('/admin/upstream-updates')

  const bar = page.getByRole('banner').filter({ has: page.locator('[data-admin-brand-link]') })
  await expect(bar).toHaveCSS('position', 'sticky')
  await expect(bar).toHaveCSS('height', '48px')
  await expect(page.locator('aside')).toHaveCount(0)
  await expect(page.locator('main').getByRole('heading', { level: 1, name: 'Metadata refreshes' })).toHaveCount(1)
  // The session, setup and route loading views draw the same band and are
  // then replaced: measure the page's own band once they are gone.
  await expect(page.locator('main :is([data-route-state="loading"], [data-admin-auth-state], [data-setup-gate-state])')).toHaveCount(0)
  const band = await page.locator('[data-admin-page-band]').boundingBox()
  expect(band).toMatchObject({ x: 24, y: 68, width: 1568, height: 44 })
  const tabs = await page.locator('[data-admin-page-navigation="logs"]').boundingBox()
  expect(tabs?.y).toBe(68)

  await page.evaluate(() => document.documentElement.style.setProperty('min-height', '3000px'))
  await page.mouse.wheel(0, 600)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
  expect((await bar.boundingBox())?.y).toBe(0)
})

test('keyboard order runs skip link, brand, tabs, then the right cluster', async ({ page }) => {
  await mockAdminApi(page)
  await setUiPreferences(page, 'light', 'zh')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin/cache')
  await expect(page.locator('[data-admin-page-navigation="cache"]')).toBeVisible()

  const order: string[] = []
  for (let index = 0; index < 15; index += 1) {
    await page.keyboard.press('Tab')
    order.push(await page.evaluate(() => {
      const element = document.activeElement as HTMLElement
      return element.getAttribute('aria-label') || element.textContent?.trim() || element.tagName
    }))
  }
  expect(order.slice(0, 14)).toEqual([
    '跳到主要内容', 'Depsilo 首页', expect.stringMatching(/^版本与构建信息/), '快速开始', '服务状态',
    '总览', '上游源', '缓存', '日志', '安全', '项目',
    '切换到英文', expect.stringMatching(/^切换主题/), '系统管理',
  ])
  expect(order[14]).toBe('账户菜单：admin')

  // The skip link moves focus to the page, past the bar.
  for (let index = 0; index < 14; index += 1) await page.keyboard.press('Shift+Tab')
  await expect(page.locator('.admin-skip-link')).toBeFocused()
  await expect(page.locator('.admin-skip-link')).toBeInViewport()
  await page.keyboard.press('Enter')
  await expect(page.locator('main#admin-main')).toBeFocused()
  await page.keyboard.press('Tab')
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('main')))).toBe(true)

  // Every bar control shows the shared focus ring.
  await page.locator('[data-admin-nav-group="cache"]').focus()
  await expect(page.locator('[data-admin-nav-group="cache"]')).toHaveCSS('outline-style', 'solid')
})

test('account menu names the user and role, and Escape returns focus to the avatar', async ({ page }) => {
  let loggedOut = false
  await mockAdminApi(page, { 'POST /api/v1/auth/logout': () => { loggedOut = true; return {} } })
  await setUiPreferences(page, 'light', 'zh')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')

  const trigger = page.getByRole('button', { name: '账户菜单：admin' })
  await expect(trigger).toHaveText('A')
  const triggerBox = await trigger.boundingBox()
  expect(triggerBox?.height).toBeGreaterThanOrEqual(32)
  await trigger.focus()
  await page.keyboard.press('Enter')
  const menu = page.locator('[data-admin-account-menu]')
  await expect(menu).toBeVisible()
  await expect(menu).toContainText('admin')
  await expect(menu).toContainText('管理员')
  await expect(menu.getByRole('link', { name: '账户安全' })).toHaveAttribute('href', '/admin/account')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(trigger).toBeFocused()

  await trigger.click()
  await menu.getByRole('link', { name: '账户安全' }).click()
  await expect(page).toHaveURL(/\/admin\/account$/)
  await expect(menu).toBeHidden()

  await trigger.click()
  await menu.getByRole('button', { name: '退出登录' }).click()
  // Signing out lands on the signed-out Quick Start, not on the sign-in form.
  await expect(page).toHaveURL(/\/$/)
  await expect(page.locator('[data-sign-in]')).toHaveText('登录')
  await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link')).toHaveCount(2)
  expect(loggedOut).toBe(true)
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull()
})

test('the instance gear is shown to administrators only, and read-only users see their role', async ({ page }) => {
  await mockAdminApi(page, { 'GET /api/v1/auth/me': readonlyPrincipal })
  await setUiPreferences(page, 'light', 'zh')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')
  await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('link')).toHaveCount(8)
  await expect(page.locator('[data-admin-instance-link]')).toHaveCount(0)
  await page.getByRole('button', { name: '账户菜单：reader' }).click()
  await expect(page.locator('[data-admin-account-menu]')).toContainText('只读')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '打开导航' }).click()
  const drawer = page.getByRole('dialog', { name: '主导航' })
  await expect(drawer.getByRole('link', { name: '系统管理' })).toHaveCount(0)
  await expect(drawer.getByRole('link', { name: '快速开始' })).toHaveAttribute('href', '/')
})

test('narrow Sheet selects a workspace and page tabs select its destination', async ({ page }) => {
  await mockAdminApi(page)
  await page.setViewportSize({ width: 320, height: 320 })
  await page.goto('/admin')
  await expect(page.locator('[data-admin-nav-surface="topbar"]')).toBeHidden()
  const trigger = page.getByRole('button', { name: /打开导航/ })
  await trigger.click()

  const drawer = page.getByRole('dialog', { name: /主导航/ })
  const navigation = drawer.locator('[data-admin-nav-surface="drawer"]')
  await expect(navigation.getByRole('link', { name: '总览', exact: true })).toBeFocused()
  await expect(navigation.getByRole('link')).toHaveCount(8)
  await expect(navigation.getByRole('button')).toHaveCount(0)
  expect(await navigation.getByRole('link').evaluateAll(links => links.slice(0, 3).map(link => link.textContent))).toEqual(['快速开始', '服务状态', '总览'])
  for (const name of ['系统管理', '账户安全']) await expect(drawer.getByRole('link', { name })).toHaveCount(1)
  await expect(drawer.getByRole('button', { name: '退出登录' })).toHaveCount(1)
  await navigation.getByRole('link', { name: '日志', exact: true }).click()
  await expect(drawer).toBeHidden()
  await expect(page).toHaveURL(/\/admin\/logs$/)

  const auditLogs = page.locator('[data-admin-page-navigation="logs"]').getByRole('link', { name: '审计日志', exact: true })
  await auditLogs.click()
  await expect(page).toHaveURL(/\/admin\/audit$/)
  await trigger.click()
  await expect(navigation.getByRole('link', { name: '日志', exact: true })).toBeFocused()
  await expect(navigation.getByRole('link', { name: '日志', exact: true })).toHaveAttribute('aria-current', 'location')
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('no width from 320 to 1920 scrolls sideways, and under 1024 the tabs move into the Sheet', async ({ page }) => {
  await mockAdminApi(page)
  for (const locale of ['en', 'zh'] as const) {
    await setUiPreferences(page, 'light', locale)
    await page.setViewportSize({ width: 1440, height: 800 })
    await page.goto('/admin/upstream-updates')
    await expect(page.locator('[data-admin-page-navigation="logs"]')).toBeVisible()
    for (const width of [320, 360, 390, 640, 768, 1023, 1024, 1100, 1180, 1279, 1280, 1440, 1616, 1920]) {
      await page.setViewportSize({ width, height: 800 })
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth), { message: `${locale} ${width}` }).toBe(width)
      // The bar refits on its ResizeObserver callback, one frame after the resize.
      await expect.poll(() => page.evaluate(() => {
        const row = document.querySelector('[data-admin-topbar] > div') as HTMLElement
        const tabsHidden = getComputedStyle(document.querySelector('.admin-topnav')!).display === 'none'
        return { fits: row.scrollWidth <= row.clientWidth, tabsHidden }
      }), { message: `${locale} ${width}` }).toEqual({ fits: true, tabsHidden: width < 1024 })
      await expect(page.locator('[data-admin-nav-trigger]')).toBeVisible({ visible: width < 1024 })
      await expect(page.locator('[data-admin-account-trigger]')).toBeInViewport({ ratio: 1 })
    }
  }
})

test('a crowded bar at 1024 and 1280 shows the workspaces as named icons before it moves them into the Sheet', async ({ page }) => {
  // A long release label crowds the bar, as a pre-release build does.
  await mockAdminApi(page, {
    'GET /api/v1/admin/capabilities/summary': { version: '0.17.0-beta.12+build.20261217', commit: 'unknown', build_date: 'unknown', capabilities: [] },
  })
  await setUiPreferences(page, 'light', 'en')
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto('/admin/upstream-updates')
  const bar = page.locator('[data-admin-topbar]')
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  await expect(page.locator('[data-admin-page-navigation="logs"]')).toBeVisible()
  await expect(bar).toHaveAttribute('data-fit', 'no-label')
  await expect(page.locator('[data-admin-nav-trigger]')).toBeHidden()
  // The public tabs keep their words; each workspace keeps its icon and name.
  for (const group of ['quickStart', 'status']) {
    await expect(navigation.locator(`[data-admin-nav-group="${group}"] .admin-topnav-label`)).toBeVisible()
  }
  await expect(navigation.locator('[data-admin-nav-workspace]')).toHaveCount(6)
  for (const name of ['Overview', 'Upstreams', 'Cache', 'Logs', 'Security', 'Projects']) {
    const tab = navigation.getByRole('link', { name, exact: true })
    await expect(tab).toBeInViewport({ ratio: 1 })
    await expect(tab.locator('.icon')).toBeVisible()
    await expect(tab).toHaveAttribute('title', name)
    expect((await tab.locator('.admin-topnav-label').boundingBox())?.width ?? 0).toBeLessThanOrEqual(1)
  }
  await navigation.getByRole('link', { name: 'Cache', exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/cache$/)

  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(bar).not.toHaveAttribute('data-fit', /no-label|menu|compact|tight|minimal/)
  for (const name of ['Overview', 'Upstreams', 'Cache', 'Logs', 'Security', 'Projects']) {
    await expect(navigation.getByRole('link', { name, exact: true }).locator('.admin-topnav-label')).toBeVisible()
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1280)
})

test('the theme control in the bar cycles the Admin canvas and its stored preference', async ({ page }) => {
  await mockAdminApi(page)
  await setUiPreferences(page, 'light', 'zh')
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/admin/security')

  const shell = page.locator('[data-admin-shell]')
  const bar = page.locator('[data-admin-topbar]')
  await expect(page.locator('.page-wash')).toHaveCount(0)
  await expect(shell).toHaveCSS('position', 'relative')
  await expect(shell).toHaveCSS('z-index', '1')
  // The light Admin canvas (--background) is white like the bar, so the bar's
  // --border hairline is what keeps the two apart.
  await expect(shell).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(bar).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(bar).toHaveCSS('box-shadow', 'rgb(217, 221, 227) 0px -1px 0px 0px inset')
  // A white panel's ring and E1 are all that set it off the white page, and
  // the header bar's rule stays lighter than that ring.
  await expect(page.locator('[data-slot="card"]').first()).toHaveCSS('box-shadow', /rgba\(16, 24, 40, 0\.1\) 0px 0px 0px 1px, rgba\(16, 24, 40, 0\.08\) 0px 1px 3px 0px, rgba\(16, 24, 40, 0\.04\) 0px 1px 2px 0px$/)
  await expect(page.locator('[data-slot="card-header"]').first()).toHaveCSS('box-shadow', /rgb\(239, 241, 244\) 0px -1px 0px 0px inset$/)
  await expect(bar.getByRole('link', { name: 'Depsilo 首页' })).toHaveAttribute('href', '/')
  await expect(bar.locator('[data-language-toggle]')).toBeVisible()

  const themeToggle = bar.locator('[data-theme-toggle]')
  await expect(themeToggle).toHaveAccessibleName(/浅色/)
  await themeToggle.click()
  await expect(themeToggle).toHaveAccessibleName(/深色/)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(shell).toHaveCSS('background-color', 'rgb(11, 13, 17)')
  await expect(bar).toHaveCSS('background-color', 'rgb(21, 24, 29)')
  expect(await page.evaluate(() => localStorage.getItem('depsilo-theme'))).toBe('dark')

  await themeToggle.click()
  await expect(themeToggle).toHaveAccessibleName(/跟随系统/)
  expect(await page.evaluate(() => localStorage.getItem('depsilo-theme'))).toBe('system')
  const resolvedSystemTheme = await page.evaluate(() => (
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  ))
  await expect(page.locator('html')).toHaveAttribute('data-theme', resolvedSystemTheme)

  await themeToggle.click()
  await expect(themeToggle).toHaveAccessibleName(/浅色/)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(await page.evaluate(() => localStorage.getItem('depsilo-theme'))).toBe('light')
})

test('narrow shell keeps language, theme and the public pages in the Sheet', async ({ page }) => {
  await mockAdminApi(page)
  await setUiPreferences(page, 'light', 'en')
  await page.setViewportSize({ width: 320, height: 844 })
  await page.goto('/admin/settings')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

  await page.getByRole('button', { name: 'Open navigation' }).click()
  const drawer = page.getByRole('dialog', { name: 'Main navigation' })
  const preferences = drawer.locator('[data-admin-preferences]')
  await expect(preferences.locator('[data-language-toggle]')).toBeVisible()
  const themeToggle = preferences.locator('[data-theme-toggle="labeled"]')
  await expect(themeToggle).toHaveAttribute('aria-label', 'Appearance: Light')
  expect((await themeToggle.innerText()).trim()).toBe('Light')
  const themeToggleBox = await themeToggle.boundingBox()
  expect(themeToggleBox?.width).toBeGreaterThanOrEqual(40)
  expect(themeToggleBox?.height).toBeGreaterThanOrEqual(40)

  const quickStart = drawer.getByRole('link', { name: 'Quick Start' })
  await expect(quickStart).toHaveAttribute('href', '/')
  await quickStart.click()
  await expect(page).toHaveURL(/\/$/)
  await expect(drawer).toBeHidden()
  await expect(page.locator('[data-admin-account-trigger]')).toBeVisible()
})

test('full live status lives on Dashboard and the bar does not repeat it', async ({ page }) => {
  await mockAdminApi(page)
  await page.setViewportSize({ width: 390, height: 844 })

  await page.goto('/admin')
  await expect(page.locator('main [data-query-key="now"]')).toBeVisible()
  await expect(page.locator('[data-admin-topbar] [data-query-key="now"]')).toHaveCount(0)
  await expect(page.locator('[data-admin-service-status]')).toHaveCount(0)

  await page.goto('/admin/security')
  await expect(page.locator('main [data-query-key="now"]')).toHaveCount(0)
  await expect(page.locator('[data-admin-service-status]')).toHaveCount(0)
})

test('failed now request never displays healthy', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/now': { status: 500, body: { code: 'FAILED', message: 'down' } },
  })
  await page.goto('/admin')
  const fullStatus = page.locator('main [data-query-key="now"]')
  // The capsule names the verdict and count (R-HDR-3); its health is never healthy.
  await expect(fullStatus).toHaveAttribute('data-health', /^(unknown|unavailable)$/)
  await expect(fullStatus).toContainText('服务需关注')
  await expect(fullStatus.getByText(/服务正常|已就绪/)).toHaveCount(0)
})

test('stale cached status opens an accessible refresh action on mobile', async ({ page }) => {
  let calls = 0
  await page.setViewportSize({ width: 390, height: 844 })
  await mockAdminApi(page, {
    'GET /api/v1/now': () => {
      calls += 1
      return calls === 1
        ? adminApiDefaults['GET /api/v1/now']
        : { status: 500, body: { code: 'FAILED', message: 'down' } }
    },
  })
  await page.goto('/admin')
  const fullStatus = page.locator('[data-dashboard-status]')
  await expect(fullStatus).toHaveAttribute('data-health', 'unknown', { timeout: 10_000 })
  await expect(fullStatus).not.toContainText('服务正常')
  await expect(fullStatus).toBeInViewport()
  await fullStatus.click()
  const details = page.getByRole('dialog', { name: '服务状态详情' })
  const refresh = details.getByRole('button', { name: '刷新状态', exact: true })
  await expect(refresh).toBeVisible()
  await expect(refresh).toBeInViewport()
  expect(await refresh.evaluate((button, root) => {
    const buttonBox = button.getBoundingClientRect()
    const rootBox = (root as HTMLElement).getBoundingClientRect()
    return buttonBox.right <= rootBox.right && buttonBox.left >= rootBox.left
  }, await details.elementHandle())).toBe(true)
  const callsBeforeRefresh = calls
  await refresh.click()
  await expect.poll(() => calls).toBeGreaterThan(callsBeforeRefresh)
})

test('principal failure gates the outlet until Retry succeeds', async ({ page }) => {
  let calls = 0
  await mockAdminApi(page, {
    'GET /api/v1/auth/me': () => {
      calls += 1
      return calls === 1
        ? { status: 500, body: { code: 'FAILED', message: 'principal unavailable' } }
        : adminApiDefaults['GET /api/v1/auth/me']
    },
  })
  await page.goto('/admin')
  const failure = page.locator('[data-admin-auth-state="error"]')
  await expect(failure.getByRole('alert')).toBeVisible()
  await expect(page.locator('main [data-query-key="now"]')).toHaveCount(0)
  await failure.getByRole('button', { name: /重试/ }).click()
  await expect.poll(() => calls).toBe(2)
  await expect(page.locator('main [data-query-key="now"]')).toBeVisible()
})
