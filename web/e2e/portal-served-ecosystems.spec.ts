import type { Request } from '@playwright/test'
import { expect, mockAdminApi, setUiPreferences, test } from './fixtures/admin-api'

test.use({ initialToken: null })

const baseStats = {
  service: { status: 'healthy', version: 'v0.16.0', uptime_seconds: 3600, offline: false },
  ecosystems: ['pypi', 'apt', 'npm', 'go', 'cargo', 'maven', 'rubygems', 'composer', 'nuget', 'cran', 'alpine', 'helm'],
  today: { total_requests: 0, hit_count: 0, miss_count: 0, hit_rate: 0, bytes_served: 0, bytes_saved: 0 },
  week: { total_requests: 0, hit_count: 0, hit_rate: 0, bytes_saved: 0 },
  cache: { total_files: 0, total_size_bytes: 0 },
  series: { interval_minutes: 5, points: [] },
  upstreams: [
    { id: 1, name: 'pypi-mirror', adapter: 'pypi', url: 'https://pypi.example', healthy: true, avg_latency_ms: 40, success_rate: 1, has_observations: true },
  ],
  extra_indexes: [],
}

// What an instance serves before setup and after a default setup: neither
// Docker nor Helm.
const defaultEcosystems = ['pypi', 'apt', 'npm', 'go', 'cargo', 'maven', 'rubygems', 'composer', 'nuget', 'conda', 'cran', 'alpine', 'huggingface']

test('a guide for an ecosystem this instance does not serve says how to enable it', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  await mockAdminApi(page, { 'GET /api/v1/stats': baseStats })
  await page.goto('/')
  const primary = page.locator('[data-quickstart-primary]')

  // Served ecosystems keep their commands.
  await primary.getByRole('button', { name: /^Node\.js\b/ }).click()
  const node = primary.locator('[data-quickstart-pane="node"]')
  await node.getByRole('button', { name: 'npm', exact: true }).click()
  await expect(node.locator('pre').first()).toContainText('/npm/')
  await expect(node.locator('[data-quickstart-not-served]')).toHaveCount(0)

  // Docker is not served: the catalog says so and the guide explains how to enable it.
  const container = primary.locator('[data-catalog-entry="container"]')
  await expect(container).toHaveAttribute('data-not-served', 'true')
  await container.click()
  const pane = primary.locator('[data-quickstart-pane="container"]')
  await pane.getByRole('button', { name: 'Docker', exact: true }).click()
  const notice = pane.locator('[data-quickstart-not-served="docker"]')
  await expect(notice).toContainText('Container is not enabled on this instance')
  await expect(notice).toContainText('Enable Docker Hub')
  await expect(pane.locator('pre')).toHaveCount(0)

  await primary.locator('[data-catalog-entry="huggingface"]').click()
  const hf = primary.locator('[data-quickstart-pane="huggingface"]')
  await hf.getByRole('button', { name: 'hf', exact: true }).click()
  await expect(hf.locator('[data-quickstart-not-served="huggingface"]')).toBeVisible()

  // Conda sits under Python but uses its own route, which is not served here.
  await expect(primary.locator('[data-catalog-entry="python"]')).not.toHaveAttribute('data-not-served', 'true')
  await primary.locator('[data-catalog-entry="python"]').click()
  const python = primary.locator('[data-quickstart-pane="python"]')
  await python.getByRole('button', { name: 'Conda', exact: true }).click()
  await expect(python.locator('[data-quickstart-not-served="other"]')).toContainText('Conda is not enabled on this instance')
})

test('Hugging Face is served by default and its guide says to keep HF_TOKEN; Helm says how to add a repository', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  await mockAdminApi(page, { 'GET /api/v1/stats': { ...baseStats, ecosystems: defaultEcosystems } })
  await page.goto('/')
  const primary = page.locator('[data-quickstart-primary]')

  await expect(primary.locator('[data-catalog-entry="huggingface"]')).not.toHaveAttribute('data-not-served', 'true')
  await primary.locator('[data-catalog-entry="huggingface"]').click()
  const hf = primary.locator('[data-quickstart-pane="huggingface"]')
  await hf.getByRole('button', { name: 'hf', exact: true }).click()
  await expect(hf.locator('[data-quickstart-not-served]')).toHaveCount(0)
  await expect(hf.locator('[data-quickstart-notes]')).toContainText('Keep HF_TOKEN set')
  await expect(hf.locator('[data-quickstart-notes]')).toContainText('sends it only to huggingface.co')
  await expect(hf).not.toContainText('verbatim')

  await primary.locator('[data-catalog-entry="python"]').click()
  const python = primary.locator('[data-quickstart-pane="python"]')
  await python.getByRole('button', { name: 'Conda', exact: true }).click()
  await expect(python.locator('[data-quickstart-notes]')).toContainText('200 or more people')
  await expect(python.locator('[data-quickstart-notes] pre')).toContainText('/conda/conda-forge')

  await expect(primary.locator('[data-catalog-entry="kubernetes"]')).toHaveAttribute('data-not-served', 'true')
  await primary.locator('[data-catalog-entry="kubernetes"]').click()
  const helm = primary.locator('[data-quickstart-pane="kubernetes"]')
  await helm.getByRole('button', { name: 'Helm', exact: true }).click()
  await expect(helm.locator('[data-quickstart-not-served="helm"]')).toContainText('[[helm.upstreams]]')
})

// Every pane opens on AI setup. For an ecosystem this instance does not
// serve, the agent prompt would wire routes that answer 404
// ECOSYSTEM_NOT_SERVED (`helm repo add` fails in CI), so the tab shows how to
// enable it instead, before any manager is chosen.
test('the AI setup of an ecosystem this instance does not serve says how to enable it', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  const requested: (string | null)[] = []
  await mockAdminApi(page, {
    'GET /api/v1/stats': { ...baseStats, ecosystems: defaultEcosystems },
    'GET /api/v1/integration-prompt': (request: Request) => {
      const ecosystem = new URL(request.url()).searchParams.get('ecosystem')
      requested.push(ecosystem)
      return { status: 200, body: `## Scope — ${ecosystem ?? 'all'}`, contentType: 'text/plain; charset=utf-8', serialize: 'text' }
    },
  })
  await page.goto('/')
  const primary = page.locator('[data-quickstart-primary]')

  // The stats have arrived once the catalog marks the entry.
  await expect(primary.locator('[data-catalog-entry="kubernetes"]')).toHaveAttribute('data-not-served', 'true')
  await primary.locator('[data-catalog-entry="kubernetes"]').click()
  const kubernetes = primary.locator('[data-quickstart-pane="kubernetes"]')
  await expect(kubernetes.getByRole('button', { name: 'AI setup' })).toHaveAttribute('aria-pressed', 'true')
  const helmNotice = kubernetes.locator('[data-quickstart-not-served="helm"]')
  await expect(helmNotice).toContainText('Kubernetes is not enabled on this instance')
  await expect(helmNotice).toContainText('[[helm.upstreams]]')
  await expect(kubernetes.locator('pre')).toHaveCount(0)
  await expect(kubernetes.locator('[data-quickstart-full-prompt]')).toHaveCount(0)

  await primary.locator('[data-catalog-entry="container"]').click()
  const container = primary.locator('[data-quickstart-pane="container"]')
  await expect(container.getByRole('button', { name: 'AI setup' })).toHaveAttribute('aria-pressed', 'true')
  await expect(container.locator('[data-quickstart-not-served="docker"]')).toContainText('Enable Docker Hub')
  await expect(container.locator('pre')).toHaveCount(0)

  // A language with a served manager keeps the hand-off.
  await primary.locator('[data-catalog-entry="python"]').click()
  const python = primary.locator('[data-quickstart-pane="python"]')
  await expect(python.getByRole('button', { name: 'AI setup' })).toHaveAttribute('aria-pressed', 'true')
  await expect(python.locator('[data-quickstart-not-served]')).toHaveCount(0)
  await expect(python.locator('pre').first()).toContainText('/api/v1/integration-prompt?ecosystem=python')
  await expect.poll(() => requested).toContain('python')
  expect(requested).not.toContain('kubernetes')
  expect(requested).not.toContain('container')
})

test('an isolated instance shows its mode and offers only Python', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  await mockAdminApi(page, {
    'GET /api/v1/stats': {
      ...baseStats,
      service: { ...baseStats.service, offline: true },
      ecosystems: ['pypi'],
      upstreams: [{ ...baseStats.upstreams[0], has_observations: false }],
      // The PyTorch index stays configured in isolated mode, where its route
      // answers 503. The server then reports no extra index, and the Portal
      // leaves out one that a server still reports.
      extra_indexes: [{ name: 'pytorch', kind: 'pytorch', path: 'pypi-torch' }],
    },
  })
  await page.goto('/')

  const band = page.getByRole('region', { name: 'Service status' })
  await expect(band.locator('[data-status-band-mode="isolated"]')).toHaveText('Isolated mode')
  await expect(band).toContainText('Not contacted')

  const primary = page.locator('[data-quickstart-primary]')
  await expect(primary.locator('[data-catalog-entry="python"]')).not.toHaveAttribute('data-not-served', 'true')
  await expect(primary.locator('[data-catalog-entry="node"]')).toHaveAttribute('data-not-served', 'true')
  await primary.locator('[data-catalog-entry="node"]').click()
  const node = primary.locator('[data-quickstart-pane="node"]')
  // The pane opens on AI setup, which has nothing to hand over either.
  await expect(node.getByRole('button', { name: 'AI setup' })).toHaveAttribute('aria-pressed', 'true')
  await expect(node.locator('[data-quickstart-not-served="isolated"]')).toContainText('isolated mode')
  await expect(node.locator('pre')).toHaveCount(0)
  await node.getByRole('button', { name: 'npm', exact: true }).click()
  await expect(node.locator('[data-quickstart-not-served="isolated"]')).toContainText('isolated mode')

  // Python keeps its guides, without the PyTorch index command.
  await primary.locator('[data-catalog-entry="python"]').click()
  const python = primary.locator('[data-quickstart-pane="python"]')
  for (const manager of ['pip', 'uv', 'venv']) {
    await python.getByRole('button', { name: manager, exact: true }).click()
    await expect(python.locator('pre').first()).toContainText('/pypi/simple/')
    await expect(python.locator('[data-pytorch-index]')).toHaveCount(0)
  }
})

test('a server that does not report its ecosystems labels nothing', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  const { ecosystems: _omitted, ...legacy } = baseStats
  void _omitted
  await mockAdminApi(page, { 'GET /api/v1/stats': legacy })
  await page.goto('/')
  const primary = page.locator('[data-quickstart-primary]')
  await expect(primary.locator('[data-not-served]')).toHaveCount(0)
})

// The default instance serves neither Docker nor Helm, so phones always show
// not-served entries in the sideways-scrolling catalog rail. Their
// screen-reader label must scroll with the rail, not widen the page, and so
// must the notice such an entry opens on.
for (const width of [480, 390, 320]) {
  test(`not-served catalog entries keep the page within a ${width} px screen`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await setUiPreferences(page, 'light', 'en')
    await mockAdminApi(page, { 'GET /api/v1/stats': baseStats })
    await page.goto('/')
    const primary = page.locator('[data-quickstart-primary]')
    const container = primary.locator('[data-catalog-entry="container"]').first()
    await expect(container).toHaveAttribute('data-not-served', 'true')
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(await overflow()).toBeLessThanOrEqual(0)

    await container.click()
    const notice = primary.locator('[data-quickstart-pane="container"] [data-quickstart-not-served="docker"]')
    await expect(notice).toBeVisible()
    const box = await notice.boundingBox()
    expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true)
    expect(await overflow()).toBeLessThanOrEqual(0)
  })
}
