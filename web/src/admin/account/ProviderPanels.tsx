import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { AdminPanel } from '@/admin/components/AdminPanel'
import { MarkWord } from '@/admin/components/MarkWord'
import { getAdminRouteHref } from '@/admin/routes'
import Icon from '@/components/Icon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

import MethodRow from './MethodRow'
import type { AccountProvider } from './useProofAction'

interface ProviderRowProps {
  provider: AccountProvider
  /** The row offers 绑定 {{name}}; otherwise it shows its state as a badge. */
  canLink: boolean
  stale: boolean
  onLink: (provider: AccountProvider) => void
}

/** A source this account has not bound: bind action or its state, and its details. */
function ProviderRow({ provider, canLink, stale, onLink }: ProviderRowProps) {
  const { t } = useTranslation()
  return (
    <MethodRow
      icon="link"
      name={<span className="break-all">{provider.name}</span>}
      action={canLink
        ? <Button size="sm" className="h-auto max-w-full whitespace-normal break-words" disabled={stale} onClick={() => onLink(provider)}>{t('account.linkProvider', { name: provider.name })}</Button>
        : <Badge variant="neutral">{t(provider.enabled ? 'account.notBound' : 'account.notEnabled')}</Badge>}
      detailsLabel={t('account.detailsFor', { name: provider.name })}
      details={<>
        <p className="break-all">{t('account.sourceId', { id: provider.id })} · {provider.protocol?.toUpperCase() ?? 'OIDC'}</p>
        {provider.enabled && Boolean(provider.session_ttl_seconds) && <p>{t('account.sessionMinutes', { count: (provider.session_ttl_seconds ?? 0) / 60 })}</p>}
      </>}
    >
      {!provider.enabled && <p>{t('account.sourceDisabledHint')}</p>}
    </MethodRow>
  )
}

interface AvailablePanelProps {
  providers: AccountProvider[]
  /** This account may bind (local password proof, the instance allows linking). */
  canLink: boolean
  stale: boolean
  onLink: (provider: AccountProvider) => void
}

/** 可绑定的登录方式: enabled sources this account can still bind. */
export function AvailablePanel({ providers, canLink, stale, onLink }: AvailablePanelProps) {
  const { t } = useTranslation()
  return (
    <AdminPanel title={t('account.availableMethods')} flush footer={<p className="acct-caption">{t('account.linkAvailableHint')}</p>}>
      <ul className="acct-rows">
        {providers.map(provider => (
          <ProviderRow key={provider.id} provider={provider} canLink={canLink && provider.can_link} stale={stale} onLink={onLink} />
        ))}
      </ul>
    </AdminPanel>
  )
}

interface ExternalPanelProps {
  /** No source is configured and nothing is bound: external sign-in is off. */
  none: boolean
  /** Sources exist, but this account is managed by one and cannot bind others. */
  managed: boolean
  disabled: AccountProvider[]
  /** Every source is switched off: who can switch one on. */
  allDisabled: boolean
  admin: boolean
  /** Some source is on or bound: how binding and sign-out behave. */
  explain: boolean
}

/**
 * 外部登录 (side): the state of external sign-in for this account, the
 * sources that are switched off as rows (name, protocol, 未启用), where an
 * administrator turns them on, and what binding and sign-out do, as body
 * text. Not rendered when it would be empty.
 */
export function ExternalPanel({ none, managed, disabled, allDisabled, admin, explain }: ExternalPanelProps) {
  const { t } = useTranslation()
  if (!none && !managed && disabled.length === 0 && !allDisabled && !explain) return null
  return (
    <AdminPanel title={t('account.externalLogin')} bodyClassName="acct-external">
      {none && <p>{t('account.providerDisabledHint')}</p>}
      {managed && <p>{t('account.managedLinkHint')}</p>}
      {allDisabled && (admin
        ? <Button variant="outline" size="sm" nativeButton={false} role="link" render={<Link to={getAdminRouteHref('authentication')} />}>{t('account.manageAuthentication')}<Icon name="arrow_forward" size="sm" /></Button>
        : <p>{t('account.contactAdmin')}</p>)}
      {disabled.length > 0 && (
        <section className="acct-off" aria-labelledby="acct-off-title">
          <h3 id="acct-off-title" className="acct-off-title">{t('account.disabledSources', { count: disabled.length })}</h3>
          <ul className="acct-off-rows">
            {disabled.map(provider => (
              <li key={provider.id} className="acct-off-row" data-account-disabled-source={provider.id}>
                <span className="acct-off-name" title={provider.name}>{provider.name}</span>
                <Badge variant="neutral">{provider.protocol?.toUpperCase() ?? 'OIDC'}</Badge>
                <MarkWord kind="standby" className="ml-auto">{t('account.notEnabled')}</MarkWord>
              </li>
            ))}
          </ul>
          <p>{t('account.sourceDisabledHint')}</p>
        </section>
      )}
      {explain && (
        <div className="acct-explain" data-account-binding-scope>
          <p>{t('account.bindingScope')}</p>
          <p>{t('account.logoutScope')}</p>
        </div>
      )}
    </AdminPanel>
  )
}
