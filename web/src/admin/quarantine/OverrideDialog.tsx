import type { UseMutationResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { getApiError } from '@/lib/apiError'

export interface OverrideForm { ecosystem: string; package: string; version: string; reason: string }

interface OverrideDialogProps {
  open: boolean
  form: OverrideForm
  setForm: (form: OverrideForm) => void
  allVersions: boolean
  setAllVersions: (value: boolean) => void
  /** Dataset ecosystems this status reports, as select options. */
  ecosystems: { id: string; label: string }[]
  /** The status read failed: the dataset's ecosystems are not confirmed. */
  statusFailed: boolean
  canWrite: boolean
  mutation: UseMutationResult<unknown, Error, void>
  onClose: () => void
}

/** 新建恶意包豁免 (24 hours): ecosystem, package, version scope, reason. */
export default function OverrideDialog(props: OverrideDialogProps) {
  const { t } = useTranslation()
  const { form, setForm, allVersions, mutation } = props
  const pending = mutation.isPending
  const disabled = !form.package.trim() || (!allVersions && !form.version.trim())
    || !props.ecosystems.some(eco => eco.id === form.ecosystem) || props.statusFailed
    || form.reason.trim().length < 3 || pending || !props.canWrite
  return (
    <Dialog open={props.open} onOpenChange={nextOpen => { if (!nextOpen && !pending) props.onClose() }} modal>
      <DialogContent className="sm:max-w-[440px]" finalFocus closeDisabled={pending}>
        <DialogTitle>{t('quarantine.blocklist.create_title')}</DialogTitle>
        <div className="grid gap-3">
          <p className="text-[13px] leading-5 text-foreground-2">{t('quarantine.blocklist.create_body')}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-end">
            <Field disabled={pending}>
              <FieldLabel>{t('quarantine.col.ecosystem')}</FieldLabel>
              <NativeSelect value={form.ecosystem} onChange={event => setForm({ ...form, ecosystem: event.target.value })} disabled={pending}>
                {props.ecosystems.map(ecosystem => <option key={ecosystem.id} value={ecosystem.id}>{ecosystem.label}</option>)}
              </NativeSelect>
            </Field>
            <Field disabled={pending}>
              <FieldLabel>{t('quarantine.col.package')}</FieldLabel>
              <Input placeholder={t('quarantine.blocklist.package_placeholder')} value={form.package} onChange={event => setForm({ ...form, package: event.target.value })} disabled={pending} />
            </Field>
          </div>
          <Field disabled={pending}>
            <FieldLabel>{t('quarantine.blocklist.versionScope')}</FieldLabel>
            <NativeSelect value={allVersions ? 'all' : 'exact'} disabled={pending} onChange={event => props.setAllVersions(event.target.value === 'all')}>
              <option value="exact">{t('quarantine.blocklist.exactVersion')}</option>
              <option value="all">{t('quarantine.blocklist.all_versions')}</option>
            </NativeSelect>
          </Field>
          {allVersions && <Notice tone="warning">{t('quarantine.blocklist.allVersionImpact')}</Notice>}
          <Field disabled={pending || allVersions}>
            <FieldLabel>{t('quarantine.col.version')}</FieldLabel>
            <Input className="font-mono" placeholder={t('quarantine.blocklist.exactVersion')} value={form.version} onChange={event => setForm({ ...form, version: event.target.value })} disabled={pending || allVersions} />
          </Field>
          <Field disabled={pending}>
            <FieldLabel>{t('quarantine.col.reason')}</FieldLabel>
            <Input placeholder={t('quarantine.reason_placeholder')} value={form.reason} onChange={event => setForm({ ...form, reason: event.target.value })} disabled={pending} />
          </Field>
          {mutation.isError && <Notice tone="danger">{getApiError(mutation.error).message}</Notice>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose} disabled={pending}>{t('cancel')}</Button>
          <Button onClick={() => mutation.mutate()} aria-busy={pending || undefined} disabled={disabled}>
            {pending ? t('quarantine.blocklist.creating') : t('quarantine.blocklist.create_submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
