import { expect, test } from '@playwright/test'
import type { ProjectListResponse } from '../src/lib/adminApi.types'

test('Go binary serves and executes its embedded production frontend', async ({ page, request }) => {
  const document = await page.goto('/', { waitUntil: 'domcontentloaded' })
  expect(document?.status()).toBe(200)

  const html = await document?.text() ?? ''
  expect(html).not.toContain('/@vite/client')
  expect(html).toMatch(/\/assets\/[^"']+\.js/)

  await expect(page).toHaveTitle(/Depsilo/i)
  await expect(page.locator('#root')).not.toBeEmpty()
  // Signed out, the one shell offers the two public pages and sign-in.
  await expect(page.locator('[data-admin-topbar] [data-sign-in]')).toBeVisible()
  await expect(page.locator('[data-admin-topbar] [data-admin-nav-group]')).toHaveCount(2)

  const health = await request.get('/health')
  expect(health.status()).toBe(200)
  expect((await health.json()).status).toBe('healthy')

  const browserRoute = await page.goto('/monitor', { waitUntil: 'domcontentloaded' })
  expect(browserRoute?.status()).toBe(200)
  expect(await browserRoute?.text()).not.toContain('/@vite/client')

  // Machine routes never fall through to the SPA, even for a browser Accept
  // header: an unknown API route answers with the JSON error envelope that
  // points at discover. The smoke config declares no Upstreams, so a package
  // route answers 404 ECOSYSTEM_NOT_SERVED with how to turn it on.
  const missingApiRoute = await request.get('/api/v1/production-smoke-missing', {
    headers: { Accept: 'text/html' },
  })
  expect(missingApiRoute.status()).toBe(404)
  expect(missingApiRoute.headers()['content-type']).toContain('application/json')
  expect((await missingApiRoute.json()).code).toBe('NOT_FOUND')

  const missingPackageRoute = await request.get('/pypi/production-smoke-missing/file.whl', {
    headers: { Accept: 'text/html' },
  })
  expect(missingPackageRoute.status()).toBe(404)
  expect(missingPackageRoute.headers()['content-type']).toContain('application/json')
  expect((await missingPackageRoute.json()).code).toBe('ECOSYSTEM_NOT_SERVED')
})

test('project creation works through the embedded UI without a project limit', async ({ page, request }, testInfo) => {
  // These credentials belong only to run-production-ui-smoke.sh's disposable instance.
  await page.addInitScript(() => {
    localStorage.setItem('lang', 'en')
    localStorage.setItem('depsilo-theme', 'dark')
  })
  await page.goto('/admin/projects')
  await page.getByPlaceholder('Enter username').fill('production-smoke')
  await page.getByPlaceholder('Enter password').fill('Correct-Horse&Battery-47')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(url => url.pathname !== '/admin/login')
  // Signed in, Quick Start stays the root page and the bar adds the workspaces.
  await page.goto('/')
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  await expect(navigation.locator('[data-admin-nav-group]')).toHaveCount(8)
  await expect(navigation.getByRole('link', { name: 'Quick Start', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(navigation.getByRole('link', { name: 'Overview', exact: true })).toHaveAttribute('href', '/admin')
  await page.goto('/admin/projects')
  const create = page.getByRole('button', { name: 'Create project', exact: true })
  await expect(create).toBeEnabled()

  const headers = { Authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('token'))}` }
  const before = await request.get('/api/v1/admin/projects', { headers })
  expect(before.status()).toBe(200)

  await create.click()
  const form = page.getByRole('dialog', { name: 'Create project', exact: true })
  await form.getByPlaceholder('e.g. ai-platform').fill('production-first-project')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'OK', exact: true }).click()
  await expect(page.getByRole('button', { name: 'View production-first-project', exact: true })).toBeVisible()
  await expect(create).toBeEnabled()

  const list: ProjectListResponse = await (await request.get('/api/v1/admin/projects', { headers })).json()
  expect(list.total).toBe(1)
  const project = list.items[0]
  let secondID: number | undefined
  try {
    const second = await request.post('/api/v1/admin/projects', { headers, data: { name: 'production-second-project' } })
    expect(second.status()).toBe(201)
    secondID = (await second.json()).id
    expect((await request.get(`/api/v1/admin/projects/${project.id}/sbom`, { headers })).status()).toBe(200)
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 900 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await page.screenshot({ path: testInfo.outputPath(`projects-${width}.png`), fullPage: true, animations: 'disabled' })
    }
    await page.getByRole('button', { name: 'View production-first-project', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'production-first-project', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Regenerate token', exact: true })).toBeEnabled()
    expect((await request.get(`/api/v1/admin/projects/${project.id}/packages`, { headers })).status()).toBe(200)
  } finally {
    for (const id of [project.id, secondID]) {
      if (id !== undefined) expect((await request.delete(`/api/v1/admin/projects/${id}`, { headers })).status()).toBe(200)
    }
  }
  await page.goto('/admin/projects')
  await expect(create).toBeEnabled()
})
