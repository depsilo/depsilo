import { test, expect, mockAdminApi, setUiPreferences } from './fixtures/admin-api'

test('dialog names its close action and shows its tooltip on hover', async ({ page }) => {
  await page.goto('/admin/users')
  await page.getByRole('button', { name: /添加用户/ }).click()

  const dialog = page.getByRole('dialog', { name: '添加用户' })
  await expect(dialog).toBeVisible()
  const closeButton = dialog.locator('[data-icon-button]:visible')
  await expect(closeButton).toHaveCount(1)
  await expect(closeButton).toHaveAttribute('aria-label', /关闭/)
  // The dialog zooms in on open, so measure once the entrance has settled.
  // The close action is an md icon button: 32 at this fine pointer, 40 on
  // touch and phones (R-VIS-17).
  await expect.poll(async () => (await closeButton.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(32)
  await expect.poll(async () => (await closeButton.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(32)

  // Hover from a clean state: initial focus is on the first field, so the
  // tooltip has never opened. When a tooltip closes after the pointer has
  // entered its trigger, Base UI ignores hover until the pointer enters again,
  // and a tooltip that keyboard focus opened closes some time after focus
  // moves on. Hovering after keyboard focus has visited the button would race
  // that close.
  await expect(dialog.getByRole('textbox', { name: '用户名', exact: true })).toBeFocused()
  const tooltip = page.getByRole('tooltip', { name: '关闭', exact: true })
  await expect(tooltip).toHaveCount(0)
  await closeButton.hover()
  await expect(tooltip).toBeVisible()
  await expect(tooltip).toHaveText('关闭')
})

test('dialog traps focus in both directions and restores its trigger', async ({ page }) => {
  await page.goto('/admin/users')
  const trigger = page.getByRole('button', { name: /添加用户/ })
  await trigger.click()

  const dialog = page.getByRole('dialog', { name: '添加用户' })
  await expect(dialog).toBeVisible()
  const closeButton = dialog.getByRole('button', { name: '关闭', exact: true })
  // Every control of the dialog in tab order; the close action comes last.
  const tabOrder = [
    dialog.getByRole('textbox', { name: '用户名', exact: true }),
    dialog.getByLabel(/^密码$/),
    dialog.getByRole('combobox', { name: '角色' }),
    dialog.getByRole('button', { name: '取消', exact: true }),
    dialog.getByRole('button', { name: '保存', exact: true }),
    closeButton,
  ]

  // Opening a dialog schedules its initial focus. Begin tabbing only once the
  // first field owns focus, rather than racing that handoff.
  await expect(tabOrder[0]).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(closeButton).toBeFocused()
  // Keyboard focus shows the close action's label as well.
  await expect(page.getByRole('tooltip', { name: '关闭', exact: true })).toBeVisible()

  // Tab once per control: the first press wraps to the first field and the
  // last returns to the close action. Base UI's focus guards redirect the wrap
  // in an animation frame, so each press waits until focus has landed; a press
  // that reaches a guard before its redirect lets a busy browser stop the cycle
  // on another control.
  for (const control of tabOrder) {
    await page.keyboard.press('Tab')
    await expect(control).toBeFocused()
  }

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
})

test('user credential dialog explains the enforced password policy', async ({ page }) => {
  await setUiPreferences(page, 'light', 'zh')
  await page.goto('/admin/users')
  await page.getByRole('button', { name: /添加用户/ }).click()

  const dialog = page.getByRole('dialog', { name: /添加用户/ })
  const password = dialog.getByLabel(/^密码$/)
  await expect(password).toHaveAccessibleDescription(/至少 12 个字符.*三类字符.*至少 20 个字符.*72 字节/)
})

test('a pending mutation locks every dialog close path until completion', async ({ page }) => {
  let release!: (value: unknown) => void
  const response = new Promise(resolve => { release = resolve })
  await mockAdminApi(page, {
    'POST /api/v1/admin/users': async () => response,
  })
  await page.goto('/admin/users')
  await page.getByRole('button', { name: /添加用户|Add user/ }).click()

  const dialog = page.getByRole('dialog', { name: /添加用户|Add user/ })
  await dialog.getByRole('textbox', { name: /用户名|Username/ }).fill('operator')
  await dialog.getByLabel(/密码|Password/).fill('correct horse battery staple')
  await dialog.getByRole('button', { name: /^保存$|^Save$/ }).click()

  await expect(dialog.getByRole('button', { name: /取消|Cancel/ })).toBeDisabled()
  await expect(dialog.locator('[data-icon-button]')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await page.mouse.click(2, 2)
  await expect(dialog).toBeVisible()

  release({ id: 2, username: 'operator', role: 'readonly', enabled: true })
  await expect(dialog).toBeHidden()
})

const deleteRecoveryCases = [
  {
    name: 'package rule',
    path: '/admin/rules',
    listEndpoint: 'GET /api/v1/admin/rules',
    deleteEndpoint: 'DELETE /api/v1/admin/rules/7',
    listResponse: {
      items: [{
        id: 7,
        ecosystem: 'pypi',
        package_name: 'unsafe-package',
        version: '*',
        action: 'deny',
        reason: 'blocked for review',
        created_by: 'admin',
        created_at: '2026-08-01T00:00:00Z',
        updated_at: '2026-08-01T00:00:00Z',
      }],
      total: 1,
    },
    triggerName: /删除 unsafe-package 的规则|Delete rule for unsafe-package/,
    dialogName: /确认删除|Confirm delete/,
    context: 'unsafe-package',
    failure: 'Rule storage is temporarily unavailable',
  },
  {
    name: 'project',
    path: '/admin/projects',
    listEndpoint: 'GET /api/v1/admin/projects',
    deleteEndpoint: 'DELETE /api/v1/admin/projects/11',
    listResponse: {
      items: [{
        id: 11,
        name: 'release-service',
        slug: 'release-service',
        description: 'Release automation',
        created_at: '2026-08-01T00:00:00Z',
        updated_at: '2026-08-01T00:00:00Z',
        package_count: 4,
        last_activity_at: '2026-08-06T00:00:00Z',
      }],
      total: 1,
    },
    triggerName: /删除 release-service|Delete release-service/,
    dialogName: /删除项目|Delete project\?/,
    context: 'release-service',
    failure: 'Project storage is temporarily unavailable',
  },
] as const

for (const deleteCase of deleteRecoveryCases) {
  test(`failed ${deleteCase.name} deletion preserves context and retries safely`, async ({ page }) => {
    let deleteRequests = 0
    let markRequestStarted!: () => void
    let releaseFailure!: (value: unknown) => void
    const requestStarted = new Promise<void>((resolve) => { markRequestStarted = resolve })
    const firstResponse = new Promise<unknown>((resolve) => { releaseFailure = resolve })

    await mockAdminApi(page, {
      [deleteCase.listEndpoint]: deleteCase.listResponse,
      [deleteCase.deleteEndpoint]: () => {
        deleteRequests += 1
        if (deleteRequests === 1) {
          markRequestStarted()
          return firstResponse
        }
        return { deleted: true }
      },
    })
    await page.goto(deleteCase.path)

    await page.getByRole('button', { name: deleteCase.triggerName }).click()
    const dialog = page.getByRole('dialog', { name: deleteCase.dialogName })
    await expect(dialog).toContainText(deleteCase.context)

    await dialog.getByRole('button', { name: /^删除$|^Delete$/ }).click()
    await requestStarted

    await expect(dialog.getByRole('button', { name: /删除中|Deleting/ })).toHaveAttribute('aria-busy', 'true')
    await expect(dialog.getByRole('button', { name: /取消|Cancel/ })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: /关闭|Close/ })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()

    releaseFailure({
      status: 503,
      body: { code: 'DELETE_UNAVAILABLE', message: deleteCase.failure },
    })
    await expect(dialog.getByRole('alert')).toContainText(deleteCase.failure)
    await expect(dialog).toContainText(deleteCase.context)

    await dialog.getByRole('button', { name: /^删除$|^Delete$/ }).click()
    await expect(dialog).toBeHidden()
    expect(deleteRequests).toBe(2)
  })
}
