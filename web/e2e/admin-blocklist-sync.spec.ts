import AxeBuilder from '@axe-core/playwright'
import type { Request } from '@playwright/test'

import { blocklistEcosystem, blocklistStatus, expect, mockAdminApi, setUiPreferences, test } from './fixtures/admin-api'

const activated = '2026-12-10T06:00:00Z'

const servedStatus = blocklistStatus({ proxy_source: 'environment', proxy: 'http://proxy.internal:3128', running: true }, [
  blocklistEcosystem('npm', {
    state: 'importing', activated_at: activated, bytes_last_run: 98_317_146, bytes_total: 98_317_146,
    progress: { phase: 'archive', done: 98_400_000, total: 196_634_293 },
  }),
  blocklistEcosystem('pypi', {
    state: 'current', entries: 12_480, advisories: 12_169, activated_at: activated, imported_at: '2026-12-10T06:02:00Z',
    data_as_of: '2026-12-10T05:48:00Z', checked_at: '2026-12-10T07:00:00Z', last_full_check_at: '2026-12-09T06:02:00Z',
    next_check_at: '2026-12-10T08:00:00Z', bytes_last_run: 312, bytes_total: 12_179_689,
  }),
  blocklistEcosystem('go', {
    state: 'current', entries: 21, advisories: 21, activated_at: activated, imported_at: '2026-12-10T06:01:00Z',
    checked_at: '2026-12-10T07:00:00Z', next_check_at: '2026-12-10T08:00:00Z', held_deletions: 120,
  }),
  blocklistEcosystem('rubygems', {
    state: 'failing', entries: 900, advisories: 880, activated_at: activated, imported_at: '2026-12-09T06:00:00Z',
    last_error: 'GET https://osv-vulnerabilities.storage.googleapis.com/RubyGems/modified_id.csv: HTTP 503', error_kind: 'http_status', http_status: 503,
  }),
  blocklistEcosystem('nuget', {
    state: 'current', layout: 'archive_only', entries: 120, advisories: 118, activated_at: activated, imported_at: '2026-12-08T06:00:00Z',
    checked_at: '2026-12-10T06:00:00Z', next_check_at: '2026-12-11T06:00:00Z', bytes_last_run: 561_000, bytes_total: 1_683_000,
  }),
  blocklistEcosystem('maven', { state: 'waiting' }),
])

test('blocklist status shows each ecosystem\'s progress, data and remedy, and syncs one or all of them', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  const requests: unknown[] = []
  await mockAdminApi(page, {
    'GET /api/v1/admin/blocklist/status': servedStatus,
    'POST /api/v1/admin/blocklist/sync': (request: Request) => { requests.push(request.postDataJSON()); return { status: 202, body: { status: 'sync started' } } },
  })
  await page.goto('/admin/quarantine?tab=blocklist')

  await expect(page.getByText('http://proxy.internal:3128')).toBeVisible()
  await expect(page.getByText('from HTTPS_PROXY / HTTP_PROXY')).toBeVisible()
  await expect(page.getByText('Change-feed checks', { exact: true })).toBeVisible()
  await expect(page.getByText('every 1h', { exact: true })).toBeVisible()
  await expect(page.getByText('checks its change feed every 1h; one whose source publishes no change feed is marked archive only and checked once a day instead.')).toBeVisible()
  const table = page.getByRole('region', { name: 'Blocklist ecosystems table' })
  await expect(table.locator('[data-blocklist-ecosystem="nuget"]')).toContainText('archive only: checked once a day, downloading the malware block of each new archive (about 197 MB for npm); nothing is deleted')
  await expect(table.locator('[data-blocklist-ecosystem="npm"]')).toContainText('Downloading 50%')
  await expect(table.locator('[data-blocklist-ecosystem="npm"]')).toContainText('archive malware block')
  await expect(table.locator('[data-blocklist-ecosystem="pypi"]')).toContainText('12,169')
  await expect(table.locator('[data-blocklist-ecosystem="pypi"]')).toContainText('12,480 entries')
  await expect(table.locator('[data-blocklist-ecosystem="go"]')).toContainText('21 entries')
  await expect(table.locator('[data-blocklist-ecosystem="pypi"]')).toContainText('11.6 MB')
  await expect(table.locator('[data-blocklist-ecosystem="maven"]')).toContainText('downloads on first use')
  await expect(table.locator('[data-blocklist-ecosystem="cargo"]')).toContainText('Not served')
  await expect(table.locator('[data-blocklist-failure="rubygems"]')).toContainText('The source answered HTTP 503.')
  await expect(table.locator('[data-blocklist-ecosystem="rubygems"]')).toContainText('keeps blocking with its last data')

  await table.getByRole('button', { name: 'Download now: Maven' }).click()
  await expect.poll(() => requests).toEqual([{ ecosystem: 'maven' }])
  await expect(page.getByRole('status').filter({ hasText: 'Requested.' })).toBeVisible()

  await page.getByRole('button', { name: 'Sync now' }).click()
  await expect.poll(() => requests).toEqual([{ ecosystem: 'maven' }, {}])

  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(result.violations).toEqual([])
})

test('held deletions and a full check both need a confirmation', async ({ page }) => {
  await setUiPreferences(page, 'dark', 'en')
  const requests: unknown[] = []
  await mockAdminApi(page, {
    'GET /api/v1/admin/blocklist/status': servedStatus,
    'POST /api/v1/admin/blocklist/sync': (request: Request) => { requests.push(request.postDataJSON()); return { status: 202, body: { status: 'sync started' } } },
  })
  await page.goto('/admin/quarantine?tab=blocklist')

  const table = page.getByRole('region', { name: 'Blocklist ecosystems table' })
  await table.getByRole('button', { name: 'Apply: Go' }).click()
  const scoped = page.getByRole('dialog', { name: 'Run a full check of Go?' })
  await expect(scoped).toContainText('applies the 120 deletions held back by the per-run cap')
  await scoped.getByRole('button', { name: 'Cancel' }).click()
  await expect(scoped).toHaveCount(0)
  expect(requests).toEqual([])

  await table.getByRole('button', { name: 'Apply: Go' }).click()
  await page.getByRole('dialog', { name: 'Run a full check of Go?' }).getByRole('button', { name: 'Run full check' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(() => requests).toEqual([{ ecosystem: 'go', full: true }])

  await page.getByRole('button', { name: 'Full check' }).click()
  const everything = page.getByRole('dialog', { name: 'Run a full check?' })
  await expect(everything).toContainText('about 9 MB for npm')
  await everything.getByRole('button', { name: 'Run full check' }).click()
  await expect.poll(() => requests).toEqual([{ ecosystem: 'go', full: true }, { full: true }])
})

test('a refused full check keeps its dialog open with the server\'s reason', async ({ page }) => {
  await setUiPreferences(page, 'light', 'en')
  await mockAdminApi(page, {
    'GET /api/v1/admin/blocklist/status': servedStatus,
    'POST /api/v1/admin/blocklist/sync': { status: 503, body: { code: 'SERVER_SHUTTING_DOWN', message: 'blocklist sync is unavailable' } },
  })
  await page.goto('/admin/quarantine?tab=blocklist')
  await page.getByRole('button', { name: 'Full check' }).click()
  const dialog = page.getByRole('dialog', { name: 'Run a full check?' })
  await dialog.getByRole('button', { name: 'Run full check' }).click()
  await expect(dialog.getByRole('alert')).toContainText('blocklist sync is unavailable')
})

test('an isolated instance shows its last data and disables every sync action', async ({ page }) => {
  await setUiPreferences(page, 'light', 'zh')
  await mockAdminApi(page, {
    'GET /api/v1/admin/blocklist/status': blocklistStatus(
      { offline: true, proxy_source: undefined, proxy: undefined },
      ['npm', 'pypi', 'cargo', 'rubygems', 'composer', 'nuget', 'go', 'maven'].map(name => blocklistEcosystem(name, {
        state: 'offline',
        ...(name === 'pypi' ? { entries: 12_480, advisories: 12_169, imported_at: '2026-12-01T00:00:00Z', data_as_of: '2026-12-01T00:00:00Z' } : {}),
      })),
    ),
  })
  await page.goto('/admin/quarantine?tab=blocklist')
  await expect(page.getByText('隔离模式：本实例从不下载恶意包数据，检查沿用上次同步的数据。')).toBeVisible()
  await expect(page.getByRole('button', { name: '立即同步' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '完整检查' })).toBeDisabled()
  await expect(page.getByRole('button', { name: /立即下载|立即重试|执行/ })).toHaveCount(0)
  const table = page.getByRole('region', { name: '恶意包名单生态表格' })
  await expect(table.locator('[data-blocklist-ecosystem="pypi"]')).toContainText('沿用上次同步的数据')
  await expect(table.locator('[data-blocklist-ecosystem="pypi"]')).toContainText('12,169')
  await expect(table.locator('[data-blocklist-ecosystem="pypi"]')).toContainText('12,480 个条目')
})

test('the ecosystem list fits a 320px screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 })
  await setUiPreferences(page, 'dark', 'en')
  await mockAdminApi(page, { 'GET /api/v1/admin/blocklist/status': servedStatus })
  await page.goto('/admin/quarantine?tab=blocklist')
  const list = page.locator('[data-blocklist-mobile-list]')
  await expect(list.locator('[data-blocklist-ecosystem="npm"]')).toContainText('Downloading 50%')
  await expect(list.locator('[data-blocklist-failure="rubygems"]')).toBeVisible()
  await expect(list.getByRole('button', { name: 'Download now: Maven' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Blocklist ecosystems table' })).toBeHidden()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  // The archive-only note wraps beside the ecosystem's name instead of
  // pushing the row wider or over the name.
  const archiveOnly = list.locator('[data-blocklist-ecosystem="nuget"]')
  const [name, note, row] = await Promise.all([
    archiveOnly.getByText('NuGet', { exact: true }).boundingBox(),
    archiveOnly.getByText(/^archive only:/).boundingBox(),
    archiveOnly.boundingBox(),
  ])
  expect(name && note && row && name.x + name.width <= note.x && note.x + note.width <= row.x + row.width).toBe(true)
})
