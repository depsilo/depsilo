import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

import CopyButton from './CopyButton'

export interface ProjectToken {
  token: string
  proxy_url: string
}

/** A one-time value (token, address) in mono with its copy icon. */
function RevealField({ label, value, copyLabel }: { label: string; value: string; copyLabel: string }) {
  return (
    <div className="space-y-1">
      <p className="text-[12px] leading-[18px] font-medium text-muted-foreground">{label}</p>
      <div className="proj-reveal">
        <code className="proj-reveal-value">{value}</code>
        <CopyButton text={value} label={copyLabel} />
      </div>
    </div>
  )
}

/** The token reveal after creating a project or regenerating its token: shown once. */
export function TokenDialog({ token, onClose }: { token: ProjectToken | null; onClose: () => void }) {
  const { t } = useTranslation()
  return (
    <Dialog open={token !== null} onOpenChange={open => { if (!open) onClose() }} modal>
      <DialogContent className="sm:max-w-[480px]" finalFocus>
        <DialogTitle className="pr-10">{t('projects.token')}</DialogTitle>
        {token && (
          <div className="space-y-3">
            <Notice tone="warning">{t('projects.tokenWarning')}</Notice>
            <RevealField label={t('projects.token')} value={token.token} copyLabel={t('projects.copyToken')} />
            <RevealField label={t('projects.proxyUrl')} value={token.proxy_url} copyLabel={t('projects.copyProxyUrl')} />
            <DialogFooter>
              <Button onClick={onClose}>{t('confirm')}</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

export interface ProjectForm {
  name: string
  description: string
}

interface ProjectFormDialogProps {
  /** `create` names the dialog 创建项目 and shows placeholders; `edit` notes the stable slug. */
  mode: 'create' | 'edit'
  /** The form to show; null closes the dialog. */
  initial: ProjectForm | null
  pending: boolean
  error: string | null
  canWrite: boolean
  onClose: () => void
  onSubmit: (form: ProjectForm) => void
}

/**
 * Create or edit a project (name and description). The draft survives a
 * failed save, which shows the server's message above the footer.
 */
export function ProjectFormDialog({ mode, initial, pending, error, canWrite, onClose, onSubmit }: ProjectFormDialogProps) {
  const { t } = useTranslation()
  const [form, setForm] = useState<ProjectForm>(initial ?? { name: '', description: '' })
  const [shown, setShown] = useState(initial)
  if (initial !== shown) {
    setShown(initial)
    if (initial) setForm(initial)
  }
  const create = mode === 'create'
  return (
    <Dialog open={initial !== null} onOpenChange={open => { if (!open && !pending) onClose() }} modal>
      <DialogContent className="sm:max-w-[440px]" finalFocus closeDisabled={pending}>
        <DialogTitle className="pr-10">{t(create ? 'projects.create' : 'projects.editTitle')}</DialogTitle>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (canWrite) onSubmit(form) }}>
          <Field>
            <FieldLabel>{t('projects.name')}</FieldLabel>
            <Input required value={form.name} placeholder={create ? t('projects.namePlaceholder') : undefined} onChange={event => setForm({ ...form, name: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel>{t('projects.description')}</FieldLabel>
            <Input value={form.description} placeholder={create ? t('projects.descPlaceholder') : undefined} onChange={event => setForm({ ...form, description: event.target.value })} />
          </Field>
          {!create && <p className="text-[13px] leading-5 text-muted-foreground">{t('projects.slugStable')}</p>}
          {error && <Notice tone="danger">{error}</Notice>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>{t('cancel')}</Button>
            <Button type="submit" aria-busy={pending || undefined} disabled={pending || !canWrite}>{pending ? t('saving') : t('save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
