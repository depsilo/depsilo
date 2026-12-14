import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import type { UserRole } from '@/lib/adminApi.types'

export interface UserForm {
  username: string
  password: string
  role: UserRole
}

interface UserFormDialogProps {
  open: boolean
  /** The user being edited, or null to add one. */
  editUserId: number | null
  /** Editing one's own account: the role is fixed. */
  self: boolean
  form: UserForm
  onChange: (form: UserForm) => void
  saving: boolean
  canWrite: boolean
  error: string | null
  onSubmit: (event: React.FormEvent) => void
  onClose: () => void
}

/** Add a user, or change an existing local user's password or role. */
export default function UserFormDialog({ open, editUserId, self, form, onChange, saving, canWrite, error, onSubmit, onClose }: UserFormDialogProps) {
  const { t } = useTranslation()
  const editing = editUserId !== null
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !saving) onClose() }} modal>
      <DialogContent className="sm:max-w-[440px]" finalFocus={true} closeDisabled={saving}>
        <DialogTitle>{editing ? t('users.editUser') : t('users.addUser')}</DialogTitle>
        <form onSubmit={onSubmit} className="space-y-4">
          {editing && <p className="text-[13px] leading-5 text-muted-foreground">{t(self ? 'users.selfCredentialImpact' : 'users.credentialImpact')}</p>}
          <Field disabled={editing}>
            <FieldLabel>{t('login.username')}</FieldLabel>
            <Input value={form.username} onChange={(e) => onChange({ ...form, username: e.target.value })} disabled={editing} required={!editing} autoComplete="off" />
          </Field>
          <Field>
            <FieldLabel>{editing ? t('users.newPasswordHint') : t('login.password')}</FieldLabel>
            <Input type="password" value={form.password} onChange={(e) => onChange({ ...form, password: e.target.value })} required={!editing} autoComplete="new-password" />
            {t('users.passwordPolicy') && <FieldDescription>{t('users.passwordPolicy')}</FieldDescription>}
          </Field>
          <Field disabled={self}>
            <FieldLabel>{t('users.role')}</FieldLabel>
            <NativeSelect value={form.role} disabled={self} onChange={(e) => onChange({ ...form, role: e.target.value as UserRole })}>
              <option value="admin">{t('users.admin')}</option>
              <option value="readonly">{t('users.readonly')}</option>
            </NativeSelect>
          </Field>
          {error && <Notice tone="danger">{error}</Notice>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{t('cancel')}</Button>
            <Button type="submit" aria-busy={saving || undefined} disabled={saving || !canWrite}>{saving ? t('saving') : t('save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
