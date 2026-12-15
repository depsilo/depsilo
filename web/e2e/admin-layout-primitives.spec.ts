import { test, expect, setUiPreferences } from './fixtures/admin-api'

for (const width of [1440, 320]) {
  test(`settings tabs retain directional keyboard navigation at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/admin/settings')
    const tabs = page.getByRole('tablist').getByRole('tab')
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
    await tabs.first().focus()
    await page.keyboard.press(width >= 768 ? 'ArrowDown' : 'ArrowRight')
    await expect(tabs.nth(1)).toBeFocused()
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('tabpanel')).toHaveCount(1)
    await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', await tabs.nth(1).getAttribute('id') ?? '')
    await page.keyboard.press('Home')
    await expect(tabs.first()).toBeFocused()
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  })
}

for (const theme of ['dark', 'light'] as const) {
  test(`native dropdown options remain readable in ${theme} mode with an opposite OS theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' })
    await setUiPreferences(page, theme, 'en')
    await page.goto('/admin/security?tab=vulnerabilities')
    const view = page.getByRole('combobox', { name: 'Severity', exact: true })
    await expect(view).toBeVisible()

    // Native popup surfaces are painted outside the page on some platforms.
    // Each option must supply an opaque, readable pair instead of combining
    // the app's foreground with an OS-provided popup background.
    const optionPaints = await view.locator('option').evaluateAll(options => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const context = canvas.getContext('2d')!
      function rgba(color: string) {
        context.clearRect(0, 0, 1, 1)
        context.fillStyle = color
        context.fillRect(0, 0, 1, 1)
        return [...context.getImageData(0, 0, 1, 1).data]
      }
      function luminance(channels: number[]) {
        const linear = channels.slice(0, 3).map(channel => {
          const value = channel / 255
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
        })
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
      }
      return options.map(option => {
        const style = getComputedStyle(option)
        const background = rgba(style.backgroundColor)
        const foreground = rgba(style.color)
        const light = Math.max(luminance(background), luminance(foreground))
        const dark = Math.min(luminance(background), luminance(foreground))
        return { label: option.textContent, backgroundAlpha: background[3], contrast: (light + 0.05) / (dark + 0.05) }
      })
    })
    expect(optionPaints.length).toBeGreaterThan(0)
    for (const option of optionPaints) {
      expect(option.backgroundAlpha, `${option.label}: opaque popup background`).toBe(255)
      expect(option.contrast, `${option.label}: readable popup text`).toBeGreaterThanOrEqual(4.5)
    }

    await view.selectOption('critical')
    await expect(page).toHaveURL(/severity=critical/)

  })
}

test('Security view selection supports the keyboard without nested tabs', async ({ page }) => {
  // The view switch is a segmented group of toggle buttons: arrow keys move
  // focus between views and Enter or Space selects one, with no tablist
  // nested under the band's workspace tabs.
  await page.goto('/admin/security')
  const view = page.getByRole('group', { name: /情报视图|Intelligence view/ })
  await view.locator('[data-view="overview"]').focus()
  await page.keyboard.press('ArrowRight')
  await expect(view.locator('[data-view="vulnerabilities"]')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(view.locator('[data-view="vulnerabilities"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(page).toHaveURL(/tab=vulnerabilities/)
  await expect(page.getByRole('tablist')).toHaveCount(0)
})

test('the selected settings tab keeps its look under the pointer', async ({ page }) => {
  // Reduced motion makes each hover state immediate, so the idle tab's
  // return to rest shows the pointer has moved on before the reading.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin/settings')
  const tabs = page.getByRole('tablist').getByRole('tab')
  const [selected, idle] = [tabs.first(), tabs.nth(1)]
  await expect(selected).toHaveAttribute('aria-selected', 'true')
  const look = (tab: typeof selected) => tab.evaluate(element => {
    const style = getComputedStyle(element)
    return `${style.backgroundColor} ${style.color} ${style.fontWeight}`
  })
  await page.mouse.move(1, 1)
  const [selectedRest, idleRest] = [await look(selected), await look(idle)]

  await idle.hover()
  await expect.poll(() => look(idle)).not.toBe(idleRest)
  await selected.hover()
  await expect.poll(() => look(idle)).toBe(idleRest)
  expect(await look(selected)).toBe(selectedRest)
})
