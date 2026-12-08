import { expect, test } from '@playwright/test'

test('Portal mounts and language switching works when Web Storage is blocked', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', error => pageErrors.push(error.message))

  await page.addInitScript(() => {
    const blocked = () => { throw new DOMException('blocked storage', 'SecurityError') }
    Object.defineProperties(Storage.prototype, {
      getItem: { configurable: true, value: blocked },
      setItem: { configurable: true, value: blocked },
      removeItem: { configurable: true, value: blocked },
    })
  })
  await page.route('**/api/v1/setup/status', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ needs_setup: false, token_required: false }),
  }))
  await page.route('**/api/v1/stats', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      service: { status: 'healthy' },
      week: { total_requests: 0, hit_count: 0, hit_rate: 0, bytes_saved: 0 },
      upstreams: [],
    }),
  }))

  // With no stored preference the theme follows the system.
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')

  await expect(page.locator('#root')).not.toBeEmpty()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'dark')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')

  await page.locator('[data-language-toggle="portal"]').click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')

  await page.goto('/admin')
  await expect(page).toHaveURL(/\/admin\/login$/)
  await expect(page.locator('#root')).not.toBeEmpty()
  expect(pageErrors).toEqual([])
})

test.describe('a browser that prefers English', () => {
  test.use({ locale: 'en-US' })

  test('opens in English until a language is chosen, then keeps the choice', async ({ page }) => {
    await page.route('**/api/v1/setup/status', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ needs_setup: true, token_required: false, listen_port: 23333, token_command: 'depsilo setup token', config_exists: false }),
    }))

    await page.goto('/admin')
    await expect(page.getByRole('heading', { name: 'Initialize Depsilo' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    // Following the browser is not a choice, so nothing is stored for it.
    expect(await page.evaluate(() => localStorage.getItem('lang'))).toBeNull()

    await page.evaluate(() => localStorage.setItem('lang', 'zh'))
    await page.reload()
    await expect(page.getByRole('heading', { name: '初始化 Depsilo' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  })
})
