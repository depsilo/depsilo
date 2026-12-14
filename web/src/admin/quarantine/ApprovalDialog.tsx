import type { UseMutationResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { getApiError } from '@/lib/apiError'

export interface ApprovalForm { ecosystem: string; package: string; version: string; reason: string }

interface ApprovalDialogProps {
  open: boolean
  form: ApprovalForm
  setForm: (form: ApprovalForm) => void
  /** Ecosystems whose age gate is supported and on (warn or block). */
  activeEcosystems: string[]
  canWrite: boolean
  mutation: UseMutationResult<unknown, Error, void>
  onClose: () => void
}

/** 新建最小发布年龄放行: an exact coordinate and a reason; the scope note says what it changes. */
export default function ApprovalDialog({ open, form, setForm, activeEcosystems, canWrite, mutation, onClose }: ApprovalDialogProps) {
  const { t } = useTranslation()
  const pending = mutation.isPending
  const incomplete = !form.package.trim() || !form.version.trim() || form.reason.trim().length < 3
  return (
    <Dialog open={open} onOpenChange={nextOpen => { if (!nextOpen && !pending) onClose() }} modal>
      <DialogContent className="sm:max-w-[440px]" finalFocus closeDisabled={pending}>
        <DialogTitle>{t('quarantine.approvals.createTitle')}</DialogTitle>
        <form
          className="grid gap-3"
          onSubmit={event => {
            event.preventDefault()
            if (!canWrite || !activeEcosystems.includes(form.ecosystem) || incomplete) return
            mutation.mutate()
          }}
        >
          <Notice tone="info">{t('quarantine.approvals.scope')}</Notice>
          <Field disabled={pending}>
            <FieldLabel>{t('quarantine.col.ecosystem')}</FieldLabel>
            <NativeSelect value={form.ecosystem} disabled={pending} onChange={event => setForm({ ...form, ecosystem: event.target.value })}>
              {activeEcosystems.map(ecosystem => <option key={ecosystem} value={ecosystem}>{ecosystemLabel(ecosystem)}</option>)}
            </NativeSelect>
          </Field>
          <Field disabled={pending}>
            <FieldLabel>{t('quarantine.col.package')}</FieldLabel>
            <Input value={form.package} required disabled={pending} onChange={event => setForm({ ...form, package: event.target.value })} />
          </Field>
          <Field disabled={pending}>
            <FieldLabel>{t('quarantine.col.version')}</FieldLabel>
            <Input className="font-mono" value={form.version} required disabled={pending} onChange={event => setForm({ ...form, version: event.target.value })} />
          </Field>
          <Field disabled={pending}>
            <FieldLabel>{t('quarantine.col.reason')}</FieldLabel>
            <Input value={form.reason} required minLength={3} disabled={pending} onChange={event => setForm({ ...form, reason: event.target.value })} />
          </Field>
          {mutation.isError && <Notice tone="danger">{getApiError(mutation.error).message}</Notice>}
          <DialogFooter className="mt-1">
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>{t('cancel')}</Button>
            <Button type="submit" aria-busy={pending || undefined} disabled={pending || incomplete}>{t('quarantine.approvals.create')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
