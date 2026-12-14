import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { AdminPanel } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'

/** 离线导入: one panel with the drop target (writers only) and the result as a notice. */
export default function ImportView() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const importInFlightRef = useRef(false)

  const importMutation = useMutation({
    mutationFn: (formData: FormData) => adminApi.importVulnerabilities(formData),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['admin', 'security'] }) },
    onSettled: () => { importInFlightRef.current = false },
  })

  function submitImport(file: File) {
    if (!canWrite || importInFlightRef.current) return
    importInFlightRef.current = true
    const formData = new FormData()
    formData.append('file', file)
    importMutation.mutate(formData)
  }

  function handleImport(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (file) submitImport(file)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  return (
    <AdminPanel title={t('security.offlineImport')} bodyClassName="space-y-3">
      <p className="text-[13px] leading-5 text-foreground-2">{t('security.offlineImportDesc')}</p>
      {canWrite && (
        <div
          data-security-import-dropzone
          className="flex min-h-32 items-center justify-center rounded-[var(--ui-radius-md,6px)] border border-dashed border-[var(--border-strong)] bg-muted p-4 text-center"
          onDragOver={(event) => { event.preventDefault(); event.stopPropagation() }}
          onDrop={(event) => {
            event.preventDefault()
            event.stopPropagation()
            const file = event.dataTransfer.files[0]
            if (file) submitImport(file)
          }}
          aria-busy={importMutation.isPending || undefined}
        >
          <Button
            variant="ghost"
            type="button"
            className="h-auto min-h-10 flex-col gap-1 px-4 py-2 whitespace-normal text-foreground-2"
            onClick={() => fileInputRef.current?.click()}
            disabled={importMutation.isPending}
          >
            <Icon name="upload_file" size="lg" />
            <span className="text-[13px] leading-5">
              {importMutation.isPending ? t('security.importing') : t('security.dropOrClick')}
            </span>
            <span className="text-[12px] leading-[18px] font-normal text-muted-foreground">{t('security.importFormat')}</span>
          </Button>
          <label htmlFor="security-vulnerability-import" className="sr-only">{t('security.dropOrClick')}</label>
          <input
            id="security-vulnerability-import"
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            disabled={importMutation.isPending}
            onChange={handleImport}
            className="sr-only"
          />
        </div>
      )}
      {importMutation.isSuccess && (
        <Notice tone="ok" role="status" title={t('security.importSuccess', { count: importMutation.data.data.imported })}>
          <p className="tabular-nums">
            {t('security.importSummary', {
              received: importMutation.data.data.received,
              packages: importMutation.data.data.packages,
              duplicates: importMutation.data.data.duplicates,
              skipped: importMutation.data.data.skipped,
            })}
          </p>
        </Notice>
      )}
      {importMutation.isError && <Notice tone="danger">{getApiError(importMutation.error).message}</Notice>}
    </AdminPanel>
  )
}
