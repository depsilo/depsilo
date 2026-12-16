import { mkdir } from 'node:fs/promises'
import type { Locator, Page, Request } from '@playwright/test'
import type { DashboardPeriod, DashboardResponse, DashboardTrendPoint, NowResponse, RuntimeResponse } from '../src/lib/adminApi.types'
import { adminApiDefaults, expect, mockAdminApi, setUiPreferences, test } from './fixtures/admin-api'

const emptyPeriod: DashboardPeriod = {
  total_requests: 0,
  hit_count: 0,
  miss_count: 0,
  hit_requests: 0,
  miss_requests: 0,
  hit_rate: 0,
  bytes_served: 0,
  hit_bytes: 0,
  miss_bytes: 0,
  avg_latency_ms: 0,
  avg_hit_latency_ms: 0,
  avg_miss_latency_ms: 0,
  time_saved_ms: 0,
  upstream_requests: 0,
  upstream_bytes: 0,
  background_upstream_requests: 0,
  background_upstream_bytes: 0,
  saved_bytes: 0,
  errors: 0,
}

const unmeasuredNow: NowResponse = {
  status: 'healthy',
  uptime_seconds: 120,
  now_unix: 1786032000,
  version: 'dev',
  rate: {
    requests_per_min: 0,
    has_data: false,
    measured: false,
    window_seconds: 60,
    service_requests_per_sec: 0,
    service_bytes_per_sec: 0,
    origin_requests_per_sec: 0,
    origin_bytes_per_sec: 0,
  },
  upstreams: { healthy: 0, total: 0 },
  sparkline: [],
}

const unsupportedRuntime: RuntimeResponse = {
  sampled_at: '2026-10-06T10:00:00Z',
  interval_seconds: 5,
  process: {
    cpu: { supported: false, reason: 'cpu sampling is not available on this platform' },
    memory: { supported: false, reason: 'memory sampling is not available on this platform' },
  },
  go_runtime: { heap_alloc_bytes: 1_048_576, sys_bytes: 4_194_304 },
  cache: {
    storage_type: 's3',
    storage_path: 's3://depsilo-cache',
    logical_bytes: 3_221_225_472,
    entries: 12,
    packages: 4,
    quota_bytes: 0,
    physical_bytes: null,
    physical_known: false,
  },
  disk: { supported: false, reason: 'object storage has no local disk usage' },
  host: { hostname: 'fixture-host' },
}

const populatedDashboard = adminApiDefaults['GET /api/v1/admin/dashboard'] as DashboardResponse
const sampledRuntime = adminApiDefaults['GET /api/v1/admin/runtime'] as RuntimeResponse
const emptyDashboard: DashboardResponse = {
  ...populatedDashboard,
  window: emptyPeriod,
  prev: emptyPeriod,
  last_24h: emptyPeriod,
  prev_24h: emptyPeriod,
  cache_usage_percent: 0,
}
const emptyRuntime: RuntimeResponse = {
  ...sampledRuntime,
  cache: { ...sampledRuntime.cache, logical_bytes: 0, entries: 0, packages: 0, quota_bytes: 0 },
}
/** The composition of an empty cache (GET /admin/cache/distribution). */
const emptyDistribution = { total_size: 0, max_size: 21474836480, usage_percent: 0, lru_threshold_percent: 90, by_type: [], top_packages: [] }
const measuredIdle: NowResponse = {
  ...unmeasuredNow,
  rate: { ...unmeasuredNow.rate, measured: true },
}
const populatedPoints: DashboardTrendPoint[] = [8, 12, 6, 19, 30, 15, 28].map((requests, index) => ({
  bucket: 1789948800 + index * 86400,
  requests,
  hits: requests - 2,
  misses: 2,
  hit_rate: (requests - 2) / requests,
  bytes_served: requests * 2_097_152,
  bytes_hit: (requests - 2) * 2_097_152,
  bytes_miss: 4_194_304,
  upstream_requests: 3,
  upstream_bytes: 4_300_000,
  sum_latency_ms: requests * 42,
  avg_latency_ms: 42,
  errors: 0,
}))

/**
 * A tile's value as the operator sees it ("637 MB", "92.0%"); a dash keeps
 * its reason for screen readers, so read only the visible dash. Returns null
 * while the tile is still a skeleton.
 */
function tileValue(tile: Locator) {
  return tile.locator('[data-tile-value]').evaluateAll(elements => {
    const element = elements[0]
    if (!element) return null
    const visible = element.querySelector('[aria-hidden="true"]') ?? element
    return (visible.textContent ?? '').replace(/\s+/g, ' ').trim()
  })
}

async function expectTileValue(tile: Locator, expected: string) {
  await expect.poll(() => tileValue(tile)).toBe(expected)
}

/**
 * `kpis`: whether the scenario shows the KPI band. With no request evidence
 * the connection guide replaces it (R-STATE-2, OWNER Q4), so the band must be
 * absent there and present everywhere else; neither case passes silently.
 */
async function reviewViewport(page: Page, scenario: string, width: number, height: number, { kpis }: { kpis: boolean }) {
  await page.setViewportSize({ width, height })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  await expect(page.locator('[data-dashboard-storage]')).toBeVisible()
  const cache = page.locator('[data-dashboard-kpis] [data-tile="cache-usage"]')
  if (!kpis) {
    await expect(page.locator('[data-dashboard-kpis]')).toHaveCount(0)
  } else {
    await expect(cache).toHaveCount(1)
    // Every tile is 96px at every width and its label stays whole on one
    // line rather than collapsing into "缓存…" (R-KPI-2, R-TEST-5).
    const label = cache.locator('.kpi-label > span')
    const labelGeometry = await label.evaluate(element => ({
      height: element.getBoundingClientRect().height,
      clipped: element.scrollWidth > element.clientWidth + 1,
    }))
    expect(labelGeometry.height).toBeLessThanOrEqual(18.5)
    expect(labelGeometry.clipped).toBe(false)
    expect(Math.round((await cache.boundingBox())!.height)).toBe(96)
  }
  // Phone widths get 40px targets even under a fine pointer (WCAG 2.5.5 is
  // the bar the Overview holds itself to on touch-sized layouts): the status
  // capsule and the range buttons.
  if (width < 700) {
    for (const control of [page.locator('[data-dashboard-status]'), page.getByRole('group', { name: '统计周期' }).getByRole('button').first()]) {
      await expect.poll(async () => Math.round((await control.boundingBox())!.height)).toBeGreaterThanOrEqual(40)
    }
  }
  if (process.env.DASHBOARD_REVIEW_SCREENSHOTS === '1') {
    const directory = process.env.DASHBOARD_REVIEW_DIR ?? 'test-results/dashboard-review'
    await mkdir(directory, { recursive: true })
    await page.screenshot({ path: `${directory}/${scenario}-${width}x${height}-mock.png`, fullPage: true })
  }
}

// Fresh (R-STATE-2, OWNER Q4): with no request evidence the connection guide
// replaces the KPI band and Traffic; nothing below claims a measured figure.
test('Overview with no usage evidence offers a real connection flow without inventing first use', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/now': measuredIdle,
    'GET /api/v1/admin/dashboard': emptyDashboard,
    'GET /api/v1/admin/runtime': emptyRuntime,
    'GET /api/v1/admin/cache/distribution': emptyDistribution,
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')

  const onboarding = page.locator('[data-dashboard-onboarding]')
  await expect(onboarding.getByRole('heading')).toHaveText('当前暂无请求')
  await expect(onboarding).not.toContainText('历史记录不完整，无法确认是否首次使用')
  // The steps state their progress in words, the first one is next.
  await expect(onboarding.locator('.ov-step')).toHaveCount(3)
  await expect(onboarding.locator('.ov-step[data-next]')).toHaveCount(1)
  await expect(onboarding.locator('.ov-step').first()).toContainText('未完成')
  await expect(page.locator('[data-dashboard-status]')).toHaveText('服务正常')
  const connect = onboarding.getByRole('link', { name: '接入客户端', exact: true })
  await expect(connect).toHaveAttribute('href', '/?verify=1')
  await expect(onboarding.getByRole('link', { name: '查看接入文档', exact: true })).toHaveAttribute('href', '/')
  expect((await connect.boundingBox())!.y).toBeLessThan(900)

  // B3 replaces B4 and B5; the fleet spans the row and B8 still reports.
  await expect(page.locator('[data-dashboard-kpis]')).toHaveCount(0)
  await expect(page.locator('[data-dashboard-trends]')).toHaveCount(0)
  await expect(page.locator('[data-dashboard-recent-requests]')).toHaveCount(0)
  await expect(page.locator('[data-dashboard-origin-upstreams], [data-dashboard-packages], [data-dashboard-ecosystems]')).toHaveCount(0)
  await expect(page.locator('[data-ov-slot="fleet"]')).toHaveAttribute('data-ov-alone', 'true')
  // The composition has no rows: a measured empty cache, without inventory counts beside it.
  const storage = page.locator('[data-dashboard-storage]')
  await expect(storage.locator('[data-storage-empty]')).toHaveText('尚无缓存内容')
  await expect(storage.locator('[data-cache-inventory]')).toHaveCount(0)
  await expect(storage).not.toContainText('—')
  await expect(page.locator('main')).not.toContainText('n=0')

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1920, height: 1080 }, { width: 390, height: 844 }, { width: 320, height: 800 }]) {
    await reviewViewport(page, 'initialization-dark', viewport.width, viewport.height, { kpis: false })
  }
  await connect.click()
  // Connecting a client is Quick Start's last step: the pip guide with its check open.
  await expect(page).toHaveURL(/\/\?verify=1$/)
  await expect(page.locator('[data-quickstart-pane="python"] [data-manager="pip"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-quickstart-verify]')).toHaveAttribute('open', '')
  await expect(page.locator('[data-verify-command]')).toContainText('python3 -m pip download')
})

test('Overview first-use guidance follows durable history and never regresses after a recorded success', async ({ page }) => {
  let usage: DashboardResponse['usage'] = { state: 'never-used', first_successful_request_at: null }
  let unavailable = false
  let requestWindow = emptyPeriod
  let now = measuredIdle
  await mockAdminApi(page, {
    'GET /api/v1/now': () => now,
    'GET /api/v1/admin/runtime': emptyRuntime,
    'GET /api/v1/admin/dashboard': () => unavailable
      ? { status: 500, body: { code: 'FAILED', message: 'usage history unavailable' } }
      : ({ ...emptyDashboard, window: requestWindow, usage }),
  })
  await page.goto('/admin')
  const guide = page.locator('[data-dashboard-onboarding]')
  await expect(guide.getByRole('heading')).toHaveText('等待首次依赖下载')
  await expect(guide.getByRole('link', { name: '接入客户端', exact: true })).toHaveAttribute('href', '/?verify=1')
  await expect(guide).not.toContainText('历史记录不完整，无法确认是否首次使用')
  await reviewViewport(page, 'first-use-dark', 1440, 900, { kpis: false })
  await reviewViewport(page, 'first-use-dark', 390, 844, { kpis: false })
  await page.setViewportSize({ width: 1440, height: 900 })

  unavailable = true
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(page.getByText(/30 天最新刷新失败/)).toBeVisible()
  await expect(guide).toHaveCount(0)

  // A legacy instance with unknown lifetime coverage still needs neutral copy.
  unavailable = false
  usage = { state: 'unknown', first_successful_request_at: null }
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(guide.getByRole('heading')).toHaveText('当前暂无请求')
  await expect(guide).not.toContainText('历史记录不完整，无法确认是否首次使用')

  // Successful metadata requests and latest-activity records are not completed
  // artifact downloads. Complete lifecycle evidence keeps the download guide,
  // which still stands in for the KPI band and Traffic (R-STATE-2).
  usage = { state: 'never-used', first_successful_request_at: null }
  requestWindow = {
    ...emptyPeriod,
    total_requests: 2, miss_count: 2, miss_requests: 2,
    bytes_served: 1024, miss_bytes: 1024, avg_latency_ms: 25, avg_miss_latency_ms: 25,
    upstream_requests: 2, upstream_bytes: 1024,
  }
  now = { ...measuredIdle, last_activity: { seconds_ago: 1, adapter_type: 'npm', hit: false, package_name: 'react' } }
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(page.getByRole('button', { name: '刷新', exact: true })).not.toHaveAttribute('aria-busy', 'true')
  await expect(guide.getByRole('heading')).toHaveText('等待首次依赖下载')
  await expect(page.locator('[data-dashboard-kpis]')).toHaveCount(0)

  // Retention can remove every visible request while the durable usage marker
  // still proves success; no current-period metric is needed to recover it.
  usage = { state: 'used', first_successful_request_at: '2026-09-01T00:00:00Z' }
  requestWindow = emptyPeriod
  now = measuredIdle
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(guide).toHaveCount(0)
  await expect(page.locator('[data-dashboard-empty-period]')).toContainText('这段时间没有请求。')

  usage = { state: 'never-used', first_successful_request_at: null }
  const staleResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/admin/dashboard')
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await staleResponse
  await expect(page.getByRole('button', { name: '刷新', exact: true })).not.toHaveAttribute('aria-busy', 'true')
  await expect(guide).toHaveCount(0)
  await expect(page.locator('[data-dashboard-empty-period]')).toContainText('这段时间没有请求。')
})

test('Overview keeps the normal dashboard for an empty range with positive historical evidence', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('depsilo-dashboard-range', '1h'))
  await mockAdminApi(page, {
    'GET /api/v1/now': { ...measuredIdle, last_activity: { seconds_ago: 7200, adapter_type: 'npm', hit: true } },
    'GET /api/v1/admin/dashboard': (request: Request) => ({
      ...emptyDashboard,
      range: { ...emptyDashboard.range, key: new URL(request.url()).searchParams.get('range') },
      prev: populatedDashboard.window,
    }),
    // An empty cache: the inventory and the composition agree.
    'GET /api/v1/admin/runtime': emptyRuntime,
    'GET /api/v1/admin/cache/distribution': emptyDistribution,
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')
  // The empty period is said once, by B1, with the way out (R-STATE-3).
  const notice = page.locator('[data-dashboard-empty-period]')
  await expect(notice).toContainText('这段时间没有请求。')
  // Tiles keep the reason for screen readers only (beside their dash).
  await expect(page.getByText('这段时间没有请求。', { exact: true }).and(page.locator(':not(.sr-only)'))).toHaveCount(1)
  await expect(page.locator('[data-dashboard-onboarding]')).toHaveCount(0)
  await expect(page.locator('[data-dashboard-benefits]')).toBeVisible()
  await expect(page.locator('[data-ov-layout]')).toHaveAttribute('data-ov-layout', 'empty-period')

  // The measured empty cache with no quota is "0 B" and draws no track.
  const cache = page.locator('[data-dashboard-kpis] [data-tile="cache-usage"]')
  await expectTileValue(cache, '0 B')
  await expect(cache.locator('[data-tile-context]')).toHaveText('未设配额')
  await expect(cache.getByRole('meter')).toHaveCount(0)

  // Empty Activity and Live share B5 at L with equal edges (R-LAYOUT-4,
  // R-TEST-8); they stack at M and S. Activity is compact with 无请求 in its
  // plot, Live shows the idle line with the last request and fixed slots.
  const chart = page.locator('[data-dashboard-trends]')
  const recent = page.locator('[data-dashboard-recent-requests]')
  await expect(chart.locator('[data-compact]').first()).toBeVisible()
  await expect(chart).toContainText('无请求')
  await expect(chart.locator('.act-col[data-requests]:not([data-requests="0"])')).toHaveCount(0)
  await expect(recent.locator('[data-live-state="idle"]')).toContainText('最近一次 2 小时前')
  await expect(recent).toHaveAttribute('data-dashboard-recent-empty', 'true')
  await expect(recent.locator('[data-dashboard-recent-empty], .live-empty')).toHaveText('暂无可展示的请求记录')
  await expect(recent).not.toContainText('首次')
  const sideBySide = async () => {
    const [a, b] = await Promise.all([chart.boundingBox(), recent.boundingBox()])
    return { top: Math.abs(a!.y - b!.y), bottom: Math.abs(a!.y + a!.height - b!.y - b!.height), beside: b!.x >= a!.x + a!.width }
  }
  expect(await sideBySide()).toEqual({ top: 0, bottom: 0, beside: true })
  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(async () => {
      const [a, b] = await Promise.all([chart.boundingBox(), recent.boundingBox()])
      return b!.y >= a!.y + a!.height && Math.abs(a!.x - b!.x) < 1 && Math.abs(a!.width - b!.width) < 1
    }).toBe(true)
  }
  await page.setViewportSize({ width: 1440, height: 900 })

  // A known quota with an empty cache: a measured 0% beside a genuinely empty meter.
  await mockAdminApi(page, { 'GET /api/v1/admin/runtime': { ...emptyRuntime, cache: { ...emptyRuntime.cache, quota_bytes: 21_474_836_480 } } })
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(cache.locator('[data-tile-context]')).toHaveText('0 B / 20.0 GB')
  const meter = cache.getByRole('meter')
  await expect(meter).toHaveAttribute('aria-valuenow', '0')
  await expect(meter.locator('[data-slot="meter-indicator"]')).toHaveCSS('width', '0px')

  await notice.getByRole('button', { name: '查看最近 30 天' }).click()
  await expect(page.getByRole('group', { name: '统计周期' }).getByRole('button', { name: '30 天' })).toHaveAttribute('aria-pressed', 'true')
  await expect(notice).toContainText('这段时间没有请求。')
  await expect(page.locator('[data-dashboard-onboarding]')).toHaveCount(0)
})

test('Overview preserves a failed storage readiness check before connection guidance', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /ready': { status: 503, body: { status: 'not_ready', version: 'dev', checks: { database: 'ready', storage: 'unavailable' } } },
    'GET /api/v1/now': measuredIdle,
    'GET /api/v1/admin/dashboard': emptyDashboard,
    'GET /api/v1/admin/runtime': emptyRuntime,
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')
  await expect(page.locator('[data-dashboard-alerts]')).toHaveCount(0)
  // The capsule says the verdict and the count (R-HDR-3); B2 names the
  // failed check with its action, once.
  const status = page.locator('[data-dashboard-status]')
  await expect(status).toHaveText('服务需关注 · 1 项待处理')
  await expect(status).toHaveAttribute('data-health', 'unavailable')
  await expect(status).toHaveAttribute('data-tone', 'danger')
  const attention = page.locator('[data-dashboard-attention]')
  await expect(attention).toContainText('缓存存储健康检查失败')
  await expect(attention.getByRole('link', { name: '查看实例设置' })).toHaveAttribute('href', '/admin/settings')
  // The guide steps its primary action back and points to the status.
  const guide = page.locator('[data-dashboard-onboarding]')
  await expect(guide).toContainText('下载服务未就绪，请先处理数据库或存储问题。')
  await expect(guide.getByRole('link', { name: '接入客户端', exact: true })).toHaveAttribute('href', '/?verify=1')
  await reviewViewport(page, 'storage-unavailable-dark', 1440, 900, { kpis: false })
  await guide.getByRole('button', { name: '查看状态详情' }).click()
  const details = page.getByRole('dialog', { name: '服务状态详情' })
  await expect(details).toContainText('缓存存储健康检查失败')
  await expect(details.locator('[data-check="storage"]')).toHaveAttribute('data-check-tone', 'danger')
  await expect(details.locator('[data-check="database"]')).toHaveAttribute('data-check-tone', 'ok')
  // Actions stay in B2; the dialog lists the problem without repeating them.
  await expect(details.getByRole('link', { name: '查看实例设置' })).toHaveCount(0)
})

test('Overview statistics failure stays distinct from zero and can recover', async ({ page }) => {
  let unavailable = true
  await mockAdminApi(page, {
    'GET /api/v1/admin/dashboard': () => unavailable
      ? { status: 503, body: { code: 'UNAVAILABLE', message: 'fixture statistics unavailable' } }
      : populatedDashboard,
  })
  await page.goto('/admin')
  const statistics = page.locator('[data-dashboard-period]')
  await expect(statistics).toContainText('统计暂不可用')
  await expect(statistics.locator('[data-dashboard-statistics-error]')).toBeVisible()
  await expect(page.locator('[data-dashboard-onboarding]')).toHaveCount(0)
  // Upstream health rides the same payload: it is unknown, not healthy, and
  // B2 says so once.
  const status = page.locator('[data-dashboard-status]')
  await expect(status).toHaveAttribute('data-health', 'unknown')
  await expect(status).not.toContainText('服务正常')
  await expect(page.locator('[data-dashboard-attention]')).toContainText('上游健康状态暂不可用')
  await expect(statistics).not.toContainText(/\b0\s*B\b/)
  await expect(statistics.locator('[data-tile-value]')).toHaveCount(0)
  // The independent live and analytics regions stay mounted.
  await expect(page.locator('[data-dashboard-live]')).toBeVisible()
  await expect(page.locator('[data-dashboard-recent-requests]')).toBeVisible()
  await expect(page.locator('[data-query-key="dashboard-trends"]')).toBeVisible()
  unavailable = false
  await statistics.getByRole('button', { name: /重试/ }).click()
  await expect(page.locator('[data-dashboard-benefits]')).toContainText('92.0%')
  await expect(statistics).not.toContainText('统计暂不可用')
  await expect(status).toHaveText('服务正常')
})

test('Overview failed range changes keep the old range and do not show onboarding', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('depsilo-dashboard-range', '1h'))
  await mockAdminApi(page, {
    'GET /api/v1/admin/dashboard': (request: Request) => new URL(request.url()).searchParams.get('range') === '1h'
      ? { ...populatedDashboard, range: { ...populatedDashboard.range, key: '1h' } }
      : { status: 503, body: { code: 'UNAVAILABLE', message: 'fixture range unavailable' } },
  })
  await page.goto('/admin')
  await expect(page.locator('[data-dashboard-benefits]')).toContainText('92.0%')
  await page.getByRole('group', { name: '统计周期' }).getByRole('button', { name: '7 天' }).click()
  await expect(page.locator('[data-dashboard-period]')).toHaveAttribute('data-period-range', '1h')
  await expect(page.getByText(/1 小时最新刷新失败/)).toBeVisible()
  await expect(page.locator('[data-dashboard-benefits]')).toContainText('92.0%')
  await expect(page.locator('[data-dashboard-onboarding]')).toHaveCount(0)
})

test('Overview populated benefits, download path and recent requests fit desktop and mobile', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/admin/dashboard/trends': { points: populatedPoints },
    'GET /api/v1/now': { ...measuredIdle, last_activity: { seconds_ago: 8, adapter_type: 'npm', hit: true }, rate: { ...measuredIdle.rate, has_data: true, service_bytes_per_sec: 2_097_152, origin_bytes_per_sec: 180_000 } },
    'GET /api/v1/admin/logs': {
      items: ['react', 'typescript', 'vite'].map((packageName, index) => ({
        id: index + 1, adapter_type: 'npm', package_name: packageName, version: '1.0.0',
        method: 'GET', cache_key: `npm/${packageName}`, hit: index !== 1, cache_result: index === 1 ? 'miss' : 'hit',
        upstream: index === 1 ? 'npmjs' : '', latency_ms: index === 1 ? 220 : 18,
        status_code: 200, bytes_sent: 2_097_152, client_ip: '192.168.1.100', created_at: new Date(Date.now() - index * 60_000).toISOString(),
      })),
      total: 3, page: 1, page_size: 5,
    },
  })
  await page.goto('/admin')
  const benefits = page.locator('[data-dashboard-benefits]')
  await expectTileValue(benefits.locator('[data-tile="hit-rate"]'), '92.0%')
  await expect(benefits.locator('[data-tile="hit-rate"] [data-tile-context]')).toHaveText('命中 1,104 次')
  // The download path as three byte totals: the upstream traffic the cache
  // saved, what came back from upstreams, and what clients received.
  await expectTileValue(benefits.locator('[data-tile="cache"]'), '637 MB')
  await expectTileValue(page.getByTestId('traffic-origin-total'), '63.0 MB')
  await expect(page.getByTestId('traffic-origin-total')).toContainText('104 次回源')
  await expectTileValue(page.getByTestId('traffic-served-total'), '700 MB')
  // Time saved is derived from a latency difference; it must say so rather
  // than read as a measured build speedup: an ≈ before the figure and the
  // basis in its context line (R-ENC-7).
  const timeSaved = benefits.locator('[data-tile="time-saved"]')
  await expect(timeSaved.locator('[data-tile-value] [data-prefix="≈"]')).toBeVisible()
  await expect(timeSaved.locator('[data-tile-context]')).toHaveText('每次快 202 ms')
  await expect(page.getByTestId('resource-memory')).toContainText('内存')
  await expect(page.getByTestId('resource-memory').locator('dd')).toHaveText('180 MB / 上限 1.0 GB')
  // Re-bucketing the trend points into display columns must not lose or
  // invent requests: the columns sum to the API's 118.
  const bars = page.locator('[data-dashboard-trends] .act-col')
  await expect.poll(() => bars.evaluateAll(columns => columns.reduce((sum, column) => sum + Number(column.getAttribute('data-requests')), 0))).toBe(118)
  await expect(page.locator('[data-recent-request-id]')).toHaveCount(3)
  await expect(page.locator('[data-dashboard-onboarding]')).toHaveCount(0)
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1920, height: 1080 }, { width: 390, height: 844 }, { width: 320, height: 800 }]) {
    await reviewViewport(page, 'populated-dark', viewport.width, viewport.height, { kpis: true })
  }
  await setUiPreferences(page, 'light', 'zh')
  await page.reload()
  await expectTileValue(benefits.locator('[data-tile="hit-rate"]'), '92.0%')
  await reviewViewport(page, 'populated-light', 1440, 900, { kpis: true })
})

// The Overview must distinguish "never collected" from a measured zero, and a
// platform that cannot sample a resource must say so without leaking an
// English server reason into the tile or printing a unit next to a dash.
test('Overview separates uncollected data from a measured zero', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/now': unmeasuredNow,
    'GET /api/v1/admin/runtime': {
      ...unsupportedRuntime,
      cache: { ...unsupportedRuntime.cache, logical_bytes: 0, entries: null, packages: null },
    },
    'GET /api/v1/admin/dashboard': {
      range: { key: '30d', start: '2026-09-07T00:00:00Z', end: '2026-10-07T00:00:00Z' },
      window: emptyPeriod,
      prev: emptyPeriod,
      last_24h: {},
      prev_24h: {},
      daily_stats: [],
      upstreams: [],
      top_packages: {},
      origin_coverage: { measured: false, since: null, window_complete: false },
      // A used instance, so the period figures show (not the fresh guide).
      usage: { state: 'used', first_successful_request_at: '2026-09-01T00:00:00Z' },
    },
    'GET /api/v1/admin/dashboard/trends': { points: [] },
    'GET /api/v1/admin/logs': { items: [], total: 0, page: 1, page_size: 5 },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')

  // Upstream→Depsilo metering never ran for this range: the total is unknown,
  // not zero. Client-facing bytes were measured, so a real zero stays a zero.
  const originTotal = page.getByTestId('traffic-origin-total')
  await expectTileValue(originTotal, '—')
  await expect(originTotal.locator('[data-tile-value] .sr-only')).toHaveText('回源计量尚未启用')
  await expect(originTotal).not.toContainText(/\b0\s*B\b/)
  const servedTotal = page.getByTestId('traffic-served-total')
  await expectTileValue(servedTotal, '0 B')
  await expect(servedTotal).toHaveAttribute('data-availability', 'zero')

  // The live meter has not completed a window yet: one localized "not
  // collected", and no per-second figure or unit that would read as a zero.
  const network = page.getByTestId('resource-network')
  await expect(network).toContainText('未采集')
  await expect(network).not.toContainText('/s')
  await expect(network).not.toContainText('次/分')
  await expect(network.locator('[data-live]')).toHaveCount(0)

  // A failed first inventory query carries null counts and a zero fallback
  // byte field. It must remain unknown instead of claiming an empty cache.
  const storage = page.locator('[data-dashboard-storage]')
  await expect(storage.locator('[data-cache-inventory]')).toContainText('缓存库存尚未采集成功')
  await expect(storage.locator('[data-cache-inventory]')).not.toContainText(/\b0\b/)

  // An unsupported platform says so in the operator's language, with no
  // percent sign and without leaking the server's English reason.
  const cpu = page.getByTestId('resource-cpu')
  await expect(cpu.locator('dd')).toHaveText('当前平台不支持')
  await expect(cpu).not.toContainText('%')
  await expect(cpu).not.toContainText('cpu sampling is not available')
  // Without a process RSS sample the memory row falls back to the Go
  // runtime's own figure and labels it as such, not as process memory.
  await expect(page.getByTestId('resource-memory').locator('dd')).toHaveText(/^4\.0\sMB\s*运行时$/)
  await expect(page.locator('[data-dashboard-resources]')).not.toContainText('not available')
})

// The composition (a live GROUP BY over every cache entry) is the truth; the
// runtime inventory is memoized for 15 s. When the two disagree on whether the
// cache holds anything, tile 8 and the Storage panel both follow the composition.
test('Overview Storage and cache usage trust the composition over the memoized inventory', async ({ page }) => {
  await mockAdminApi(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')
  const storage = page.locator('[data-dashboard-storage]')
  const inventory = storage.locator('[data-cache-inventory]')
  const usage = page.locator('[data-dashboard-kpis] [data-tile="cache-usage"]')
  // The default fixture agrees with itself: rows beside 412 packages and 987 objects.
  await expect(storage.locator('[data-storage-empty]')).toHaveCount(0)
  await expect(storage).toContainText('PyPI')
  await expect(inventory).toContainText('412')
  await expect(inventory).toContainText('987')
  await expect(usage).toContainText('512 MB')

  // Just emptied: the composition has no rows while the memo still counts 987 objects.
  await mockAdminApi(page, { 'GET /api/v1/admin/cache/distribution': emptyDistribution })
  await page.reload()
  await expect(storage.locator('[data-storage-empty]')).toHaveText('尚无缓存内容')
  await expect(inventory).toHaveCount(0)
  await expect(storage).not.toContainText('987')
  await expect(storage).not.toContainText('412')
  await expect(usage).toHaveAttribute('data-availability', 'zero')
  await expect(usage).not.toContainText('512 MB')

  // Just filled from empty: the memo still reads an empty cache beside the composition's rows.
  // (Overrides accumulate per page, so the default composition is restored explicitly.)
  const runtime = adminApiDefaults['GET /api/v1/admin/runtime'] as RuntimeResponse
  await mockAdminApi(page, {
    'GET /api/v1/admin/cache/distribution': adminApiDefaults['GET /api/v1/admin/cache/distribution'],
    'GET /api/v1/admin/runtime': { ...runtime, cache: { ...runtime.cache, logical_bytes: 0, entries: 0, packages: 0 } },
  })
  await page.reload()
  await expect(storage).toContainText('PyPI')
  await expect(inventory).toContainText('987')
  await expect(inventory).toContainText('缓存库存尚未采集成功')
  await expect(inventory).not.toContainText(/(^|\D)0(\D|$)/)
  await expect(usage).toHaveAttribute('data-availability', 'measured')
  await expect(usage).toContainText('512 MB')
})

test('Overview opens grouped upstream checks in one click without repeating banners', async ({ page }) => {
  const requests: string[] = []
  page.on('request', request => requests.push(`${request.method()} ${new URL(request.url()).pathname}`))
  await mockAdminApi(page, {
    'GET /api/v1/admin/capabilities/summary': {
      version: 'dev-20261020t070013z',
      commit: 'bd6b4808928f6892f8c0728b1267a702e86920c3-dirty',
      build_date: '2026-10-20T07:00:13Z',
    },
    'GET /api/v1/now': { ...measuredIdle, status: 'down', upstreams: { total: 1, healthy: 0 } },
    'GET /api/v1/admin/dashboard': {
      ...emptyDashboard,
      upstreams: [{ id: 42, name: 'official', adapter: 'npm', healthy: false, avg_latency_ms: 1600, success_rate: 0.2 }],
    },
    'GET /api/v1/admin/runtime': { ...emptyRuntime, cache: { ...emptyRuntime.cache, quota_bytes: 21_474_836_480 } },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/admin')
  // The capsule carries the verdict and B2's count (R-HDR-3); the one item
  // sits in B2, and no other banner repeats it.
  const status = page.locator('[data-dashboard-status]')
  await expect(status).toHaveText('服务需关注 · 1 项待处理')
  await expect(status).toHaveAttribute('data-tone', 'danger')
  await expect(page.locator('[data-admin-version]').first()).toHaveText('dev·bd6b480')
  await expect(page.locator('[data-admin-page-header]')).toContainText('服务需关注 · 1 项待处理')
  await expect(page.locator('[data-dashboard-alerts], [data-dashboard-status-strip]')).toHaveCount(0)
  const attention = page.locator('[data-dashboard-attention]')
  await expect(attention.locator('[data-attention-item]')).toHaveCount(1)
  await expect(attention).toContainText('上游 official（npm）不可用')
  const guide = page.locator('[data-dashboard-onboarding]')
  await expect(guide).not.toContainText('历史记录不完整')
  await expect(guide.getByRole('alert')).toHaveCount(0)
  await expect(guide.getByRole('link', { name: '接入客户端', exact: true })).toBeVisible()
  // The fleet panel mirrors the item: the row is tinted danger, the chip
  // says 不可用 (spec §8 trouble).
  const fleet = page.locator('[data-dashboard-upstreams]')
  await expect(fleet).toContainText('1 不可用')
  await reviewViewport(page, 'refined-overview-dark', 1440, 900, { kpis: false })
  await reviewViewport(page, 'refined-overview-wide', 1920, 1080, { kpis: false })
  await reviewViewport(page, 'refined-overview-mobile', 320, 800, { kpis: false })
  await page.setViewportSize({ width: 1440, height: 900 })

  await status.focus()
  await page.keyboard.press('Enter')
  const details = page.getByRole('dialog', { name: '服务状态详情' })
  await expect(details).toBeVisible()
  const upstreamCheck = details.locator('[data-check="upstreams"]')
  // The check mirrors the B2 item: down with no member to fall back to is danger.
  await expect(attention.locator('[data-attention-item]')).toHaveAttribute('data-attention-tone', 'danger')
  await expect(upstreamCheck).toHaveAttribute('data-check-tone', 'danger')
  await expect(upstreamCheck).toContainText('1 不可用 · 0 在用 · 0 备用')
  await expect(details.locator('[data-upstream-health-id]')).toHaveCount(1)
  const upstream = details.locator('[data-upstream-health-id="42"]')
  await expect(upstream).toContainText('official')
  await expect(upstream).toContainText('npm · #42')
  await expect(upstream).toContainText('不可用')
  await expect(upstream).toContainText('1,600 ms')
  await expect(details).toContainText('1 个上游需关注 · 2 项异常检查')
  await expect(details).toContainText('运行时移动平均')
  await expect(details).toContainText('状态数据获取于')
  await expect(details.getByRole('link', { name: '查看上游源' })).toHaveAttribute('href', '/admin/upstreams')
  const refreshes = requests.filter(request => request === 'GET /api/v1/admin/dashboard').length
  await details.getByRole('button', { name: '刷新状态', exact: true }).click()
  await expect.poll(() => requests.filter(request => request === 'GET /api/v1/admin/dashboard').length).toBeGreaterThan(refreshes)
  expect(requests.every(request => request.startsWith('GET '))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(status).toBeFocused()

  await setUiPreferences(page, 'light', 'en')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await expect(status).toHaveText('Needs attention · 1 open item')
  await expect(page.getByRole('link', { name: 'Connect a client', exact: true })).toBeVisible()
  await status.click()
  const englishDetails = page.getByRole('dialog', { name: 'Service status details' })
  await expect(englishDetails).toContainText('1 affected upstream · 2 failing checks')
  await expect(englishDetails.locator('[data-upstream-health-id="42"]')).toContainText('1,600 ms')
  await expect(englishDetails.getByRole('button', { name: 'Refresh status' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(1440)
})

test('Overview preserves the latest upstream observation across cached range changes', async ({ page }) => {
  let failWide = false
  await page.addInitScript(() => localStorage.setItem('depsilo-dashboard-range', '30d'))
  await mockAdminApi(page, {
    'GET /api/v1/admin/dashboard': async (request: Request) => {
      const range = new URL(request.url()).searchParams.get('range')
      if (range === '30d' && failWide) return { status: 500, body: { code: 'FAILED', message: 'fixture refresh failed' } }
      return {
        ...populatedDashboard,
        range: { ...populatedDashboard.range, key: range },
        upstreams: [{ id: 7, name: 'official', adapter: 'npm', healthy: true, avg_latency_ms: range === '1h' ? 1600 : 100, success_rate: 1 }],
      }
    },
  })
  await page.goto('/admin')
  const status = page.locator('[data-dashboard-status]')
  await expect(status).toHaveText('服务正常')
  await page.getByRole('button', { name: '1 小时', exact: true }).click()
  // A slow Upstream is one open item: the capsule says the verdict and the count (R-HDR-3).
  await expect(status).toHaveText('服务需关注 · 1 项待处理')
  failWide = true
  await page.getByRole('button', { name: '30 天', exact: true }).click()
  await expect(status).not.toContainText('服务正常')
  // The failed 30-day refresh keeps that range's cached figures on screen and
  // names the range in the stale notice instead of blanking the tiles.
  await expect(page.locator('[data-dashboard-period]')).toHaveAttribute('data-period-range', '30d')
  await expect(page.getByRole('status').filter({ hasText: '30 天最新刷新失败' })).toBeVisible()
  await expectTileValue(page.locator('[data-tile="hit-rate"]'), '92.0%')
  await status.click()
  const details = page.getByRole('dialog', { name: '服务状态详情' })
  await expect(details.locator('[data-upstream-health-id="7"]')).toContainText('1,600 ms')
  await expect(details.locator('[data-upstream-health-id="7"]')).toContainText('上次状态')
  await expect(details).toContainText('上游健康状态刷新失败')
})

test('Overview keeps a failed health refresh stale across ranges until fresh success, including unchanged payloads', async ({ page }) => {
  let fail = false
  let holdWide = false
  let markWideStarted!: () => void
  let releaseWide!: () => void
  const wideStarted = new Promise<void>(resolve => { markWideStarted = resolve })
  const wideReleased = new Promise<void>(resolve => { releaseWide = resolve })
  await page.addInitScript(() => localStorage.setItem('depsilo-dashboard-range', '30d'))
  await mockAdminApi(page, {
    'GET /api/v1/admin/dashboard': async (request: Request) => {
      const range = new URL(request.url()).searchParams.get('range')
      if (fail) return { status: 500, body: { code: 'FAILED', message: 'fixture health read failed' } }
      if (range === '30d' && holdWide) {
        markWideStarted()
        await wideReleased
      }
      return {
        ...populatedDashboard,
        range: { ...populatedDashboard.range, key: range },
        upstreams: [{ id: 7, name: 'official', adapter: 'npm', healthy: true, avg_latency_ms: 100, success_rate: 1 }],
      }
    },
  })
  await page.goto('/admin')
  const status = page.locator('[data-dashboard-status]')
  await expect(status).toHaveText('服务正常')
  await page.getByRole('button', { name: '1 小时', exact: true }).click()
  await expect(page.locator('[data-dashboard-period]')).toHaveAttribute('data-period-range', '1h')
  fail = true
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(status).toHaveAttribute('data-health', 'unknown')
  await expect(status).not.toContainText('服务正常')

  fail = false
  holdWide = true
  await page.getByRole('button', { name: '30 天', exact: true }).click()
  await wideStarted
  try {
    await expect(status).toHaveAttribute('data-health', 'unknown')
    await status.click()
    const details = page.getByRole('dialog', { name: '服务状态详情' })
    await expect(details).toContainText('上游健康状态刷新失败')
    await expect(details.locator('[data-upstream-health-id="7"]')).toContainText('上次状态')
    await page.keyboard.press('Escape')
  } finally {
    releaseWide()
  }
  await expect(status).toHaveText('服务正常')

  // A revalidated identical JSON payload may keep its object identity through
  // query structural sharing, but it must still supersede the failed read.
  fail = true
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(status).toHaveAttribute('data-health', 'unknown')
  await expect(status).not.toContainText('服务正常')
  fail = false
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(status).toHaveText('服务正常')
  await status.click()
  await expect(page.getByRole('dialog', { name: '服务状态详情' })).not.toContainText('上游健康状态刷新失败')
})
