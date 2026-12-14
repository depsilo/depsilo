import type { Request } from '@playwright/test'
import type { AdminUpstream, DashboardResponse, SecurityVulnerability } from '../src/lib/adminApi.types'
import { adminApiDefaults, expect, mockAdminApi, setUiPreferences, test } from './fixtures/admin-api'

const defaultDashboard = adminApiDefaults['GET /api/v1/admin/dashboard'] as DashboardResponse

const securitySuggestion: SecurityVulnerability = {
  id: 41,
  osv_id: 'OSV-2026-41',
  ecosystem: 'pypi',
  package_name: 'unsafe-package',
  affected_ranges: '>=1.0.0 <1.0.2',
  severity: 'high',
  cvss_score: 8.4,
  summary: 'Fixture vulnerability',
  details: 'Fixture vulnerability details',
  aliases: '',
  references: '',
  published_at: '2026-07-28T00:00:00Z',
  modified_at: '2026-07-28T00:00:00Z',
  created_at: '2026-07-28T00:00:00Z',
  updated_at: '2026-07-28T00:00:00Z',
}

test('attention workspace brings operational risks into one direct queue', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockAdminApi(page, {
    'GET /api/v1/admin/upstreams': { items: [{ id: 7, name: 'PyPI primary', adapter_type: 'pypi', healthy: false, has_observations: true, avg_latency_ms: 0, success_rate: 0 }], total: 1 },
    'GET /api/v1/admin/dashboard': {
      // The full payload, so the Overview can render the same items below.
      ...defaultDashboard,
      // Above the 90% LRU threshold by more than five points: cleanup is
      // not keeping up. A cache just below its threshold is healthy.
      cache_usage_percent: 97.5,
      cache_lru_threshold_percent: 90,
      upstreams: [
        { id: 7, name: 'PyPI primary', adapter: 'pypi', healthy: false, avg_latency_ms: 0, success_rate: 0 },
      ],
    },
    'GET /api/v1/admin/security/suggestions': {
      items: [securitySuggestion],
      total: 3,
      page: 1,
    },
    'GET /api/v1/admin/quarantine/events': {
      items: [{
        id: 91,
        ecosystem: 'pypi',
        package: 'fresh-package',
        version: '1.0.0',
        action: 'blocked',
        reason: 'Release is younger than the configured minimum age',
        created_at: '2026-07-28T01:00:00Z',
      }],
      total: 1,
    },
  })

  await page.goto('/admin/attention')

  await expect(page.locator('[data-admin-page-title]')).toHaveText(/待处理|Needs attention/)
  await expect(page.locator('[data-admin-topbar]')).toHaveCount(1)
  // The queue lists the Overview's attention items in the Overview's words.
  const queue = page.locator('section[aria-labelledby="attention-queue-title"]')
  await expect(queue.locator('[data-attention-item="upstream"]')).toContainText(/上游 PyPI primary（PyPI）|Upstream PyPI primary \(PyPI\)/)
  await expect(queue.getByText(/3 条安全规则建议待处理|3 security rule suggestions to review/)).toBeVisible()
  await expect(queue.getByText(/缓存已用 98%，超过清理阈值 90%|Cache is 98% full, above the 90% cleanup threshold/)).toBeVisible()
  await expect(queue.getByText(/LRU 清理没有及时腾出空间|LRU cleanup is not keeping up/)).toBeVisible()
  await expect(page.getByText('fresh-package')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

  // 全部事项 on the Overview opens the same problems, with the same marks, in the same order.
  const marks = (selector: string) => page.locator(selector).evaluateAll(elements => elements.map(element => (
    `${element.getAttribute('data-attention-item')}:${element.getAttribute('data-attention-tone')}`
  )))
  const listed = await marks('section[aria-labelledby="attention-queue-title"] [data-attention-item]')
  expect(listed).toEqual(['upstream:danger', 'problem:warning', 'security:info'])
  await page.goto('/admin')
  await expect(page.locator('[data-dashboard-attention] [data-attention-item]').first()).toBeVisible()
  expect(await marks('[data-dashboard-attention] [data-attention-item]')).toEqual(listed)
  await page.goto('/admin/attention')

  await page.getByRole('link', { name: /查看建议|Review suggestions/ }).click()
  await expect(page).toHaveURL(/\/admin\/security\?tab=suggestions$/)
  await expect(page.getByRole('group', { name: /情报视图|Intelligence view/ }).locator('[data-view="suggestions"]')).toHaveAttribute('aria-pressed', 'true')
})

function upstream(id: number, ecosystem: string, name: string, overrides: Partial<AdminUpstream> = {}): AdminUpstream {
  return {
    id, adapter_type: ecosystem, name, url: `https://${name}.example`, proxy: '', priority: 10,
    probe_mode: 'active', probe_interval: '30m0s', via: '', healthy: true, avg_latency_ms: 80, success_rate: 1,
    last_checked_at: '2026-12-10T08:00:00Z', has_observations: true, runtime_sample_count: 4, worker_running: true,
    proxy_source: '', last_failure: null, repos: [], forward_credentials: false, builtin: true, official: false,
    in_use: true, created_at: '2026-12-10T08:00:00Z', updated_at: '2026-12-10T08:00:00Z', ...overrides,
  }
}

// Built-in groups as an instance in mainland China sees them: the mirrors
// serve, and the blocked official sources stand by unreachable.
const unreachable = { healthy: false, avg_latency_ms: 0, success_rate: 0 }
const mainlandUpstreams = [
  upstream(1, 'go', 'goproxy-cn'),
  upstream(2, 'go', 'official', { ...unreachable, official: true, in_use: false }),
  upstream(3, 'huggingface', 'hf-mirror'),
  upstream(4, 'huggingface', 'official', { ...unreachable, official: true, forward_credentials: true, in_use: false }),
]

// The Overview's health snapshot (the dashboard's upstreams) and the Upstream list agree.
function upstreamState(items: AdminUpstream[]) {
  return {
    'GET /api/v1/admin/upstreams': { items, total: items.length },
    'GET /api/v1/admin/dashboard': {
      ...defaultDashboard,
      upstreams: items.map(item => ({
        id: item.id, name: item.name, adapter: item.adapter_type, healthy: item.healthy,
        avg_latency_ms: item.avg_latency_ms, success_rate: item.success_rate, in_use: item.in_use,
      })),
    },
  }
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 320, height: 844 }]) {
  test(`attention counts only upstreams in use and notes unreachable standbys at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await setUiPreferences(page, 'light', 'en')
    await mockAdminApi(page, upstreamState(mainlandUpstreams))
    await page.goto('/admin/attention')

    const queue = page.locator('section[aria-labelledby="attention-queue-title"]')
    const standby = queue.locator('[data-attention-standby]')
    await expect(queue.getByText('No active operational risks')).toBeVisible()
    await expect(queue.locator('[data-attention-item="upstream"]')).toHaveCount(0)
    await expect(standby).toHaveText(
      '2 standby upstreams are unreachable: official (Go), official (Hugging Face). '
      + 'They carry no traffic now and are not counted as failures.',
    )
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)

    // An upstream in use that fails is the one queue item; the standbys stay a note.
    await mockAdminApi(page, upstreamState([{ ...mainlandUpstreams[0], ...unreachable }, ...mainlandUpstreams.slice(1)]))
    await page.reload()
    const item = queue.locator('[data-attention-item="upstream"]')
    await expect(item).toHaveCount(1)
    await expect(item).toContainText('Upstream goproxy-cn (Go) is unavailable')
    await expect(item).toContainText('Go has no other usable upstream')
    await expect(queue.locator('[data-slot="card-header"] [data-slot="badge"]')).toHaveText('1')
    await expect(standby).toContainText('2 standby upstreams are unreachable')
    await expect(queue.getByText('No active operational risks')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)

    // The upstreams it opens are the ones it counted.
    await item.getByRole('link', { name: 'View upstreams' }).click()
    await expect(page).toHaveURL(/\/admin\/upstreams\?status=attention$/)
    await expect(page.getByRole('group', { name: 'Filter upstreams by health' }).getByRole('button', { name: /^Needs attention/ }))
      .toHaveAccessibleName('Needs attention 1')
    await expect(page.locator('[data-upstream-row]')).toHaveCount(1)
    await expect(page.locator('[data-upstream-row]')).toContainText('goproxy-cn')
  })
}

test('attention keeps available queue items beside an unavailable initial signal', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/admin/dashboard': {
      last_24h: { total_requests: 0, hit_rate: 0, bytes_served: 0, avg_latency_ms: 0 },
      prev_24h: { total_requests: 0, hit_rate: 0, bytes_served: 0, avg_latency_ms: 0 },
      daily_stats: [],
      top_packages: {},
      cache_usage_percent: 20,
      upstreams: [],
    },
  })
  await page.goto('/admin/attention')
  await expect(page.getByText(/当前没有需要处理的运行风险|No active operational risks/)).toBeVisible()

  await mockAdminApi(page, {
    'GET /api/v1/admin/dashboard': { status: 500, body: { code: 'FAILED', message: 'dashboard unavailable' } },
    'GET /api/v1/admin/security/suggestions': {
      items: [securitySuggestion],
      total: 1,
      page: 1,
    },
  })
  await page.reload()
  const queue = page.locator('section[aria-labelledby="attention-queue-title"]')
  await expect(queue.getByRole('alert')).toContainText(/不可用|unavailable/i)
  await expect(queue.getByText(/1 条安全规则建议待处理|1 security rule suggestion to review/)).toBeVisible()
  await expect(queue.getByText(/当前没有需要处理的运行风险|No active operational risks/)).toHaveCount(0)
})

test('attention queue never reports all-clear when one initial signal is unavailable', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/admin/dashboard': {
      status: 500,
      body: { code: 'FAILED', message: 'dashboard unavailable' },
    },
  })

  await page.goto('/admin/attention')

  const queue = page.locator('section[aria-labelledby="attention-queue-title"]')
  await expect(queue.getByRole('alert')).toContainText(/不可用|unavailable/i)
  await expect(queue.getByRole('button', { name: /刷新|重试|retry|refresh/i })).toBeVisible()
  await expect(queue.getByText(/当前没有需要处理的运行风险|No active operational risks/)).toHaveCount(0)
})

test('attention history never reports no events when its initial query is unavailable', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/admin/quarantine/events': {
      status: 500,
      body: { code: 'FAILED', message: 'quarantine unavailable' },
    },
  })

  await page.goto('/admin/attention')

  const recent = page.locator('section[aria-labelledby="attention-recent-title"]')
  await expect(recent.getByRole('alert')).toContainText(/不可用|unavailable/i)
  await expect(recent.getByRole('button', { name: /刷新|重试|retry|refresh/i })).toBeVisible()
  await expect(recent.getByText(/暂无最近供应链决策|No recent supply-chain decisions/)).toHaveCount(0)
})

test('attention renders no false clear states when all three initial queries fail', async ({ page }) => {
  const failed = { status: 500, body: { code: 'FAILED', message: 'fixture unavailable' } }
  await mockAdminApi(page, {
    'GET /api/v1/admin/dashboard': failed,
    'GET /api/v1/admin/security/suggestions': failed,
    'GET /api/v1/admin/quarantine/events': failed,
  })

  await page.goto('/admin/attention')

  await expect(page.getByRole('alert')).toHaveCount(2)
  await expect(page.getByText(/当前没有需要处理的运行风险|No active operational risks/)).toHaveCount(0)
  await expect(page.getByText(/暂无最近供应链决策|No recent supply-chain decisions/)).toHaveCount(0)
})

test('attention uses the canonical page query parameters', async ({ page }) => {
  let suggestionParams = ''
  let quarantineParams = ''
  await mockAdminApi(page, {
    'GET /api/v1/admin/security/suggestions': (request: Request) => {
      suggestionParams = new URL(request.url()).searchParams.toString()
      return { items: [], total: 0, page: 1 }
    },
    'GET /api/v1/admin/quarantine/events': (request: Request) => {
      quarantineParams = new URL(request.url()).searchParams.toString()
      return { items: [], total: 0 }
    },
  })

  await page.goto('/admin/attention')

  await expect.poll(() => suggestionParams).toBe('page=1&per_page=20')
  await expect.poll(() => quarantineParams).toBe('limit=100')
})

test('attention keeps cached results visible when background refreshes fail', async ({ page }) => {
  let failRefresh = false
  let dashboardCalls = 0
  let suggestionCalls = 0
  let quarantineCalls = 0
  let upstreamCalls = 0
  const failed = { status: 500, body: { code: 'FAILED', message: 'fixture refresh unavailable' } }
  await mockAdminApi(page, {
    'GET /api/v1/admin/upstreams': () => { upstreamCalls += 1; return failRefresh ? failed : { items: [{ id: 7, name: 'Cached upstream', adapter_type: 'pypi', healthy: false, has_observations: true, avg_latency_ms: 0, success_rate: 0 }], total: 1 } },
    'GET /api/v1/admin/dashboard': () => {
      dashboardCalls += 1
      return failRefresh ? failed : {
        last_24h: { total_requests: 12, hit_rate: 0.5, bytes_served: 2048, avg_latency_ms: 120 },
        prev_24h: { total_requests: 8, hit_rate: 0.4, bytes_served: 1024, avg_latency_ms: 100 },
        daily_stats: [],
        top_packages: {},
        cache_usage_percent: 20,
        upstreams: [
          { id: 7, name: 'Cached upstream', adapter: 'pypi', healthy: false, avg_latency_ms: 0, success_rate: 0 },
        ],
      }
    },
    'GET /api/v1/admin/security/suggestions': () => {
      suggestionCalls += 1
      return failRefresh ? failed : { items: [securitySuggestion], total: 1, page: 1 }
    },
    'GET /api/v1/admin/quarantine/events': () => {
      quarantineCalls += 1
      return failRefresh ? failed : {
        items: [{
          id: 91,
          ecosystem: 'pypi',
          package: 'cached-package',
          version: '1.0.0',
          action: 'blocked',
          reason: 'Cached decision',
          created_at: '2026-07-28T01:00:00Z',
        }],
        total: 1,
      }
    },
  })

  await page.goto('/admin/attention')
  await expect(page.getByText('Cached upstream')).toBeVisible()
  await expect(page.getByText('cached-package')).toBeVisible()
  await page.waitForTimeout(25)

  failRefresh = true
  await page.locator('[data-admin-topbar] [data-admin-instance-link]').click()
  await expect(page).toHaveURL(/\/admin\/users$/)
  await expect(page.locator('[data-admin-page-title]')).toHaveText(/用户管理|Users/)
  await page.goBack()
  await expect(page).toHaveURL(/\/admin\/attention$/)
  await expect(page.locator('[data-admin-page-title]')).toHaveText(/待处理|Needs attention/)
  await expect.poll(() => Math.min(dashboardCalls, suggestionCalls, quarantineCalls, upstreamCalls)).toBeGreaterThan(1)

  const queue = page.locator('section[aria-labelledby="attention-queue-title"]')
  const recent = page.locator('section[aria-labelledby="attention-recent-title"]')
  await expect(queue.getByText(/最新刷新失败|latest refresh failed/i)).toBeVisible()
  await expect(recent.getByText(/最新刷新失败|latest refresh failed/i)).toBeVisible()
  await expect(page.getByText('Cached upstream')).toBeVisible()
  await expect(page.getByText('cached-package')).toBeVisible()
})
