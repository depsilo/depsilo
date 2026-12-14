import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

import type { ProofActionState } from './useProofAction'

interface ProofDialogProps {
  proof: ProofActionState
  /** The identity this session signed in with, to warn before unlinking it. */
  currentIdentityId?: number
  identityName: (identity: Extract<NonNullable<ProofActionState['action']>, { kind: 'unlink' }>['identity']) => string
}

/** The password proof behind linking or unlinking a login method (cancel, then confirm, in the footer). */
export default function ProofDialog({ proof, currentIdentityId, identityName }: ProofDialogProps) {
  const { t } = useTranslation()
  const { action, busy, error, directoryBlocked } = proof
  const ldapLink = action?.kind === 'link' && action.provider.protocol === 'ldap'
  return (
    <Dialog open={action !== null} onOpenChange={open => { if (!open) proof.close() }} modal>
      <DialogContent className="sm:max-w-[440px]" finalFocus closeDisabled={busy}>
        <DialogTitle className="break-words pr-10">
          {t(action?.kind === 'unlink' ? 'account.unlinkTitle' : 'account.linkTitle', { name: action?.kind === 'unlink' ? identityName(action.identity) : action?.provider.name })}
        </DialogTitle>
        <DialogDescription>
          {t(action?.kind === 'unlink' ? 'account.unlinkHint' : ldapLink ? 'ldap.linkHint' : 'account.linkHint')}
        </DialogDescription>
        {action?.kind === 'unlink' && currentIdentityId === action.identity.id && <Notice tone="warning">{t('account.unlinkCurrentSession')}</Notice>}
        {directoryBlocked && <Notice tone="warning">{t('ldap.errors.https')}</Notice>}
        <form className="space-y-4" onSubmit={event => { void proof.submit(event) }}>
          <Field>
            <FieldLabel htmlFor="account-proof">{t('account.currentPassword')}</FieldLabel>
            <Input id="account-proof" type="password" autoComplete="current-password" value={proof.password} onChange={event => proof.setPassword(event.target.value)} required disabled={busy || directoryBlocked} />
          </Field>
          {ldapLink && <>
            <Field>
              <FieldLabel htmlFor="account-directory-username">{t('ldap.username')}</FieldLabel>
              <Input id="account-directory-username" value={proof.directoryUsername} onChange={event => proof.setDirectoryUsername(event.target.value)} autoComplete="off" required disabled={busy || directoryBlocked} />
            </Field>
            <Field>
              <FieldLabel htmlFor="account-directory-password">{t('ldap.password')}</FieldLabel>
              <Input id="account-directory-password" type="password" value={proof.directoryPassword} onChange={event => proof.setDirectoryPassword(event.target.value)} autoComplete="new-password" required disabled={busy || directoryBlocked} />
            </Field>
          </>}
          {error && !directoryBlocked && <Notice tone="danger">{t(error)}</Notice>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={proof.close}>{t('cancel')}</Button>
            <Button
              type="submit"
              variant={action?.kind === 'unlink' ? 'destructive' : 'default'}
              disabled={busy || directoryBlocked || !proof.password || (ldapLink && (!proof.directoryUsername.trim() || !proof.directoryPassword))}
              aria-busy={busy}
            >
              {t(busy ? 'account.processing' : action?.kind === 'unlink' ? 'account.confirmUnlink' : ldapLink ? 'ldap.confirmLink' : 'account.continueToProvider')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
