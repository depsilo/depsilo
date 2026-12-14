import AxeBuilder from '@axe-core/playwright'
import { expect, setUiPreferences, test } from './fixtures/admin-api'

test('metric explanations open by keyboard and return focus after Escape', async ({ page }) => {
  await page.goto('/admin')
  const trigger = page.getByRole('button', { name: /查看节省口径$/ })
  await trigger.focus()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('Enter')

  // The "traffic saved" tile carries the savings basis; its explanation must
  // say that upstream reads, background ones included, are netted out and
  // that the figure is not a traffic bill.
  const explanation = page.getByRole('dialog', { name: '节省流量', exact: true })
  await expect(explanation).toBeVisible()
  await expect(explanation).toContainText('减去')
  await expect(explanation).toContainText('后台')
  await expect(explanation).toContainText('不等同于外网流量账单')
  await page.keyboard.press('Escape')
  await expect(explanation).toBeHidden()
  await expect(trigger).toBeFocused()

  await page.keyboard.press('Space')
  await expect(explanation).toBeVisible()
  await explanation.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(explanation).toBeHidden()
  await expect(trigger).toBeFocused()
})

test('switching metric explanations keeps one popup and outside click dismisses it', async ({ page }) => {
  await page.goto('/admin')
  // Open the origin tile's notes first; a popover opened from one tile may
  // cover a neighbouring tile, so the second label must still be reachable.
  await page.getByRole('button', { name: /查看回源总量口径$/ }).click()
  await expect(page.getByRole('dialog', { name: '回源流量', exact: true })).toBeVisible()

  await page.getByRole('button', { name: /查看响应耗时口径$/ }).click()
  const explanation = page.getByRole('dialog', { name: '回源耗时', exact: true })
  await expect(explanation).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(explanation).toContainText('响应传输')
  // Each average names the request samples behind it (fixture: 1,104 hits, 96 origin).
  await expect(explanation).toContainText('1,104 个样本')
  await expect(explanation).toContainText('96 个样本')

  await page.getByRole('heading', { name: '总览', exact: true }).click()
  await expect(explanation).toBeHidden()
})

test.describe('touch metric explanations', () => {
  test.use({ viewport: { width: 320, height: 900 }, hasTouch: true })

  test('a tapped explanation stays readable within a narrow viewport and has a reachable close action', async ({ page }) => {
    await page.goto('/admin')
    const trigger = page.getByRole('button', { name: /查看缓存空间口径$/ })
    // The label button is the definition trigger (R-KPI-7): 18px tall in the
    // tile row, it reaches a 40px target on a coarse pointer and a phone width
    // through its hit area, without moving the row.
    await expect.poll(async () => (await trigger.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(40)
    await expect.poll(() => trigger.evaluate((element) => {
      const box = element.getBoundingClientRect()
      const x = box.left + box.width / 2
      const centre = box.top + box.height / 2
      const hits = (y: number) => document.elementFromPoint(x, y)?.closest('.kpi-label') === element
      return hits(centre - 19.5) && hits(centre + 19.5)
    })).toBe(true)
    await trigger.tap()
    const explanation = page.getByRole('dialog', { name: '缓存占用', exact: true })
    await expect(explanation).toBeVisible()
    await expect(explanation).toContainText('配额')

    await expect.poll(async () => {
      const box = await explanation.boundingBox()
      return Boolean(box && box.x >= 8 && box.x + box.width <= 312 && box.y >= 0 && box.y + box.height <= 900)
    }).toBe(true)
    const body = page.locator('[data-dashboard-metric-help]')
    expect(await body.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(14)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

    const close = explanation.getByRole('button', { name: '关闭', exact: true })
    await expect.poll(async () => (await close.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(40)
    await expect.poll(async () => (await close.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(40)
    await close.tap()
    await expect(explanation).toBeHidden()
    await expect(trigger).toBeFocused()
  })
})

test('English metric labels and light-theme explanations remain legible', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/admin')
  const trigger = page.getByRole('button', { name: /View savings measurement basis$/ })
  await expect(trigger).toHaveText('Saved')
  // Every tile label is its definition trigger (R-KPI-7); measure the label
  // text itself: at desktop width no English tile label may be cut off.
  const labels = page.locator('[data-dashboard-kpis] [data-dashboard-metric] [aria-haspopup="dialog"] > span')
  await expect(labels).toHaveCount(8)
  expect(await labels.evaluateAll(elements => elements.filter(element => element.scrollWidth > element.clientWidth).map(element => element.textContent))).toEqual([])
  await trigger.click()

  const explanation = page.getByRole('dialog', { name: 'Traffic saved', exact: true })
  await expect(explanation).toBeVisible()
  await expect(explanation).toContainText('upstream traffic the cache actually avoided')
  const body = page.locator('[data-dashboard-metric-help]')
  expect(await body.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(14)
  const accessibility = await new AxeBuilder({ page }).include('[data-dashboard-metric-help]').withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(accessibility.violations).toEqual([])
  await explanation.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(explanation).toBeHidden()
})
