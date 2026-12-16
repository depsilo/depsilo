import AxeBuilder from '@axe-core/playwright'
import type { Page, Request } from '@playwright/test'

import { adminApiDefaults, expect, mockAdminApi, setUiPreferences, test } from './fixtures/admin-api'
import {
  delivery, failingUpstream, isBaseline, metadataDelivery, onboardingResponse, onboardingWrites,
  requestEvent, storedObservation,
} from './fixtures/onboarding'

// Quick Start's last step for signed-in users: the first-client check that
// replaced /admin/connect. Setup finishes on /?verify=1; signed out the step,
// its chunk and the onboarding reads are absent.

const VERIFY_URL = '/?verify=1'

function check(page: Page) {
  return page.locator('[data-quickstart-verify]')
}

function result(page: Page) {
  return page.getByRole('region', { name: 'Verification result', exact: true })
}

function testCommand(page: Page) {
  return page.locator('[data-verify-command] pre')
}

const reader = {
  ...(adminApiDefaults['GET /api/v1/auth/me'] as Record<string, unknown>),
  id: 2, username: 'reader', role: 'readonly', can_write: false, can_manage_credentials: false,
}

test.describe('signed out', () => {
  test.use({ initialToken: null })

  test('/?verify=1 opens the pip guide without the check, its chunk or an onboarding read', async ({ page }) => {
    await setUiPreferences(page, 'light', 'en')
    const forbidden: string[] = []
    page.on('request', request => {
      const { pathname } = new URL(request.url())
      if (/^\/api\/v1\/(?:auth\/me|admin\/)/.test(pathname) || /\/(?:src\/public\/quick-start\/verify\/|assets\/VerifyStep-)/.test(pathname)) {
        forbidden.push(pathname)
      }
    })
    await page.goto(VERIFY_URL)
    const pane = page.locator('[data-quickstart-pane="python"]')
    await expect(pane).toBeVisible()
    await expect(pane.locator('[data-manager="pip"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(pane.getByRole('heading', { name: 'Test configuration', exact: true })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expect(check(page)).toHaveCount(0)
    expect(forbidden).toEqual([])
  })
})

// Setup signs the new administrator in on the same origin; a new deployment
// continues to Quick Start's check on pip, a recovered one (onboarding
// already ended) goes straight to the Overview.
for (const { status, url } of [
  { status: 'not_started' as const, url: /\/\?verify=1$/ },
  { status: 'completed' as const, url: /\/admin$/ },
]) {
  test(`setup signs the new administrator in and continues to the next step (onboarding ${status})`, async ({ page }) => {
    await page.clock.install()
    await setUiPreferences(page, 'light', 'en')
    let configured = false
    let loginBody: unknown
    await mockAdminApi(page, {
      'GET /api/v1/setup/status': () => ({
        needs_setup: !configured, token_required: false, listen_port: 23333,
        token_command: 'depsilo setup token', config_exists: false,
      }),
      'POST /api/v1/setup/complete': (request: Request) => {
        configured = true
        return { status: 'ok', message: 'Configuration saved. Server restarting...', reconnect_url: `${new URL(request.url()).origin}/`, restart_strategy: 'exec' }
      },
      'POST /api/v1/auth/login': (request: Request) => {
        loginBody = request.postDataJSON()
        return { token: 'new-admin-token', expires_at: 1_900_000_000, user: { id: 1, username: 'admin', role: 'admin' } }
      },
      'GET /api/v1/admin/onboarding/status': onboardingResponse({ status }),
    })
    await page.route('**/health', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'healthy' }) }))

    await page.goto('/admin')
    await page.getByLabel('Administrator password').fill('Tr0ub4dor&Correct')
    await page.getByLabel('Confirm password').fill('Tr0ub4dor&Correct')
    await page.getByRole('button', { name: 'Complete setup' }).click()
    await page.clock.fastForward(2_000)
    await expect.poll(() => loginBody).toEqual({ username: 'admin', password: 'Tr0ub4dor&Correct' })
    await expect(page).toHaveURL(url)
    if (status === 'completed') {
      await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
      return
    }
    const pane = page.locator('[data-quickstart-pane="python"]')
    await expect(pane.locator('[data-manager="pip"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(check(page)).toHaveAttribute('open', '')
    await expect(result(page).getByRole('heading', { name: 'Waiting for a related request' })).toBeVisible()
    await expect(page.locator('[data-open-package-routes]')).toHaveText(
      'Package routes need no sign-in, so anyone who can reach this port can download through Depsilo. Keep it on a network you trust.',
    )
  })
}

test('a plain signed-in visit shows the check closed and reads no onboarding status until it opens', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  let reads = 0
  await mockAdminApi(page, { 'GET /api/v1/admin/onboarding/status': () => { reads += 1; return onboardingResponse() } })
  await page.goto('/')
  await page.locator('[data-catalog-entry="python"]:visible').click()
  const pane = page.locator('[data-quickstart-pane="python"]')
  // AI setup has no test request, so its guide ends without the check.
  await expect(pane.locator('[data-manager="ai"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(check(page)).toHaveCount(0)
  await pane.locator('[data-manager="pip"]').click()
  await expect(check(page)).not.toHaveAttribute('open', '')
  // Managers without a small test request (pipenv) end without it too.
  await pane.locator('[data-manager="pipenv"]').click()
  await expect(check(page)).toHaveCount(0)
  await pane.locator('[data-manager="pip"]').click()
  expect(reads).toBe(0)
  await check(page).getByText('Verify the first request', { exact: true }).click()
  await expect(result(page).getByRole('heading', { name: 'Waiting for a related request' })).toBeVisible()
  expect(reads).toBeGreaterThan(0)
})

// The pip tab checks the user configuration or one command with its own
// --index-url; the venv tab checks pip inside the active environment. Each
// change of scope or shell starts a new observation, and a reload resumes it.
test('pip user, temporary and venv scopes and PowerShell each start their own check and survive reload', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await setUiPreferences(page, 'dark', 'en')
  let baselines = 0
  await mockAdminApi(page, {
    'GET /api/v1/admin/onboarding/status': (request: Request) => {
      if (isBaseline(request)) baselines += 1
      return onboardingResponse()
    },
  })
  await page.goto(VERIFY_URL)
  const copy = page.getByRole('button', { name: 'Copy test command', exact: true })
  await expect(copy).toBeEnabled()
  await expect.poll(() => storedObservation(page)).toMatchObject({ languageId: 'python', managerId: 'pip', configurationScope: 'user', shell: 'posix' })
  await expect(page.locator('[data-verify-scope="user"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(testCommand(page)).toContainText('python3 -m pip download')
  await expect(testCommand(page)).not.toContainText('--index-url')

  let before = baselines
  await page.locator('[data-verify-scope="temporary"]').click()
  await expect.poll(() => baselines).toBeGreaterThan(before)
  await expect(page.locator('[data-verify-scope-hint]')).toContainText('without changing pip configuration')
  const origin = new URL(page.url()).origin
  await expect(testCommand(page)).toContainText(`--index-url '${origin}/pypi/simple/'`)
  await expect(copy).toBeEnabled()
  await copy.click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(await testCommand(page).textContent())
  await expect.poll(() => storedObservation(page)).toMatchObject({ configurationScope: 'temporary', shell: 'posix' })

  before = baselines
  await page.locator('[data-verify-shell="powershell"]').click()
  await expect.poll(() => baselines).toBeGreaterThan(before)
  await expect(page.locator('[data-verify-command]')).toContainText('Client terminal · PowerShell')
  await expect(testCommand(page)).toContainText('$depsiloTestDir')
  await expect(testCommand(page)).toContainText('--index-url')
  await expect.poll(() => storedObservation(page)).toMatchObject({ configurationScope: 'temporary', shell: 'powershell' })

  await page.reload()
  await expect(check(page)).toHaveAttribute('open', '')
  await expect(page.locator('[data-verify-scope="temporary"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-verify-shell="powershell"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(copy).toBeEnabled()
  await expect(testCommand(page)).toContainText('$depsiloTestDir')

  // The venv tab keeps the check open and fixes the scope.
  before = baselines
  await page.locator('[data-quickstart-pane="python"] [data-manager="venv"]').click()
  await expect(check(page)).toHaveAttribute('open', '')
  await expect(page.locator('[data-verify-scope]')).toHaveCount(0)
  await expect(page.locator('[data-verify-shell="posix"]')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => baselines).toBeGreaterThan(before)
  await expect(testCommand(page)).not.toContainText('--index-url')
  await expect.poll(() => storedObservation(page)).toMatchObject({ managerId: 'pip', configurationScope: 'venv', shell: 'posix' })
  await page.reload()
  await expect(page.locator('[data-quickstart-pane="python"] [data-manager="venv"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(check(page)).toHaveAttribute('open', '')
  await expect.poll(() => storedObservation(page)).toMatchObject({ configurationScope: 'venv' })
})

test('a writer sees an artifact delivery complete onboarding and a matching cache hit confirm the cache', async ({ page }) => {
  await page.clock.install()
  await setUiPreferences(page, 'light', 'en')
  let stage = 0
  const { writes, respond } = onboardingWrites()
  const deliveryCursors: string[] = []
  await mockAdminApi(page, {
    'GET /api/v1/admin/onboarding/status': (request: Request) => {
      if (isBaseline(request)) return onboardingResponse({ status: 'not_started' })
      deliveryCursors.push(new URL(request.url()).searchParams.get('delivery_after_id') ?? '')
      // Request outcomes arrive from the access log as delivery events only.
      if (stage === 0) return onboardingResponse({ status: 'not_started', next_delivery_after_id: 'delivery-0', delivery_events: [metadataDelivery(100, 'hit')] })
      return onboardingResponse({ status: 'not_started', next_delivery_after_id: `delivery-${stage}`, delivery_events: [delivery(100 + stage, stage === 1 ? 'miss' : 'hit')] })
    },
    'PUT /api/v1/admin/onboarding': respond,
  })
  await page.goto(VERIFY_URL)
  await expect(result(page).getByRole('heading', { name: 'Waiting for a related request' })).toBeVisible()
  await expect(result(page).getByRole('button', { name: 'Skip verification', exact: true })).toBeVisible()
  await page.clock.fastForward(2_600)
  await expect(result(page).getByRole('heading', { name: 'Related request detected' })).toBeVisible()
  // A metadata delivery alone still names the request it observed.
  await expect(page.locator('[data-verify-event]')).toContainText('six')
  await expect(page.locator('[data-verify-event]')).toContainText('CACHE HIT · HTTP 200')
  expect(writes).toEqual([])
  stage = 1
  await page.clock.fastForward(2_600)
  await expect(result(page).getByRole('heading', { name: 'Artifact delivered' })).toBeVisible()
  await expect.poll(() => writes).toEqual(['completed'])
  await expect(result(page).getByRole('button', { name: /^(Skip verification|Mark as done)$/ })).toHaveCount(0)
  stage = 2
  await page.clock.fastForward(2_600)
  await expect(result(page).getByRole('heading', { name: 'Cache hit confirmed' })).toBeVisible()
  expect(deliveryCursors).toContain('delivery-1')
  expect(deliveryCursors.every(Boolean)).toBe(true)
  await expect(result(page).getByRole('link', { name: 'View overview', exact: true })).toHaveCSS('background-color', 'rgb(43, 95, 218)')
  expect(writes).toEqual(['completed'])
  await result(page).getByRole('link', { name: 'View overview', exact: true }).click()
  await expect(page).toHaveURL(/\/admin$/)
})

test('a reader sees the check and its result but cannot complete or skip onboarding', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  const { writes, respond } = onboardingWrites()
  await mockAdminApi(page, {
    'GET /api/v1/auth/me': reader,
    'GET /api/v1/admin/onboarding/status': (request: Request) => isBaseline(request)
      ? onboardingResponse({ status: 'not_started' })
      : onboardingResponse({ status: 'not_started', delivery_events: [delivery(101, 'miss')] }),
    'PUT /api/v1/admin/onboarding': respond,
  })
  await page.goto(VERIFY_URL)
  await expect(result(page).getByRole('heading', { name: 'Artifact delivered' })).toBeVisible()
  await expect(result(page).getByRole('button', { name: /^(Skip verification|Mark as done)$/ })).toHaveCount(0)
  await expect(result(page).getByRole('link', { name: 'View access logs', exact: true })).toHaveAttribute('href', '/admin/logs')
  expect(writes).toEqual([])
})

test('a writer can skip the check, and a failed save keeps the result and offers the choice again', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  let failSave = true
  const { writes, respond } = onboardingWrites()
  await mockAdminApi(page, {
    'GET /api/v1/admin/onboarding/status': onboardingResponse({ status: 'not_started' }),
    'PUT /api/v1/admin/onboarding': (request: Request) => failSave
      ? { status: 503, body: { code: 'DB_ERROR', message: 'temporarily unavailable' } }
      : respond(request),
  })
  await page.goto(VERIFY_URL)
  const skip = result(page).getByRole('button', { name: 'Skip verification', exact: true })
  await skip.click()
  await expect(result(page).getByRole('alert')).toHaveText('The check result was not saved. The verified result stays valid; try again.')
  failSave = false
  await skip.click()
  await expect.poll(() => writes).toEqual(['skipped'])
  await expect(skip).toHaveCount(0)
  await expect(result(page).getByRole('heading', { name: 'Waiting for a related request' })).toBeVisible()
})

test('a late poll from the previous manager tab cannot replace the new observation or its cursors', async ({ page }) => {
  await page.clock.install()
  await setUiPreferences(page, 'dark', 'en')
  const nextStartedAt = '2026-08-20T10:01:00Z'
  let selectingNextManager = false
  let oldResponseReturned = false
  let markOldPollStarted!: () => void
  let releaseOldPoll!: () => void
  const oldPollStarted = new Promise<void>(resolve => { markOldPollStarted = resolve })
  const oldPollReleased = new Promise<void>(resolve => { releaseOldPoll = resolve })
  const nextPolls: { afterId: string | null; deliveryAfterId: string | null; startedAt: string | null }[] = []
  const { writes, respond } = onboardingWrites()
  await mockAdminApi(page, {
    'GET /api/v1/admin/onboarding/status': async (request: Request) => {
      const params = new URL(request.url()).searchParams
      if (!params.has('after_id')) return selectingNextManager
        ? onboardingResponse({ started_at: nextStartedAt, next_after_id: 50, next_delivery_after_id: 'uv-baseline' })
        : onboardingResponse({ next_delivery_after_id: 'pip-baseline' })
      if (params.get('delivery_after_id') === 'pip-baseline') {
        markOldPollStarted()
        await oldPollReleased
        oldResponseReturned = true
        return onboardingResponse({ next_after_id: 60, next_delivery_after_id: 'late-pip-hit',
          delivery_events: [delivery(160, 'hit', { created_at: '2026-08-20T10:01:01Z' })] })
      }
      nextPolls.push({ afterId: params.get('after_id'), deliveryAfterId: params.get('delivery_after_id'), startedAt: params.get('started_at') })
      return onboardingResponse({ started_at: nextStartedAt, next_after_id: 50, next_delivery_after_id: 'uv-metadata',
        delivery_events: [metadataDelivery(161, 'miss', { created_at: '2026-08-20T10:01:02Z' })] })
    },
    'PUT /api/v1/admin/onboarding': respond,
  })
  await page.goto(VERIFY_URL)
  await expect.poll(() => storedObservation(page)).toMatchObject({ managerId: 'pip', afterId: 10, deliveryAfterId: 'pip-baseline' })
  await page.clock.fastForward(2_600)
  await oldPollStarted
  try {
    selectingNextManager = true
    await page.locator('[data-quickstart-pane="python"] [data-manager="uv"]').click()
    await expect(result(page).getByRole('heading', { name: 'Waiting for a related request', exact: true })).toBeVisible()
    await expect.poll(() => storedObservation(page)).toMatchObject({ managerId: 'uv', startedAt: nextStartedAt, afterId: 50, deliveryAfterId: 'uv-baseline' })
    expect(await storedObservation(page)).not.toHaveProperty('firstCacheHit')
  } finally {
    releaseOldPoll()
  }
  await expect.poll(() => oldResponseReturned).toBe(true)
  await page.clock.fastForward(2_600)
  await expect(result(page).getByRole('heading', { name: 'Related request detected', exact: true })).toBeVisible()
  expect(nextPolls[0]).toEqual({ afterId: '50', deliveryAfterId: 'uv-baseline', startedAt: nextStartedAt })
  await expect(page.locator('[data-verify-event]')).toContainText('CACHE MISS · HTTP 200')
  const observation = await storedObservation(page)
  expect(observation).toMatchObject({ managerId: 'uv', deliveryAfterId: 'uv-metadata' })
  expect(observation).not.toHaveProperty('successfulDownload')
  expect(writes).toEqual([])
})

for (const { name, events, title } of [
  { name: 'a policy block', events: { next_after_id: 11, events: [requestEvent(11, 'blocked', 403)] }, title: 'Request blocked' },
  { name: 'a cancelled body despite a MISS', events: { delivery_events: [delivery(101, 'miss', { delivery_result: 'cancelled', successful_artifact_download: false })] }, title: 'Request failed' },
]) {
  test(`${name} is an observed failure, never a verified download`, async ({ page }) => {
    await setUiPreferences(page, 'dark', 'en')
    const { writes, respond } = onboardingWrites()
    await mockAdminApi(page, {
      'GET /api/v1/admin/onboarding/status': (request: Request) => isBaseline(request)
        ? onboardingResponse({ status: 'not_started' })
        : onboardingResponse({ status: 'not_started', ...events }),
      'PUT /api/v1/admin/onboarding': respond,
    })
    await page.goto(VERIFY_URL)
    await expect(result(page).getByRole('heading', { name: title, exact: true })).toBeVisible()
    await expect(result(page).getByRole('heading', { name: 'Artifact delivered' })).toHaveCount(0)
    await expect(result(page).getByRole('button', { name: 'Skip verification', exact: true })).toBeVisible()
    expect(writes).toEqual([])
  })
}

test('a newer allowed request or delivery replaces an earlier failure in the result', async ({ page }) => {
  await page.clock.install()
  await setUiPreferences(page, 'dark', 'en')
  let stage = 0
  await mockAdminApi(page, {
    'GET /api/v1/admin/onboarding/status': (request: Request) => {
      if (isBaseline(request)) return onboardingResponse()
      if (stage === 0) return onboardingResponse({ next_after_id: 11, events: [requestEvent(11, 'blocked', 403)] })
      if (stage === 1) return onboardingResponse({ next_after_id: 11, delivery_events: [metadataDelivery(101, 'miss', { created_at: '2026-08-20T10:00:02Z' })] })
      if (stage === 2) return onboardingResponse({ next_after_id: 11, delivery_events: [delivery(102, 'unknown', { version: '', status_code: 502, bytes_sent: 0, delivery_result: 'unknown', successful_artifact_download: false, created_at: '2026-08-20T10:00:03Z' })] })
      return onboardingResponse({ next_after_id: 11, delivery_events: [delivery(103, 'miss', { created_at: '2026-08-20T10:00:04Z' })] })
    },
  })
  await page.goto(VERIFY_URL)
  await page.clock.fastForward(2_600)
  await expect(result(page).getByRole('heading', { name: 'Request blocked', exact: true })).toBeVisible()
  await expect(page.locator('[data-verify-event]')).toContainText('BLOCK · HTTP 403')
  stage = 1
  await page.clock.fastForward(2_600)
  await expect(result(page).getByRole('heading', { name: 'Related request detected', exact: true })).toBeVisible()
  await expect(page.locator('[data-verify-event]')).not.toContainText('BLOCK')
  stage = 2
  await page.clock.fastForward(2_600)
  await expect(result(page).getByRole('heading', { name: 'Request failed', exact: true })).toBeVisible()
  stage = 3
  await page.clock.fastForward(2_600)
  await expect(result(page).getByRole('heading', { name: 'Artifact delivered', exact: true })).toBeVisible()
})

test('upstream warnings follow the ecosystem, name the fake-IP cause and link to Upstreams', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await setUiPreferences(page, 'light', 'en')
  const fakeIP = { code: 'egress_fake_ip' as const, address: '198.18.0.65', range: '198.18.0.0/15' }
  await mockAdminApi(page, {
    'GET /api/v1/admin/onboarding/status': onboardingResponse(),
    'GET /api/v1/admin/upstreams': { items: [
      { ...failingUpstream(1, 'pypi', 'tuna'), last_failure: fakeIP },
      { ...failingUpstream(2, 'pypi', 'official'), last_failure: fakeIP },
      { ...failingUpstream(3, 'pypi', 'lan-mirror'), last_failure: { code: 'timeout' as const } },
      { ...failingUpstream(4, 'npm', 'node-official'), last_failure: { code: 'timeout' as const } },
    ], total: 4 },
  })
  await page.goto(VERIFY_URL)
  const warning = page.locator('[data-verify-upstream-warning]')
  await expect(warning).toContainText('Related upstreams need attention: tuna, official, lan-mirror.')
  await expect(warning.locator('[data-verify-upstream-failure="egress_fake_ip"]')).toContainText(
    'The DNS that Depsilo uses resolves the hosts of tuna, official into fake-IP ranges such as 198.18.0.0/15 and 2001:2::/48',
  )
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  // #root clips overflow, so scrollWidth alone would not see a remedy whose
  // unbreakable variable runs past the right edge.
  const remedy = await warning.locator('[data-verify-upstream-failure="egress_fake_ip"]').boundingBox()
  expect(remedy!.x + remedy!.width).toBeLessThanOrEqual(320)
  expect((await new AxeBuilder({ page }).include('[data-quickstart-verify]').withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])

  // Node.js: its own upstream, no fake-IP remedy.
  await page.locator('[data-catalog-entry="node"]:visible').click()
  const node = page.locator('[data-quickstart-pane="node"]')
  await node.locator('[data-manager="npm"]').click()
  await node.locator('[data-quickstart-verify] summary').click()
  await expect(warning).toContainText('Related upstreams need attention: node-official.')
  await expect(page.locator('[data-verify-upstream-failure]')).toHaveCount(0)
  await warning.getByRole('link', { name: 'View upstreams', exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/upstreams$/)
})

test('a failed readiness check and an unreachable standby stay notes that lead to the Overview', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  await mockAdminApi(page, {
    'GET /api/v1/admin/onboarding/status': onboardingResponse({ status: 'not_started' }),
    'GET /ready': { status: 503, body: { status: 'not_ready', version: 'dev', checks: { database: 'ready', storage: 'unavailable' } } },
    'GET /api/v1/admin/upstreams': { items: [
      { ...failingUpstream(1, 'pypi', 'tuna'), healthy: true, has_observations: true, avg_latency_ms: 90, success_rate: 1 },
      { ...failingUpstream(2, 'pypi', 'official'), has_observations: true, in_use: false, official: true },
    ], total: 2 },
  })
  await page.goto(VERIFY_URL)
  await expect(page.locator('[data-verify-standby]')).toHaveText('Unreachable standby upstream: official. Requests go to the upstream in use.')
  await expect(page.locator('[data-verify-upstream-warning]')).toHaveCount(0)
  const readiness = page.getByRole('alert').filter({ hasText: 'A required database or storage check failed.' })
  await expect(readiness).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copy test command', exact: true })).toBeEnabled()
  await readiness.getByRole('link', { name: 'View service status', exact: true }).click()
  await expect(page).toHaveURL(/\/admin$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
})

test('Docker Hub activation stays restart-managed inside the Docker check', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  let saved = false
  let restarted = false
  const state = () => ({ configured: saved, effective: restarted, docker_hub: saved && restarted,
    pending_restart: saved && !restarted, config_writable: true, blocked_by_override: false })
  await mockAdminApi(page, {
    'GET /api/v1/admin/onboarding/status': onboardingResponse(),
    'GET /api/v1/admin/docker/bootstrap': state,
    'POST /api/v1/admin/docker/bootstrap': () => { saved = true; return state() },
  })
  await page.goto('/')
  await page.locator('[data-catalog-entry="container"]:visible').click()
  const pane = page.locator('[data-quickstart-pane="container"]')
  await pane.locator('[data-manager="docker"]').click()
  await pane.locator('[data-quickstart-verify] summary').click()
  await expect(page.getByText('Docker image proxying is off.', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Enable Docker Hub' }).click()
  await expect(page.getByText('Restart Depsilo to activate Docker proxying', { exact: false })).toBeVisible()
  restarted = true
  await expect.poll(() => storedObservation(page)).toMatchObject({ languageId: 'container', managerId: 'docker' })
  await page.reload()
  await expect(pane.locator('[data-manager="docker"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Docker Hub proxy is active.', { exact: false })).toBeVisible()
})

test('the verified check stays readable in Chinese and English without overflow, and passes axe', async ({ page }) => {
  await page.clock.install()
  await setUiPreferences(page, 'dark', 'zh')
  let verified = false
  await mockAdminApi(page, {
    'GET /api/v1/admin/onboarding/status': (request: Request) => verified && !isBaseline(request)
      ? onboardingResponse({ delivery_events: [delivery(101, 'hit')] })
      : onboardingResponse(),
  })
  await page.goto(VERIFY_URL)
  await expect(page.getByRole('region', { name: '验证结果', exact: true }).getByRole('heading', { name: '等待相关请求', exact: true })).toBeVisible()
  await expect(check(page).getByText('验证首个请求', { exact: true })).toBeVisible()
  verified = true
  await page.clock.fastForward(2_600)
  await expect(page.getByRole('heading', { name: '已确认缓存命中', exact: true })).toBeVisible()
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  }
  await setUiPreferences(page, 'light', 'en')
  await page.reload()
  await expect(result(page).getByRole('heading', { name: 'Cache hit confirmed', exact: true })).toBeVisible()
  await expect(result(page).getByRole('link', { name: 'View overview', exact: true })).toBeVisible()
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations).toEqual([])
})
