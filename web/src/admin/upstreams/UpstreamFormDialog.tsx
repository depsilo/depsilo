import type { Dispatch, FormEvent, SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import type { AdminCascadeInfo, AdminUpstream, UpstreamMutationRequest } from '@/lib/adminApi.types'
import { parseRepos } from '@/lib/upstreamGroups'

import { identityChanged, upstreamErrorMessage, type SaveConfirmation, type UpstreamFieldErrors } from './upstreamForm'
import { UpstreamConnectionFields, UpstreamHealthFields } from './UpstreamFormFields'

export interface UpstreamFormState {
  form: UpstreamMutationRequest
  setForm: (next: UpstreamMutationRequest) => void
  fieldErrors: UpstreamFieldErrors
  setFieldErrors: Dispatch<SetStateAction<UpstreamFieldErrors>>
  reposText: string
  setReposText: (value: string) => void
  confirmations: SaveConfirmation[]
  setConfirmations: (value: SaveConfirmation[]) => void
}

export interface CascadeChoice {
  info: AdminCascadeInfo | undefined
  pending: boolean
  error: boolean
  refetch: () => void
}

interface UpstreamFormDialogProps {
  open: boolean
  editing: boolean
  /** The saved row being edited, when there is one. */
  saved: AdminUpstream | undefined
  state: UpstreamFormState
  cascade: CascadeChoice
  saving: boolean
  canWrite: boolean
  saveError: unknown
  onSubmit: (event: FormEvent) => void
  onClose: () => void
}

/**
 * The add and edit dialog of an Upstream (spec §6 "Dialog"): the title band,
 * the connection and health fieldsets, the confirmation and error notices,
 * and cancel then save in the footer band.
 */
export default function UpstreamFormDialog({
  open, editing, saved, state, cascade, saving, canWrite, saveError, onSubmit, onClose,
}: UpstreamFormDialogProps) {
  const { t } = useTranslation()
  const { form, reposText, confirmations } = state
  const detachHint = saved?.builtin && !confirmations.includes('detach') && identityChanged(saved, {
    ...form,
    name: form.name.trim(),
    url: form.url.trim(),
    repos: form.adapter_type === 'apt' ? parseRepos(reposText) : undefined,
  })

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !saving) onClose() }} modal>
      <DialogContent className="sm:max-w-[560px]" finalFocus={true} closeDisabled={saving}>
        <DialogTitle>{editing ? t('upstreams.editUpstream') : t('upstreams.addUpstream')}</DialogTitle>
        <form onSubmit={onSubmit} className="space-y-4">
          <fieldset className="space-y-3" disabled={saving}>
            <legend className="mb-2 text-[12px] leading-[18px] font-medium text-muted-foreground">
              {t('upstreams.connectionSection')}
            </legend>
            <UpstreamConnectionFields state={state} editing={editing} saved={saved} cascade={cascade} />
          </fieldset>

          <div className="pt-3 shadow-[inset_0_1px_0_var(--divider)]">
            <fieldset className="space-y-3" disabled={saving}>
              <legend className="mb-2 text-[12px] leading-[18px] font-medium text-muted-foreground">
                {t('upstreams.healthSection')}
              </legend>
              <UpstreamHealthFields state={state} />
            </fieldset>
          </div>

          {detachHint && (
            <p role="note" data-upstream-detach-hint className="text-[13px] leading-5 text-muted-foreground">{t('upstreams.detachWarning')}</p>
          )}
          {confirmations.length > 0 && (
            <Notice tone="warning" data-upstream-save-confirmation>
              {confirmations.includes('detach') && <p>{t('upstreams.detachWarning')}</p>}
              {confirmations.includes('trust') && <p>{t('upstreams.forwardCredentialsWarning')}</p>}
            </Notice>
          )}
          {Boolean(saveError) && (
            <Notice tone="danger">{upstreamErrorMessage(saveError, t)}</Notice>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button type="submit" aria-busy={saving || undefined} disabled={saving || !canWrite}>
              {saving ? t('saving')
                : confirmations.includes('trust') ? t('upstreams.forwardCredentialsConfirm')
                : confirmations.includes('detach') ? t('upstreams.detachConfirm')
                : t('save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
