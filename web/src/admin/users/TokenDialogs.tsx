import { useTranslation } from 'react-i18next'

import CopyIconButton from '@/admin/components/CopyIconButton'
import { Notice } from '@/admin/components/Notice'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import type { CreateAPITokenRequest, TokenPermissions } from '@/lib/adminApi.types'

interface TokenFormDialogProps {
  open: boolean
  ownerName: string | undefined
  form: CreateAPITokenRequest
  onChange: (form: CreateAPITokenRequest) => void
  pending: boolean
  canWrite: boolean
  error: string | null
  onSubmit: (event: React.FormEvent) => void
  onClose: () => void
}

/** Generate an API token for the signed-in user. */
export function TokenFormDialog({ open, ownerName, form, onChange, pending, canWrite, error, onSubmit, onClose }: TokenFormDialogProps) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !pending) onClose() }} modal>
      <DialogContent className="sm:max-w-[440px]" finalFocus={true} closeDisabled={pending}>
        <DialogTitle>{t('users.generateToken')}</DialogTitle>
        <form onSubmit={onSubmit} className="space-y-4">
          <p className="text-[13px] leading-5 text-muted-foreground">{t('users.tokenOwnerHint', { name: ownerName })}</p>
          <Field>
            <FieldLabel>{t('name')}</FieldLabel>
            <Input value={form.name} onChange={(e) => onChange({ ...form, name: e.target.value })} placeholder={t('users.tokenNamePlaceholder')} required />
          </Field>
          <Field>
            <FieldLabel>{t('users.permissions')}</FieldLabel>
            <NativeSelect value={form.permissions} onChange={(e) => onChange({ ...form, permissions: e.target.value as TokenPermissions })}>
              <option value="readonly">{t('users.readonly')}</option>
              <option value="readwrite">{t('users.readwrite')}</option>
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel>{t('users.validity')}</FieldLabel>
            <NativeSelect value={form.ttl} onChange={(e) => onChange({ ...form, ttl: e.target.value as CreateAPITokenRequest['ttl'] })}>
              <option value="7d">{t('users.days7')}</option>
              <option value="30d">{t('users.days30')}</option>
              <option value="90d">{t('users.days90')}</option>
              <option value="never">{t('users.neverExpires')}</option>
            </NativeSelect>
          </Field>
          {error && <Notice tone="danger">{error}</Notice>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>{t('cancel')}</Button>
            <Button type="submit" aria-busy={pending || undefined} disabled={pending || !canWrite}>{pending ? t('users.generating') : t('users.generate')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

interface TokenResultDialogProps {
  open: boolean
  /** The one-time secret; it lives only in this dialog's parent state. */
  token: string | null
  copied: boolean
  onCopy: () => void
  onClose: () => void
}

/** The new token, shown once: an ok Notice, the secret in mono and a copy action. */
export function TokenResultDialog({ open, token, copied, onCopy, onClose }: TokenResultDialogProps) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onClose() }} modal>
      <DialogContent className="sm:max-w-[440px]" finalFocus={true}>
        <DialogTitle>{t('users.tokenGenerated')}</DialogTitle>
        <div className="space-y-3">
          <Notice tone="ok">{t('users.tokenCopyWarning')}</Notice>
          <div className="flex items-start gap-2 rounded-[var(--ui-radius-md)] bg-muted px-3 py-2 shadow-[inset_0_0_0_1px_var(--border-strong)]">
            <code className="min-w-0 flex-1 py-0.5 font-mono text-[12px] leading-[18px] break-all text-foreground">{token}</code>
            <CopyIconButton label={t('users.copyToken')} copied={copied} onCopy={onCopy} />
          </div>
          <p className="text-[12px] leading-[18px] text-danger-text">{t('users.tokenSaveWarning')}</p>
        </div>
        <DialogFooter>
          <Button type="button" onClick={onClose}>{t('confirm')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
