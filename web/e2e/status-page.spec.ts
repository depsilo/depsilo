import type { Page } from '@playwright/test'
import { expect, mockAdminApi, setUiPreferences, test, type JsonValue } from './fixtures/admin-api'

// The Status page (/monitor): the KPI band, the dense upstream table with
// its 24-hour heartbeat, search and the problems-only filter, all from the
// anonymous stats and latency-series reads.

const emptyStats = {
  service: { status: 'healthy' },
  week: { total_requests: 0, hit_count: 0, hit_rate: 0, bytes_saved: 0 },
  upstreams: [],
}

const tieredStats = {
  service: { status: 'degraded' },
  week: { total_requests: 30, hit_count: 20, hit_rate: 2 / 3, bytes_saved: 2048 },
  upstreams: [
    { id: 1, name: 'fast mirror', adapter: 'pypi', url: 'https://fast.example', healthy: true, avg_latency_ms: 42, success_rate: 1 },
    { id: 2, name: 'slow mirror', adapter: 'pypi', url: 'https://slow.example', healthy: true, avg_latency_ms: 1200, success_rate: 0.98 },
    { id: 3, name: 'down mirror', adapter: 'pypi', url: 'https://down.example', healthy: false, avg_latency_ms: 20, success_rate: 0 },
  ],
}

const kpi = (page: Page, tile: string) => page.locator(`[data-status-kpis] [data-tile="${tile}"]`)
const rows = (page: Page) => page.locator('[data-upstream-row]')
const liveRegion = (page: Page) => page.locator('p[role="status"][aria-live="polite"]')

test.describe('signed out', () => {
  test.use({ initialToken: null })

  test('the page reuses the bar\'s stats poll instead of starting a second one', async ({ page }) => {
    let statsRequests = 0
    await page.clock.install()
    await mockAdminApi(page, { 'GET /api/v1/stats': () => { statsRequests += 1; return emptyStats } })

    await page.goto('/monitor')
    await expect(page.locator('[data-status-upstreams]')).toContainText('暂无上游源')
    await page.waitForLoadState('networkidle')
    expect(statsRequests).toBe(1)

    await page.clock.runFor(30_000)
    await expect.poll(() => statsRequests).toBe(2)
  })

  test('an anonymous visit reads only the public stats and the latency history', async ({ page }) => {
    const privateRequests: string[] = []
    let latencyRequests = 0
    page.on('request', request => {
      const { pathname } = new URL(request.url())
      if (/^\/api\/v1\/(?:admin\/|auth\/me|now|packages|events)/.test(pathname)) privateRequests.push(pathname)
    })
    await mockAdminApi(page, {
      'GET /api/v1/stats': { ...emptyStats, upstreams: [{ id: 101, name: 'public mirror', adapter: 'npm', url: 'https://registry.example', healthy: true, avg_latency_ms: 42, success_rate: 1 }] },
      'GET /api/v1/latency-series': () => { latencyRequests += 1; return {} },
    })

    await page.goto('/monitor')
    await expect(rows(page)).toContainText('public mirror')
    await expect.poll(() => latencyRequests).toBe(1)
    await page.waitForLoadState('networkidle')
    expect(privateRequests).toEqual([])
  })

  test('loading, a failed first read with retry, and a successful empty answer stay distinct', { tag: '@smoke' }, async ({ page }) => {
    let latencyRequests = 0
    let releaseStats!: (value: JsonValue) => void
    const pendingStats = new Promise<JsonValue>(resolve => { releaseStats = resolve })
    await mockAdminApi(page, {
      'GET /api/v1/stats': () => pendingStats,
      'GET /api/v1/latency-series': () => { latencyRequests += 1; return {} },
    })

    await page.goto('/monitor')
    const upstreams = page.locator('[data-status-upstreams]')
    await expect(upstreams).toHaveAttribute('aria-busy', 'true')
    await expect(upstreams).toContainText('正在加载上游健康状态')
    await expect(page.locator('[data-status-kpis]')).toHaveAttribute('aria-busy', 'true')
    await expect(upstreams).not.toContainText('暂无上游源')
    // Before the first answer the filter counts nothing (not "0") and is inert.
    await expect(page.locator('[data-status-filter] .st-count')).toHaveCount(0)
    for (const option of await page.locator('[data-status-filter]').all()) await expect(option).toBeDisabled()

    releaseStats(emptyStats)
    await expect(upstreams).not.toHaveAttribute('aria-busy', 'true')
    await expect(upstreams).toContainText('暂无上游源')
    await expect(upstreams).toContainText('当前服务尚未配置可公开查看的上游镜像')
    // Signed out, the empty state says what is missing without a management link.
    await expect(upstreams.getByRole('link')).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    // No upstream, no history to read.
    expect(latencyRequests).toBe(0)

    let statsAvailable = false
    await mockAdminApi(page, {
      'GET /api/v1/stats': () => statsAvailable ? emptyStats : { status: 503, body: { message: 'unavailable' } },
    })
    await page.reload()
    const failure = upstreams.getByRole('alert')
    await expect(failure).toContainText('无法加载上游健康状态')
    // No figure is known: the band is one untoned tile that says so, with no
    // figure (never a false all-clear 0); the last hour is a quiet line, and
    // the table's retry is the page's only one. The filter counts nothing, and
    // the bar's version is unavailable, not loading.
    const kpis = page.locator('[data-status-kpis]')
    await expect(kpis.locator('[data-tile]')).toHaveCount(1)
    await expect(kpi(page, 'unavailable').locator('.pk-value')).toHaveText('暂时无法读取')
    await expect(kpi(page, 'unavailable')).not.toHaveAttribute('data-tone')
    await expect(kpis).not.toContainText(/\d/)
    await expect(page.locator('[data-status-last-hour-unavailable]')).toHaveText('暂时无法读取')
    await expect(page.getByRole('button', { name: '重试' })).toHaveCount(1)
    await expect(page.locator('[data-status-filter] .st-count')).toHaveCount(0)
    for (const option of await page.locator('[data-status-filter]').all()) await expect(option).toBeDisabled()
    const version = page.locator('[data-admin-topbar] [data-admin-version]')
    await expect(version).toHaveText('—')
    await expect(version).not.toHaveAttribute('aria-busy', 'true')
    statsAvailable = true
    await failure.getByRole('button', { name: '重试' }).click()
    await expect(upstreams).toContainText('暂无上游源')
  })

  test('the KPI band counts every tier and the table names each upstream\'s state', async ({ page }) => {
    let latencyRequests = 0
    await setUiPreferences(page, 'light', 'en')
    await mockAdminApi(page, {
      'GET /api/v1/stats': tieredStats,
      'GET /api/v1/latency-series': () => { latencyRequests += 1; return {} },
    })
    await page.goto('/monitor')

    await expect(page.getByRole('heading', { level: 1, name: 'Status' })).toBeVisible()
    // The Status tab's mark answers "is Depsilo serving?": a degraded mirror does not take it down.
    const serviceMark = page.locator('[data-admin-nav-group="status"] [data-status-mark]')
    await expect(serviceMark).toHaveAttribute('data-status-mark', 'ok')
    await expect(serviceMark).toHaveAccessibleName('Service online')

    await expect(kpi(page, 'total')).toContainText('3')
    await expect(kpi(page, 'healthy')).toContainText('1')
    await expect(kpi(page, 'degraded')).toContainText('1')
    await expect(kpi(page, 'degraded')).toHaveAttribute('data-tone', 'warning')
    await expect(kpi(page, 'failed')).toContainText('1')
    await expect(kpi(page, 'hit-rate')).toContainText('66.7%')
    await expect(kpi(page, 'saved')).not.toContainText('—')

    for (const [status, name, word] of [['healthy', 'fast mirror', 'healthy'], ['degraded', 'slow mirror', 'degraded'], ['failed', 'down mirror', 'failed']]) {
      const row = page.locator(`[data-upstream-row][data-upstream-status="${status}"]`)
      await expect(row).toContainText(name)
      await expect(row).toContainText(word)
      // Status is never colour alone: each row carries the shape mark and the word.
      await expect(row.locator('[data-status-mark]')).toHaveCount(1)
    }
    // A failed upstream's average is the time its failures took, not a response time.
    await expect(page.locator('[data-upstream-row][data-upstream-status="failed"] .st-latency')).toHaveText('—')
    await expect(page.locator('[data-upstream-group="pypi"]')).toContainText('1/3 healthy')
    await expect(page.getByRole('table', { name: 'Upstream health' }).getByRole('columnheader', { name: 'Last 24 h' })).toBeVisible()
    await expect(page.locator('[data-upstream-heartbeat][aria-label="Latency history for fast mirror"]')).toBeVisible()
    await expect.poll(() => latencyRequests).toBe(1)
  })
})

test.describe('signed out, reading the table', () => {
  test.use({ initialToken: null })

  test.beforeEach(async ({ page }) => {
    await setUiPreferences(page, 'light', 'en')
  })

  test('search narrows the table, announces the result, and clears with Escape or the clear button', async ({ page }) => {
    await mockAdminApi(page, { 'GET /api/v1/stats': tieredStats, 'GET /api/v1/latency-series': {} })
    await page.goto('/monitor')
    await expect(rows(page)).toHaveCount(3)

    const search = page.getByRole('textbox', { name: 'Search upstreams' })
    // "/" reaches the search from anywhere on the page.
    await page.locator('body').press('/')
    await expect(search).toBeFocused()
    await search.fill('missing')
    await expect(page.locator('[data-slot="empty"]').getByText('No upstreams match "missing"', { exact: true })).toBeVisible()
    await expect(page.getByText('Try an ecosystem, mirror name, or host.')).toBeVisible()
    await expect(liveRegion(page)).toHaveText('No upstreams match "missing"')

    await page.getByRole('button', { name: 'Clear upstream search' }).click()
    await expect(rows(page)).toHaveCount(3)

    await search.fill('slow')
    await expect(rows(page)).toHaveCount(1)
    await expect(liveRegion(page)).toHaveText('Matching upstreams: 1')
    await search.press('Escape')
    await expect(search).toHaveValue('')
    await expect(rows(page)).toHaveCount(3)
  })

  test('the filter reduces the table to the upstreams that need attention', async ({ page }) => {
    await mockAdminApi(page, {
      'GET /api/v1/stats': {
        ...tieredStats,
        upstreams: tieredStats.upstreams.map((upstream, index) => index ? { ...upstream, adapter: 'npm' } : upstream),
      },
      'GET /api/v1/latency-series': {},
    })
    await page.goto('/monitor')
    await expect(rows(page)).toHaveCount(3)

    const filter = page.getByRole('group', { name: 'Upstreams shown' })
    const all = filter.getByRole('button', { name: /^All/ })
    const problems = filter.getByRole('button', { name: /^Only issues/ })
    await expect(all).toHaveAttribute('aria-pressed', 'true')
    await expect(problems).toHaveAttribute('aria-pressed', 'false')
    await expect(problems).toContainText('2')

    await problems.click()
    await expect(problems).toHaveAttribute('aria-pressed', 'true')
    await expect(rows(page)).toHaveCount(2)
    await expect(rows(page).filter({ hasText: 'fast mirror' })).toHaveCount(0)
    // The healthy pypi group drops out entirely.
    await expect(page.locator('[data-upstream-group="pypi"]')).toHaveCount(0)
    await expect(liveRegion(page)).toHaveText('Showing the 2 upstreams that need attention')

    await all.click()
    await expect(rows(page)).toHaveCount(3)
  })

  test('with nothing to fix, the problems filter is unavailable', async ({ page }) => {
    await mockAdminApi(page, {
      'GET /api/v1/stats': { ...tieredStats, service: { status: 'healthy' }, upstreams: [tieredStats.upstreams[0]] },
      'GET /api/v1/latency-series': {},
    })
    await page.goto('/monitor')
    await expect(rows(page)).toHaveCount(1)
    const problems = page.getByRole('group', { name: 'Upstreams shown' }).getByRole('button', { name: /^Only issues/ })
    await expect(problems).toBeDisabled()
  })

  test('an upstream nothing has measured reads as not yet observed, not healthy', async ({ page }) => {
    await mockAdminApi(page, {
      'GET /api/v1/stats': {
        service: { status: 'healthy', offline: false },
        week: { total_requests: 0, hit_count: 0, hit_rate: 0, bytes_saved: 0 },
        upstreams: [
          { id: 1, name: 'probed mirror', adapter: 'pypi', url: 'https://probed.example', healthy: true, avg_latency_ms: 42, success_rate: 1, has_observations: true },
          { id: 2, name: 'new mirror', adapter: 'pypi', url: 'https://new.example', healthy: true, avg_latency_ms: 0, success_rate: 1, has_observations: false },
        ],
      },
    })
    await page.goto('/monitor')

    await expect(page.locator('[data-upstream-row][data-upstream-status="healthy"]')).toContainText('probed mirror')
    const unobserved = page.locator('[data-upstream-row][data-upstream-status="unknown"]')
    await expect(unobserved).toContainText('new mirror')
    await expect(unobserved).toContainText('Not yet observed')
    await expect(unobserved).not.toContainText('0 ms')
    await expect(page.locator('[data-upstream-group="pypi"]')).toContainText('1/2 healthy')
    await expect(kpi(page, 'total')).toContainText('1 not yet observed')
  })

  test('at 1280px the table fits its panel, so the role chip is never cut', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await setUiPreferences(page, 'light', 'zh')
    await mockAdminApi(page, {
      'GET /api/v1/stats': {
        service: { status: 'healthy', offline: false },
        week: { total_requests: 0, hit_count: 0, hit_rate: 0, bytes_saved: 0 },
        upstreams: [
          { id: 1, name: 'aliyun', adapter: 'pypi', url: 'https://mirrors.aliyun.com/pypi/simple', healthy: true, avg_latency_ms: 90, success_rate: 1, has_observations: true, in_use: true },
          { id: 2, name: 'official', adapter: 'pypi', url: 'https://pypi.org/simple', healthy: true, avg_latency_ms: 300, success_rate: 1, has_observations: true, in_use: false },
        ],
      },
    })
    await page.goto('/monitor')
    const chip = page.locator('[data-upstream-role="in_use"]')
    await expect(chip).toHaveText('使用中')
    const [chipBox, panelBox] = [await chip.boundingBox(), await page.locator('[data-status-upstreams]').boundingBox()]
    expect(chipBox && panelBox && chipBox.x + chipBox.width <= panelBox.x + panelBox.width).toBe(true)
    // Every row fits its panel: nothing scrolls inside a row.
    const overflow = await page.locator('[data-upstream-row]').evaluateAll(nodes => nodes.map(node => node.scrollWidth - node.clientWidth))
    expect(overflow.every(value => value <= 0)).toBe(true)
  })

  test('the table marks the upstream in use and the standby beside it', async ({ page }) => {
    await mockAdminApi(page, {
      'GET /api/v1/stats': {
        service: { status: 'healthy', offline: false },
        week: { total_requests: 0, hit_count: 0, hit_rate: 0, bytes_saved: 0 },
        upstreams: [
          { id: 1, name: 'goproxy-cn', adapter: 'go', url: 'https://goproxy.cn', healthy: true, avg_latency_ms: 90, success_rate: 1, has_observations: true, in_use: true },
          { id: 2, name: 'official', adapter: 'go', url: 'https://proxy.golang.org', healthy: false, avg_latency_ms: 0, success_rate: 0, has_observations: true, in_use: false },
        ],
      },
    })
    await page.goto('/monitor')

    const inUse = page.locator('[data-upstream-row][data-upstream-in-use="true"]')
    await expect(inUse).toContainText('goproxy-cn')
    await expect(inUse.locator('[data-upstream-role="in_use"]')).toHaveText('In use')
    const standby = page.locator('[data-upstream-row][data-upstream-in-use="false"]')
    await expect(standby).toContainText('official')
    await expect(standby.locator('[data-upstream-role="standby"]')).toHaveText('Standby')
    // A failing standby is a problem, but not one that stops requests.
    await expect(kpi(page, 'failed')).toHaveAttribute('data-tone', 'warning')
    await expect(kpi(page, 'failed')).toContainText('In use 0 · standby 1')
  })
})

test.describe('signed out, the heartbeat', () => {
  test.use({ initialToken: null })

  const series = (values: Array<number | false>) => values.map((value, index) => ({
    time: new Date(Date.UTC(2026, 6, 28, 8, index * 30)).toISOString(),
    latency_ms: value === false ? 0 : value,
    healthy: value !== false,
    requests: 1,
  }))
  const oneMirror = (name: string) => ({
    service: { status: 'healthy' },
    week: {},
    upstreams: [{ id: 101, name, adapter: 'pypi', url: 'https://pypi.example', healthy: true, avg_latency_ms: 180, success_rate: 0.7 }],
  })

  test('latency is column height and a failed probe the tallest column', async ({ page }) => {
    await setUiPreferences(page, 'light', 'en')
    await mockAdminApi(page, {
      'GET /api/v1/stats': oneMirror('flapping mirror'),
      'GET /api/v1/latency-series': { '101': series([80, 90, false, 140, 900, false, 160, 120]) },
    })
    await page.goto('/monitor')
    await expect(rows(page)).toContainText('flapping mirror')

    const columns = await page.locator('[data-upstream-heartbeat] [data-heartbeat-beat]').evaluateAll(beats => beats.map(beat => ({
      state: beat.getAttribute('data-heartbeat-state'),
      height: Number(beat.getAttribute('data-heartbeat-height')),
    })))
    const answered = columns.filter(column => column.state === 'ok' || column.state === 'slow')
    const failed = columns.filter(column => column.state === 'down')
    expect(answered.length).toBe(6)
    expect(failed.length).toBe(2)
    // "Down" is a shape, not only a colour, and a faster probe never draws a taller column.
    expect(Math.max(...answered.map(column => column.height))).toBeLessThan(Math.min(...failed.map(column => column.height)))
    expect(answered[0].height).toBeLessThan(answered[answered.length - 1].height)
    // A slot with no sample stays empty so it can never read as a fast answer.
    expect(columns.filter(column => column.state === 'none').every(column => column.height === 0)).toBe(true)
  })

  test('the detail works with keyboard and tap at 320px without widening the page', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
    await setUiPreferences(page, 'light', 'en')
    await mockAdminApi(page, {
      'GET /api/v1/stats': oneMirror('PyPI primary'),
      'GET /api/v1/latency-series': { '101': series([101, 202, 303]) },
    })
    await page.goto('/monitor')

    const heartbeat = page.locator('[data-upstream-heartbeat]')
    await expect(heartbeat).toHaveAttribute('tabindex', '0')
    await heartbeat.focus()
    const detail = heartbeat.locator('[data-heartbeat-detail]')
    await expect(detail).toBeVisible()
    await expect(detail).toContainText('303ms')
    await heartbeat.press('Home')
    await expect(detail).toContainText('101ms')
    await heartbeat.press('ArrowRight')
    await expect(detail).toContainText('202ms')
    await heartbeat.press('Escape')
    await expect(detail).toBeHidden()

    await heartbeat.locator('[data-heartbeat-beat]').last().click()
    await expect(detail).toBeVisible()
    await expect(detail).toContainText('303ms')
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  })
})

test('signed in, an instance without upstreams links to their configuration', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  await mockAdminApi(page, { 'GET /api/v1/stats': emptyStats })
  await page.goto('/monitor')

  const upstreams = page.locator('[data-status-upstreams]')
  await expect(upstreams).toContainText('No upstreams')
  await upstreams.getByRole('link', { name: 'Configure upstreams' }).click()
  await expect(page).toHaveURL(/\/admin\/upstreams$/)
})
