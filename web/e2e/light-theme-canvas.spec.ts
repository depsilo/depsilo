import { expect, setUiPreferences, test } from './fixtures/admin-api'

// The canvas is untextured in both themes and reads the one console token
// set: a white page in light, the near-black #0b0d11 in dark, no overlay.
test('light Quick Start uses one untextured pure-white canvas', async ({ page }) => {
  await setUiPreferences(page, 'light', 'zh')
  await page.goto('/')

  await expect(page.getByRole('heading', { name: '快速开始' })).toBeVisible()
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(page.locator('.page-wash')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (
    getComputedStyle(document.documentElement)
      .getPropertyValue('--background')
      .trim()
  ))).toBe('#ffffff')
  await expect(page.locator('#root > .min-h-screen')).toHaveCSS(
    'background-color',
    'rgb(255, 255, 255)',
  )
})

test('dark Quick Start uses the near-black canvas without a grain layer', async ({ page }) => {
  await setUiPreferences(page, 'dark', 'zh')
  await page.goto('/')

  await expect(page.locator('body')).toHaveCSS(
    'background-color',
    'rgb(11, 13, 17)',
  )
  await expect(page.locator('.page-wash')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (
    getComputedStyle(document.documentElement)
      .getPropertyValue('--background')
      .trim()
  ))).toBe('#0b0d11')
})
