import AxeBuilder from '@axe-core/playwright'
import type { Request } from '@playwright/test'
import type { AdminUpstream, AdminUpstreamListResponse, UpstreamMutationRequest } from '../src/lib/adminApi.types'
import { expect, mockAdminApi, setUiPreferences, test } from './fixtures/admin-api'

const timestamp = '2026-12-10T08:00:00Z'

function upstream(id: number, overrides: Partial<AdminUpstream>): AdminUpstream {
  return {
    id, adapter_type: 'pypi', name: `source-${id}`, url: `https://source-${id}.example`, proxy: '',
    priority: 10, probe_mode: 'active', probe_interval: '30m0s', via: '', healthy: true,
    has_observations: true, runtime_sample_count: 4, avg_latency_ms: 40 + id, success_rate: 1,
    last_checked_at: timestamp, worker_running: true, proxy_source: '', last_failure: null,
    repos: [], forward_credentials: false, builtin: true, official: false, in_use: false,
    created_at: timestamp, updated_at: timestamp, ...overrides,
  }
}

// Built-in groups as an instance in mainland China sees them: the mirrors
// lead, the official sources stand by, one unreachable.
const builtins: AdminUpstream[] = [
  upstream(1, { name: 'tuna', url: 'https://pypi.tuna.tsinghua.edu.cn', in_use: true }),
  upstream(2, { name: 'official', url: 'https://pypi.org', official: true, healthy: false, avg_latency_ms: 0, success_rate: 0 }),
  upstream(3, { name: 'campus', url: 'https://pypi.campus.example', priority: 1, builtin: false, in_use: false }),
  upstream(11, { adapter_type: 'apt', name: 'tuna', url: 'https://mirrors.tuna.tsinghua.edu.cn', in_use: true }),
  upstream(12, { adapter_type: 'apt', name: 'debian', url: 'https://deb.debian.org', repos: ['debian', 'debian-security'], official: true }),
  upstream(21, { adapter_type: 'huggingface', name: 'hf-mirror', url: 'https://hf-mirror.com', in_use: true }),
  upstream(22, { adapter_type: 'huggingface', name: 'official', url: 'https://huggingface.co', official: true, forward_credentials: true }),
]

const list = (items: AdminUpstream[]): AdminUpstreamListResponse => ({ items, total: items.length })

test('built-in groups show their rule, roles, badges and scopes, and pass axe', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await setUiPreferences(page, 'light', 'en')
  await mockAdminApi(page, { 'GET /api/v1/admin/upstreams': list(builtins) })
  await page.goto('/admin/upstreams')

  const pypi = page.locator('[data-upstream-group="pypi"]')
  // A shared tier is named in the panel; the switching rule is said once, next to the health filter.
  await expect(pypi.locator('[data-upstream-tier-caption="10"]')).toHaveText('Priority 10')
  await expect(page.locator('[data-upstream-tier-rule]')).toHaveAccessibleName('Within one priority, Depsilo keeps the first member unless another answers at least twice as fast')
  // The pinned operator row at priority 1 is alone in its tier: no caption.
  await expect(pypi.locator('[data-upstream-tier-caption]')).toHaveCount(1)
  const rows = pypi.locator('[data-upstream-row]')
  await expect(rows.first()).toContainText('campus')
  const tuna = pypi.locator('[data-upstream-row]').filter({ hasText: 'pypi.tuna.tsinghua.edu.cn' })
  await expect(tuna.locator('[data-upstream-role="in_use"]')).toHaveText('In use')
  await expect(tuna.locator('[data-upstream-badge]')).toHaveText(['Built-in'])
  const official = pypi.locator('[data-upstream-row]').filter({ hasText: 'https://pypi.org' })
  await expect(official.locator('[data-upstream-role="standby"]')).toHaveText('Standby')
  await expect(official.locator('[data-upstream-badge]')).toHaveText(['Built-in', 'Official'])

  const debian = page.locator('[data-upstream-group="apt"] [data-upstream-row]').filter({ hasText: 'deb.debian.org' })
  await expect(debian.locator('[data-upstream-repos]')).toHaveText('Repositories: debian, debian-security')
  const hub = page.locator('[data-upstream-group="huggingface"] [data-upstream-row]').filter({ hasText: 'https://huggingface.co' })
  await expect(hub.locator('[data-upstream-badge="forwards_credentials"]')).toHaveText('Receives client tokens')

  // An unreachable standby is not something to attend to.
  await page.goto('/admin/upstreams?status=attention')
  await expect(page.locator('[data-upstream-row]')).toHaveCount(0)

  await page.goto('/admin/upstreams')
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(result.violations).toEqual([])
})

for (const viewport of [{ width: 1440, height: 1000 }, { width: 320, height: 844 }]) {
  test(`the attention filter counts what it lists, never an unreachable standby, at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await setUiPreferences(page, 'light', 'en')
    await mockAdminApi(page, { 'GET /api/v1/admin/upstreams': list(builtins) })
    await page.goto('/admin/upstreams?status=attention')

    const filters = page.getByRole('group', { name: 'Filter upstreams by health' })
    const attention = filters.getByRole('button', { name: /^Needs attention/ })
    await expect(attention).toHaveAttribute('aria-pressed', 'true')
    await expect(attention).toHaveAccessibleName('Needs attention 0')
    await expect(page.locator('[data-upstream-row]')).toHaveCount(0)
    await expect(page.getByText('No upstreams match this health filter')).toBeVisible()
    // The standby is still a fact under its health.
    await expect(filters.getByRole('button', { name: /^Failed/ })).toHaveAccessibleName('Failed 1')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)

    // A member in use that fails is counted and listed.
    await mockAdminApi(page, {
      'GET /api/v1/admin/upstreams': list([{ ...builtins[0], healthy: false, avg_latency_ms: 0, success_rate: 0 }, ...builtins.slice(1)]),
    })
    await page.reload()
    await expect(attention).toHaveAccessibleName('Needs attention 1')
    await expect(page.locator('[data-upstream-row]')).toHaveCount(1)
    await expect(page.locator('[data-upstream-row]')).toContainText('pypi.tuna.tsinghua.edu.cn')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)
  })
}

test('changing where a built-in points asks for confirmation before it stops following releases', async ({ page }) => {
  const updates: UpstreamMutationRequest[] = []
  await setUiPreferences(page, 'light', 'en')
  await mockAdminApi(page, {
    'GET /api/v1/admin/upstreams': list(builtins),
    'PUT /api/v1/admin/upstreams/1': (request: Request) => {
      const body = request.postDataJSON() as UpstreamMutationRequest
      updates.push(body)
      return { ...builtins[0], ...body, builtin: false }
    },
  })
  await page.goto('/admin/upstreams')
  const dialog = page.getByRole('dialog', { name: 'Edit upstream' })

  // A proxy is how Depsilo reaches the row: the built-in stays managed.
  await page.getByRole('button', { name: 'Edit tuna', exact: true }).first().click()
  await dialog.getByLabel('HTTP proxy (optional)', { exact: true }).fill('http://10.0.0.9:3128')
  await expect(dialog.locator('[data-upstream-detach-hint]')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

  await page.getByRole('button', { name: 'Edit tuna', exact: true }).first().click()
  await dialog.getByLabel('URL', { exact: true }).fill('https://mirrors.example.test/pypi')
  await expect(dialog.locator('[data-upstream-detach-hint]')).toContainText('later releases stop updating it')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog.locator('[data-upstream-save-confirmation]')).toContainText('later releases stop updating it')
  expect(updates).toHaveLength(0)
  await dialog.getByRole('button', { name: 'Save and stop automatic updates' }).click()
  await expect(dialog).toBeHidden()
  expect(updates).toHaveLength(1)
  expect(updates[0].url).toBe('https://mirrors.example.test/pypi')
})

test('trusting a Hugging Face host other than huggingface.co with client tokens is warned about twice', async ({ page }) => {
  const creates: UpstreamMutationRequest[] = []
  await setUiPreferences(page, 'light', 'en')
  await mockAdminApi(page, {
    'GET /api/v1/admin/upstreams': list(builtins),
    'POST /api/v1/admin/upstreams': (request: Request) => {
      const body = request.postDataJSON() as UpstreamMutationRequest
      creates.push(body)
      return upstream(30, { ...body, builtin: false, forward_credentials: Boolean(body.forward_credentials) })
    },
  })
  await page.goto('/admin/upstreams')
  await page.getByRole('button', { name: 'Add upstream', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add upstream' })
  await dialog.getByLabel('Type', { exact: true }).selectOption('huggingface')
  await dialog.getByLabel('Name', { exact: true }).fill('team-hub')
  await dialog.getByLabel('URL', { exact: true }).fill('https://hf.team.example')
  const trust = dialog.locator('[data-upstream-forward-credentials]')
  await expect(trust).not.toBeChecked()
  await trust.check()
  await expect(dialog.locator('[data-upstream-trust-warning]')).toContainText('sees the Hugging Face token of every client')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog.locator('[data-upstream-save-confirmation]')).toContainText('sees the Hugging Face token of every client')
  expect(creates).toHaveLength(0)
  await dialog.getByRole('button', { name: 'Save and send tokens to this host' }).click()
  await expect(dialog).toBeHidden()
  expect(creates).toEqual([expect.objectContaining({ adapter_type: 'huggingface', url: 'https://hf.team.example', forward_credentials: true })])
  expect(creates[0]).not.toHaveProperty('repos')
})

test('an APT upstream takes repository scopes and a deleted built-in can be restored', async ({ page }) => {
  let items = builtins.filter(item => item.id !== 2)
  const creates: UpstreamMutationRequest[] = []
  const restores: unknown[] = []
  await setUiPreferences(page, 'light', 'en')
  await mockAdminApi(page, {
    'GET /api/v1/admin/upstreams': () => list(items),
    'POST /api/v1/admin/upstreams': (request: Request) => {
      const body = request.postDataJSON() as UpstreamMutationRequest
      creates.push(body)
      return upstream(40, { ...body, builtin: false })
    },
    'POST /api/v1/admin/upstreams/restore-builtin': (request: Request) => {
      restores.push(request.postDataJSON())
      items = builtins
      return list(builtins.filter(item => item.adapter_type === 'pypi'))
    },
  })
  await page.goto('/admin/upstreams')

  await page.getByRole('button', { name: 'Add upstream', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add upstream' })
  await dialog.getByLabel('Type', { exact: true }).selectOption('apt')
  await dialog.getByLabel('Name', { exact: true }).fill('campus')
  await dialog.getByLabel('URL', { exact: true }).fill('https://apt.campus.example')
  await dialog.getByLabel('Repositories', { exact: true }).fill('Ubuntu')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog.getByLabel('Repositories', { exact: true })).toHaveAttribute('aria-invalid', 'true')
  await dialog.getByLabel('Repositories', { exact: true }).fill('ubuntu, ubuntu-ports')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(creates).toEqual([expect.objectContaining({ adapter_type: 'apt', repos: ['ubuntu', 'ubuntu-ports'] })])
  expect(creates[0]).not.toHaveProperty('forward_credentials')

  // PyPI lacks its official built-in: it can be restored; APT lacks some too.
  const restore = page.locator('[data-upstream-restore="pypi"]')
  await expect(restore).toHaveAccessibleName('Restore the built-in PyPI upstreams (1 missing)')
  await restore.click()
  await expect.poll(() => restores).toEqual([{ adapter_type: 'pypi' }])
  await expect(page.locator('[data-upstream-restore="pypi"]')).toHaveCount(0)
})

test('deleting a built-in says it stays removed until restored', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  await mockAdminApi(page, { 'GET /api/v1/admin/upstreams': list(builtins) })
  await page.goto('/admin/upstreams')
  await page.getByRole('button', { name: 'Delete hf-mirror', exact: true }).click()
  await expect(page.locator('[data-upstream-delete-builtin]')).toContainText('Restore built-in upstreams brings it back')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'Delete campus', exact: true }).click()
  await expect(page.locator('[data-upstream-delete-builtin]')).toHaveCount(0)
})
