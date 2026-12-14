import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { KeyValueList } from '@/admin/components/KeyValueList'
import { MarkWord } from '@/admin/components/MarkWord'
import { Notice } from '@/admin/components/Notice'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import type { AuthenticationSourceState } from '@/lib/adminApi.types'
import { authenticationRuntimeStatus } from '@/lib/authenticationSettings'

/** Pick OIDC or LDAP before a new source opens in its editor. */
export function ProtocolDialog({ open, onOpenChange, onChoose }: { open: boolean; onOpenChange: (open: boolean) => void; onChoose: (protocol: 'oidc' | 'ldap') => void }) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]" finalFocus>
        <DialogTitle>{t('ldap.chooseProtocol')}</DialogTitle>
        <DialogDescription>{t('ldap.protocolChoiceHint')}</DialogDescription>
        <div className="grid gap-2">
          {(['oidc', 'ldap'] as const).map(protocol => (
            <Button key={protocol} variant="outline" className="h-auto min-h-14 justify-start whitespace-normal px-3 py-2 text-left" onClick={() => onChoose(protocol)}>
              <span className="space-y-0.5">
                <span className="block font-semibold">{protocol === 'ldap' ? 'LDAP / LDAPS' : 'OIDC'}</span>
                <span className="block text-[12px] leading-[18px] font-normal text-muted-foreground">{t(protocol === 'ldap' ? 'ldap.protocolLDAP' : 'ldap.protocolOIDC')}</span>
              </span>
            </Button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}

interface RemovalViewProps {
  /** The source as listed, or undefined when the list no longer has it. */
  source: AuthenticationSourceState | undefined
  canRestore: boolean
  restoring: boolean
  restoreError: boolean
  onBack: () => void
  onRestore: (source: AuthenticationSourceState) => void
}

/** A source removed from the configuration (still running until restart), or one that is gone. */
export function RemovalView({ source, canRestore, restoring, restoreError, onBack, onRestore }: RemovalViewProps) {
  const { t } = useTranslation()
  const running = source?.effective
  const endpoint = source && (source.protocol === 'ldap' ? source.effective?.ldap.url : source.effective?.issuer)
  return (
    <div className="space-y-3">
      <Button variant="ghost" size="sm" onClick={onBack}><Icon name="arrow_back" size="sm" />{t('authentication.backToSources')}</Button>
      <Notice tone={source ? 'warning' : 'info'}>{t(source ? 'authentication.pendingRemoval' : 'authentication.sourceMissing')}</Notice>
      {source && running && (
        <AdminPanel
          title={running.display_name}
          chip={<PanelChip>{source.protocol.toUpperCase()}</PanelChip>}
          extra={(
            <MarkWord kind={running.enabled ? 'ok' : 'standby'} className="text-[12px] leading-[18px] text-foreground-2">
              {t('authentication.running')}: {t(`authentication.${authenticationRuntimeStatus(source)}`)}
            </MarkWord>
          )}
          footer={source.can_restore ? (
            <Button variant="outline" size="sm" disabled={!canRestore || restoring} onClick={() => onRestore(source)}>{t(restoring ? 'saving' : 'authentication.restoreSource')}</Button>
          ) : undefined}
        >
          <KeyValueList
            layout="pairs"
            items={[{
              label: t(source.protocol === 'ldap' ? 'ldap.fields.url' : 'authentication.fields.issuer'),
              value: endpoint || t(source.protocol === 'ldap' ? 'ldap.noEndpoint' : 'authentication.noIssuer'),
              mono: Boolean(endpoint),
            }]}
          />
          <p className="mt-2 text-[12px] leading-[18px] text-muted-foreground">{t(source.can_restore ? 'authentication.restoreHint' : 'authentication.restoreUnavailable')}</p>
        </AdminPanel>
      )}
      {restoreError && <Notice tone="danger">{t('authentication.restoreError')}</Notice>}
    </div>
  )
}

/** Leaving an edited source: stay, or discard the draft (and any typed secret). */
export function LeaveDialog({ open, busy, onStay, onLeave }: { open: boolean; busy: boolean; onStay: () => void; onLeave: () => void }) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onStay() }}>
      <DialogContent className="sm:max-w-[440px]" finalFocus>
        <DialogTitle>{t(busy ? 'authentication.savingLeaveTitle' : 'authentication.leaveTitle')}</DialogTitle>
        <DialogDescription>{t(busy ? 'authentication.savingLeaveHint' : 'authentication.leaveHint')}</DialogDescription>
        <DialogFooter>
          <Button variant="outline" onClick={onStay}>{t('cancel')}</Button>
          <Button variant="destructive" disabled={busy} onClick={onLeave}>{t('authentication.discardAndLeave')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
