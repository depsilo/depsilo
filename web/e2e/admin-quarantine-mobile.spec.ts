import AxeBuilder from '@axe-core/playwright'
import type { Request } from '@playwright/test'

import {
  blocklistEcosystem,
  blocklistStatus,
  expect,
  mockAdminApi,
  setUiPreferences,
  test,
} from './fixtures/admin-api'

const longPackage = '@depsilo/supply-chain-package-with-an-intentionally-long-unbroken-name'

test('quarantine mobile lists keep decision context and available actions visible', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await setUiPreferences(page, 'dark', 'en')
  await mockAdminApi(page, {
    'GET /api/v1/admin/quarantine/events': {
      items: [{
        id: 1,
        ecosystem: 'npm',
        package: longPackage,
        version: '2026.07.29-security-review-candidate',
        action: 'blocked',
        reason: 'The release is newer than the configured minimum age and needs an operator decision.',
        threshold_seconds: 86400,
        age_at_call_seconds: 60,
        actor_id: 1,
        client_ip: '127.0.0.1',
        created_at: '2026-07-29T08:30:00Z',
      }],
      total: 1,
    },
    'GET /api/v1/admin/quarantine/approvals': {
      items: [{
        id: 2,
        ecosystem: 'pypi',
        package: 'trusted-after-review',
        version: '1.2.3',
        reason: 'Reviewed against the upstream release and approved for the build.',
        approved_by: 1,
        created_at: '2026-07-29T08:35:00Z',
      }],
      total: 1,
    },
    'GET /api/v1/admin/blocklist/status': blocklistStatus({}, [
      blocklistEcosystem('npm', {
        state: 'current', entries: 42, advisories: 40, activated_at: '2026-07-29T07:00:00Z', imported_at: '2026-07-29T07:05:00Z',
        data_as_of: '2026-07-29T07:48:00Z', checked_at: '2026-07-29T08:00:00Z', next_check_at: '2026-07-29T09:00:00Z',
        bytes_last_run: 312, bytes_total: 196_634_293,
      }),
      blocklistEcosystem('cargo', {
        state: 'failing', activated_at: '2026-07-29T07:00:00Z', last_error: 'GET https://osv-vulnerabilities.storage.googleapis.com/crates.io/all.zip: dial tcp: lookup osv-vulnerabilities.storage.googleapis.com: i/o timeout',
        error_kind: 'dns', next_check_at: '2026-07-29T08:15:00Z',
      }),
    ]),
    'GET /api/v1/admin/blocklist/overrides': {
      items: [{
        id: 3,
        ecosystem: 'cargo',
        package: 'confirmed-false-positive-with-a-long-package-name',
        version: '4.5.6',
        reason: 'The advisory was reviewed and does not affect this build configuration.',
        actor_id: 1,
        created_at: '2026-07-29T08:40:00Z',
        expires_at: '2026-07-30T08:40:00Z',
      }],
      now: '2026-07-29T08:45:00Z',
    },
  })

  await page.goto('/admin/quarantine')

  const eventList = page.locator('[data-quarantine-mobile-list="events"]')
  await expect(eventList).toBeVisible()
  await expect(eventList.getByText(longPackage, { exact: true })).toBeVisible()
  await expect(eventList.getByText('2026.07.29-security-review-candidate', { exact: true })).toBeVisible()
  await expect(eventList.getByText('Blocked', { exact: true })).toBeVisible()
  await expect(eventList.getByText(/newer than the configured minimum age/)).toBeVisible()
  await expect(page.getByText(/Minimum release age is safety-disabled/)).toHaveCount(0)
  await expect(eventList.getByRole('button', { name: 'Approve' })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

  await page.getByRole('group', { name: /拦截视图|Blocking view/ }).locator('[data-view="approvals"]').click()
  const approvalList = page.locator('[data-quarantine-mobile-list="approvals"]')
  await expect(approvalList).toBeVisible()
  await expect(approvalList.getByText('trusted-after-review', { exact: true })).toBeVisible()
  await expect(approvalList.getByText('Approved', { exact: true })).toBeVisible()
  await expect(approvalList.getByText(/Reviewed against the upstream release/)).toBeVisible()
  await approvalList.getByRole('button', { name: 'Revoke' }).click()
  const revokeDialog = page.getByRole('dialog', { name: 'Revoke this approval' })
  await expect(revokeDialog.getByLabel('Reason')).toBeVisible()
  await revokeDialog.getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('group', { name: /拦截视图|Blocking view/ }).locator('[data-view="blocklist"]').click()
  const ecosystemList = page.locator('[data-blocklist-mobile-list]')
  await expect(ecosystemList).toBeVisible()
  await expect(ecosystemList.locator('[data-blocklist-ecosystem="npm"]')).toContainText('Current')
  await expect(ecosystemList.locator('[data-blocklist-failure="cargo"]')).toContainText('mainland China')
  await expect(ecosystemList.getByRole('button', { name: 'Retry now: Cargo' })).toBeVisible()
  const overrideList = page.locator('[data-quarantine-mobile-list="overrides"]')
  await expect(overrideList).toBeVisible()
  await expect(overrideList.getByText('confirmed-false-positive-with-a-long-package-name', { exact: true })).toBeVisible()
  await expect(overrideList.getByText(/The advisory was reviewed/)).toBeVisible()
  await expect(overrideList.getByRole('button', { name: 'Revoke' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

  await page.getByRole('button', { name: 'Add override' }).click()
  const createDialog = page.getByRole('dialog', { name: 'Create malware override' })
  await expect(createDialog.getByLabel('Ecosystem')).toBeVisible()
  await expect(createDialog.getByLabel('Package')).toBeVisible()
  await expect(createDialog.getByLabel('Version', { exact: true })).toBeVisible()
  await expect(createDialog.getByLabel('Reason')).toBeVisible()

  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(result.violations).toEqual([])
})

test('quarantine events and approvals can reach older pages, and filtering resets the event page', async ({ page }) => {
  await mockAdminApi(page, {
    'GET /api/v1/admin/quarantine/events': (request: Request) => {
      const params = new URL(request.url()).searchParams
      const offset = Number(params.get('offset'))
      const filtered = params.has('ecosystem')
      return {
        items: [{ id: offset + 1, ecosystem: 'npm', package: filtered ? 'filtered' : `event-${offset + 1}`, version: '1.0', action: 'blocked', reason: 'too new', created_at: '2026-10-06T10:00:00Z' }],
        total: filtered ? 1 : 101,
        ecosystems: [{ id: 'npm', count: filtered ? 1 : 101 }],
      }
    },
    'GET /api/v1/admin/quarantine/approvals': (request: Request) => {
      const offset = Number(new URL(request.url()).searchParams.get('offset'))
      return { items: [{ id: offset + 1, ecosystem: 'npm', package: `approval-${offset + 1}`, version: '1.0', reason: 'reviewed', created_at: '2026-10-06T10:00:00Z' }], total: 101 }
    },
  })
  await page.setViewportSize({ width: 320, height: 844 })
  await page.goto('/admin/quarantine')

  const events = page.locator('[data-quarantine-mobile-list="events"]')
  await expect(events).toContainText('event-1')
  await page.getByRole('navigation', { name: '分页' }).getByRole('button', { name: '下一页' }).click()
  await expect(events).toContainText('event-21')
  await page.getByRole('group', { name: '按生态筛选' }).locator('[data-ecosystem-chip="npm"]').click()
  await expect(events).toContainText('filtered')
  await expect(page.locator('[data-admin-pagination]')).toHaveCount(0)

  await page.getByRole('group', { name: '拦截视图' }).locator('[data-view="approvals"]').click()
  const approvals = page.locator('[data-quarantine-mobile-list="approvals"]')
  await expect(approvals).toContainText('approval-1')
  await page.getByRole('navigation', { name: '分页' }).getByRole('button', { name: '下一页' }).click()
  await expect(approvals).toContainText('approval-21')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('only confirmed active age gates allow creating a permanent approval', async ({ page }) => {
  let active = true
  let submitted = 0
  await mockAdminApi(page, {
    'GET /api/v1/admin/capabilities/summary': () => ({
      version: 'dev', commit: '', build_date: '', capabilities: [
        { name: 'minimum_release_age', ecosystem: 'npm', support: 'supported', mode: active ? 'block' : 'off', data_status: 'source_bound' },
        { name: 'minimum_release_age', ecosystem: 'go', support: 'safety_disabled', mode: 'off', data_status: 'never_synced' },
      ],
    }),
    'POST /api/v1/admin/quarantine/approve': (request: Request) => {
      submitted += 1
      const body = request.postDataJSON() as { ecosystem: string; package: string; version: string; reason: string }
      expect(body).toEqual({ ecosystem: 'npm', package: 'library', version: '1.2.3', reason: 'Reviewed source' })
      return submitted === 1 ? { status: 503, body: { message: 'write failed' } } : { ...body, approved_by: 1 }
    },
  })
  await page.goto('/admin/quarantine')
  await page.getByRole('group', { name: '拦截视图' }).locator('[data-view="approvals"]').click()
  await page.getByRole('button', { name: '新建放行' }).click()
  const dialog = page.getByRole('dialog', { name: '新建最小发布年龄放行' })
  await expect(dialog.getByRole('combobox', { name: '生态' }).locator('option')).toHaveCount(1)
  await dialog.getByRole('textbox', { name: '包名' }).fill('library')
  await dialog.getByRole('textbox', { name: '版本' }).fill('1.2.3')
  await dialog.getByRole('textbox', { name: '原因' }).fill('Reviewed source')
  await dialog.getByRole('button', { name: '新建放行' }).click()
  await expect(dialog).toContainText('write failed')
  await expect(dialog.getByRole('textbox', { name: '包名' })).toHaveValue('library')
  await dialog.getByRole('button', { name: '新建放行' }).click()
  await expect(dialog).toHaveCount(0)
  expect(submitted).toBe(2)

  active = false
  await page.reload()
  await page.getByRole('group', { name: '拦截视图' }).locator('[data-view="approvals"]').click()
  await expect(page.getByRole('button', { name: '新建放行' })).toHaveCount(0)
})
