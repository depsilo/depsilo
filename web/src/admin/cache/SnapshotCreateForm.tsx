import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

interface SnapshotCreateFormProps {
  name: string
  note: string
  onNameChange: (value: string) => void
  onNoteChange: (value: string) => void
  pending: boolean
  onCreate: () => void
}

/** Promote the current cache into a hash manifest: name, optional note, create; the scope hint under it. */
export default function SnapshotCreateForm({ name, note, onNameChange, onNoteChange, pending, onCreate }: SnapshotCreateFormProps) {
  const { t } = useTranslation()
  return (
    <div className="space-y-2 px-3 py-3 shadow-[inset_0_-1px_0_var(--divider)]" data-snapshot-create>
      <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,34rem)_auto] sm:items-end sm:justify-start">
        <Field>
          <FieldLabel>{t('snapshot.name')}</FieldLabel>
          <Input value={name} onChange={(event) => onNameChange(event.target.value)} placeholder={t('snapshot.namePlaceholder')} />
        </Field>
        <Field>
          <FieldLabel>{t('snapshot.note')}</FieldLabel>
          <Input value={note} onChange={(event) => onNoteChange(event.target.value)} />
        </Field>
        <Button className="w-full sm:w-auto" onClick={onCreate} disabled={pending || name.trim() === ''}>
          <Icon name="storage" size="sm" />
          {pending ? t('snapshot.creating') : t('snapshot.create')}
        </Button>
      </div>
      <p className="text-[12px] leading-[18px] text-muted-foreground">{t('snapshot.createHint')}</p>
    </div>
  )
}
