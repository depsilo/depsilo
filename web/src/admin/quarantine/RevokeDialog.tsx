import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

interface RevokeDialogProps {
  open: boolean
  /** What revoking changes, one sentence naming the package. */
  impact: string
  reason: string
  onReasonChange: (value: string) => void
  pending: boolean
  errorMessage: string | null
  canWrite: boolean
  onClose: () => void
  onConfirm: () => void
}

/**
 * Revoking an approval or an override: the impact sentence, a required
 * reason (at least 3 characters), and cancel / revoke in the footer.
 */
export default function RevokeDialog({ open, impact, reason, onReasonChange, pending, errorMessage, canWrite, onClose, onConfirm }: RevokeDialogProps) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={nextOpen => { if (!nextOpen && !pending) onClose() }} modal>
      <DialogContent className="sm:max-w-[440px]" finalFocus closeDisabled={pending}>
        <DialogTitle>{t('quarantine.revoke.title')}</DialogTitle>
        <div className="space-y-3">
          <p className="text-[13px] leading-5 text-foreground-2">{impact}</p>
          <Field disabled={pending}>
            <FieldLabel>{t('quarantine.col.reason')}</FieldLabel>
            <Input placeholder={t('quarantine.reason_placeholder')} value={reason} onChange={event => onReasonChange(event.target.value)} disabled={pending} autoFocus />
          </Field>
          {errorMessage && <Notice tone="danger">{errorMessage}</Notice>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>{t('cancel')}</Button>
          <Button variant="destructive" onClick={onConfirm} aria-busy={pending || undefined} disabled={reason.trim().length < 3 || pending || !canWrite}>
            {pending ? t('quarantine.revoke.submitting') : t('quarantine.revoke.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
