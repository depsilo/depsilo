import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'

import { KeyValueList } from './KeyValueList'
import { Notice } from './Notice'

export interface ConfirmActionDetail {
  label: string
  value: ReactNode
  mono?: boolean
}

interface ConfirmActionDialogProps {
  open: boolean
  title: string
  description: ReactNode
  details?: readonly ConfirmActionDetail[]
  cancelLabel: string
  confirmLabel: string
  pendingLabel: string
  confirmVariant?: 'primary' | 'danger'
  pending: boolean
  errorMessage?: string | null
  onClose: () => void
  onConfirm: () => void
}

/**
 * The Admin confirmation (spec §6 "Dialog"): the 56px title band, the
 * consequence in body text, the affected object as aligned label/value
 * pairs, a danger Notice when the action failed, and the footer band with
 * cancel then the confirming button on the right.
 */
export default function ConfirmActionDialog({
  open,
  title,
  description,
  details = [],
  cancelLabel,
  confirmLabel,
  pendingLabel,
  confirmVariant = 'danger',
  pending,
  errorMessage,
  onClose,
  onConfirm,
}: ConfirmActionDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !pending) onClose() }} modal>
      <DialogContent className="sm:max-w-[440px]" finalFocus={true} closeDisabled={pending}>
        <DialogTitle>{title}</DialogTitle>
        <p className="text-[13px] leading-5 text-foreground-2">{description}</p>

        {details.length > 0 && (
          <KeyValueList
            layout="pairs"
            labelWidth="narrow"
            className="-my-1"
            items={details.map(detail => ({ label: detail.label, value: detail.value, mono: detail.mono }))}
          />
        )}

        {errorMessage && <Notice tone="danger">{errorMessage}</Notice>}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onClose}
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={confirmVariant === 'danger' ? 'destructive' : 'default'}
            aria-busy={pending || undefined}
            disabled={pending}
            onClick={onConfirm}
          >
            {pending ? pendingLabel : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
