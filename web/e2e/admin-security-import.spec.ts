import { expect, mockAdminApi, test } from './fixtures/admin-api'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

async function openSecurityImport(page: import('@playwright/test').Page) {
  await page.goto('/admin/security')
  await page.getByRole('group', { name: /情报视图|Intelligence view/ }).locator('[data-view="import"]').click()
  return page.locator('[data-security-import-dropzone]')
}

test('security import reports exact results and rejects duplicate interaction while pending', async ({ page }) => {
  const releaseImport = deferred<void>()
  let importCalls = 0
  await mockAdminApi(page, {
    'POST /api/v1/admin/security/import': async () => {
      importCalls += 1
      await releaseImport.promise
      return { imported: 3, received: 5, packages: 2, duplicates: 1, skipped: 1 }
    },
  })

  const dropzone = await openSecurityImport(page)
  const input = dropzone.locator('input[type="file"]')
  await expect(input).toHaveAttribute('accept', '.json,application/json')
  await input.setInputFiles({
    name: 'advisories.json',
    mimeType: 'application/json',
    buffer: Buffer.from('[{"id":"OSV-FIXTURE"}]'),
  })

  await expect.poll(() => importCalls).toBe(1)
  const uploadButton = dropzone.locator('button')
  await expect(dropzone).toHaveAttribute('aria-busy', 'true')
  await expect(uploadButton).toBeDisabled()

  await page.evaluate(() => {
    const target = document.querySelector<HTMLElement>('[data-security-import-dropzone]')
    if (!target) throw new Error('security import dropzone not found')
    const transfer = new DataTransfer()
    transfer.items.add(new File(['[]'], 'duplicate.json', { type: 'application/json' }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    target.querySelector<HTMLButtonElement>('button')?.click()
  })
  await expect.poll(() => importCalls).toBe(1)

  releaseImport.resolve()
  await expect(page.getByText(/已导入 3 条漏洞|3 vulnerabilities imported/)).toBeVisible()
  await expect(page.getByText(/^接收 5 · 涉及包 2 · 重复 1 · 跳过 1$|^Received 5 · Packages 2 · Duplicates 1 · Skipped 1$/)).toBeVisible()
  await expect(page.getByText(/新建规则|Rules created/)).toHaveCount(0)
})

test('security import shows the server-safe failure message', async ({ page }) => {
  await mockAdminApi(page, {
    'POST /api/v1/admin/security/import': {
      status: 400,
      body: { code: 'INVALID_IMPORT', message: 'only valid OSV JSON can be imported' },
    },
  })

  const dropzone = await openSecurityImport(page)
  await dropzone.locator('input[type="file"]').setInputFiles({
    name: 'invalid.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{invalid'),
  })

  await expect(page.getByRole('alert')).toContainText('only valid OSV JSON can be imported')
  await expect(page.getByText(/已导入 \d+ 条漏洞|\d+ vulnerabilities imported/)).toHaveCount(0)
})

test('security import marks the drop target while a file is over it', async ({ page }) => {
  let importCalls = 0
  await mockAdminApi(page, {
    'POST /api/v1/admin/security/import': () => {
      importCalls += 1
      return { imported: 1, received: 1, packages: 1, duplicates: 0, skipped: 0 }
    },
  })
  const dropzone = await openSecurityImport(page)
  const drag = (type: string, on: 'zone' | 'button') => page.evaluate(({ type, on }) => {
    const zone = document.querySelector<HTMLElement>('[data-security-import-dropzone]')
    const target = on === 'zone' ? zone : zone?.querySelector('button')
    if (!target) throw new Error(`security import ${on} not found`)
    const transfer = new DataTransfer()
    transfer.items.add(new File(['[]'], 'advisories.json', { type: 'application/json' }))
    target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }))
  }, { type, on })

  await expect(dropzone).not.toHaveAttribute('data-drag-over')
  await expect(dropzone).toHaveCSS('border-top-style', 'dashed')
  await drag('dragenter', 'zone')
  await expect(dropzone).toHaveAttribute('data-drag-over', 'true')
  await expect(dropzone).toHaveCSS('border-top-style', 'solid')

  // Moving onto the button inside enters it before leaving the target, so
  // the mark stays until the file leaves the target itself.
  await drag('dragenter', 'button')
  await drag('dragleave', 'zone')
  await expect(dropzone).toHaveAttribute('data-drag-over', 'true')
  await drag('dragleave', 'button')
  await expect(dropzone).not.toHaveAttribute('data-drag-over')

  await drag('dragenter', 'zone')
  await drag('drop', 'zone')
  await expect(dropzone).not.toHaveAttribute('data-drag-over')
  await expect.poll(() => importCalls).toBe(1)
})
