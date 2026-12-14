import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { operatorEcosystems } from '@/admin/operatorEcosystems'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { NativeSelect } from '@/components/ui/native-select'
import type { ProjectSBOMFormat } from '@/lib/adminApi.types'
import { adminApi } from '@/lib/api'

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

interface SbomExportDialogProps {
  open: boolean
  projectId: number
  projectName: string
  onOpenChange: (open: boolean) => void
}

/**
 * SBOM export for one project: format, ecosystem, the CRA technical-file
 * preset and an Ed25519 signature when the compliance profile has a key.
 * The signature lands as a sidecar `.sig.json` beside the document.
 * Mounted per project (keyed), so its choices reset with the project.
 */
export default function SbomExportDialog({ open, projectId, projectName, onOpenChange }: SbomExportDialogProps) {
  const { t } = useTranslation()
  const [format, setFormat] = useState<ProjectSBOMFormat>('spdx')
  const [ecosystem, setEcosystem] = useState('')
  const [technicalFile, setTechnicalFile] = useState(false)
  const [sign, setSign] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const exportController = useRef<AbortController | null>(null)
  // Each opening starts without the previous attempt's error.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setError('')
  }
  useEffect(() => () => { exportController.current?.abort() }, [])
  const complianceQuery = useQuery({
    queryKey: ['admin', 'compliance', 'profile'],
    queryFn: ({ signal }) => adminApi.complianceProfile({ signal }),
    enabled: open,
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
  const compliance = complianceQuery.data?.data
  const signable = complianceQuery.isSuccess && Boolean(compliance?.signing_configured)

  async function failureMessage(failure: unknown) {
    const body = (failure as { response?: { data?: unknown } }).response?.data
    if (body instanceof Blob) {
      try {
        const parsed = JSON.parse(await body.text()) as { message?: string }
        if (parsed.message) return parsed.message
      } catch {
        // Not a JSON error body; fall through to the generic message.
      }
    }
    return t('sbom.downloadFailed')
  }

  async function download() {
    const controller = new AbortController()
    exportController.current = controller
    setLoading(true)
    setError('')
    try {
      const res = await adminApi.exportSbom(projectId, {
        format,
        ecosystem: ecosystem || undefined,
        preset: technicalFile ? 'technical-file' : undefined,
        sign: sign || undefined,
      }, { signal: controller.signal })
      if (controller.signal.aborted) return
      const base = projectName || 'project'
      const filename = technicalFile ? `${base}-cra-technical-file.json` : `${base}-sbom.${format === 'spdx' ? 'spdx.json' : 'cdx.json'}`
      downloadBlob(new Blob([res.data], { type: 'application/json' }), filename)
      const signature = res.headers?.['x-depsilo-sbom-signature']
      if (typeof signature === 'string' && signature) {
        const sidecar = {
          algorithm: res.headers['x-depsilo-sbom-signature-algorithm'],
          payload_sha256: res.headers['x-depsilo-sbom-signature-payloadsha256'],
          public_key: res.headers['x-depsilo-sbom-signature-publickey'],
          signature,
          document: filename,
        }
        downloadBlob(new Blob([JSON.stringify(sidecar, null, 2)], { type: 'application/json' }), `${filename}.sig.json`)
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(await failureMessage(failure))
    } finally {
      if (exportController.current === controller) setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!loading) onOpenChange(next) }}>
      <DialogContent className="sm:max-w-[640px]" closeDisabled={loading}>
        <DialogTitle>{t('sbom.export')}</DialogTitle>
        <DialogDescription className="min-w-0 break-words [overflow-wrap:anywhere]">{projectName}</DialogDescription>
        {complianceQuery.isPending && <p role="status" className="text-[13px] leading-5 text-muted-foreground">{t('loading')}</p>}
        {complianceQuery.isError && !compliance && (
          <Notice tone="danger" action={<Button type="button" variant="outline" size="sm" onClick={() => { void complianceQuery.refetch() }}>{t('common.retry')}</Button>}>
            {t('sbom.profileUnavailable')}
          </Notice>
        )}
        {complianceQuery.isRefetchError && compliance && <StaleDataNotice onRefresh={() => { void complianceQuery.refetch() }} />}
        <div data-project-sbom-controls className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
          <Field>
            <FieldLabel>{t('sbom.format')}</FieldLabel>
            <NativeSelect disabled={loading} value={format} onChange={event => setFormat(event.target.value as ProjectSBOMFormat)}>
              <option value="spdx">{t('sbom.spdx')}</option>
              <option value="cyclonedx">{t('sbom.cyclonedx')}</option>
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel>{t('sbom.filterEcosystem')}</FieldLabel>
            <NativeSelect disabled={loading} value={ecosystem} onChange={event => setEcosystem(event.target.value)}>
              <option value="">{t('sbom.allEcosystems')}</option>
              {operatorEcosystems.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </NativeSelect>
          </Field>
          <Button className="w-full sm:w-auto" onClick={() => { void download() }} disabled={loading || (sign && !signable)}>
            <Icon name="download" size="sm" />
            {loading ? t('sbom.generating') : t('sbom.download')}
          </Button>
        </div>
        <div className="grid gap-2">
          <label className="proj-check">
            <Checkbox className="mt-0.5" disabled={loading} checked={technicalFile} onCheckedChange={setTechnicalFile} />
            <span>{t('sbom.technicalFile')}<span className="proj-check-hint">{t('sbom.technicalFileHint')}</span></span>
          </label>
          <label className="proj-check">
            <Checkbox className="mt-0.5" checked={sign} disabled={loading || (!sign && !signable)} onCheckedChange={setSign} />
            <span>
              {t('sbom.sign')}
              <span className="proj-check-hint">
                {complianceQuery.isSuccess ? (compliance?.signing_configured ? t('sbom.signHint') : t('sbom.signUnavailable')) : t('sbom.profileUnknown')}
              </span>
            </span>
          </label>
          {technicalFile && complianceQuery.isSuccess && !compliance?.organization && (
            <p className="text-[13px] leading-5 text-muted-foreground">{t('sbom.organizationMissing')}</p>
          )}
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
