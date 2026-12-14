import { useLocation } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import IdentityPanel from '@/admin/account/IdentityPanel'
import MethodsPanel from '@/admin/account/MethodsPanel'
import ProofDialog from '@/admin/account/ProofDialog'
import { AvailablePanel, ExternalPanel } from '@/admin/account/ProviderPanels'
import { useProofAction, type AccountProvider } from '@/admin/account/useProofAction'
import { AdminGrid } from '@/admin/components/AdminGrid'
import AdminPage from '@/admin/components/AdminPage'
import { AdminPanel } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelError, PanelLoading } from '@/admin/components/PanelState'
import RefreshControl from '@/admin/components/RefreshControl'
import { usePrincipal } from '@/hooks/usePrincipal'
import type { LoginIdentity } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'
import { authenticationApi } from '@/lib/authenticationApi'

import '@/admin/account/account.css'

/**
 * 账户安全 (recipe C without a section nav, so main-side): the login methods
 * this account has and can bind on the left; who is signed in and the state
 * of external sign-in on the right.
 */
export default function Account() {
  const { t } = useTranslation()
  const location = useLocation()
  const { principal } = usePrincipal()
  const apiTokenSession = principal?.auth_method === 'api_token'
  const proof = useProofAction()
  const identities = useQuery({
    queryKey: ['auth', 'identities'],
    queryFn: async ({ signal }) => (await authenticationApi.identities({ signal })).data,
    enabled: Boolean(principal && !apiTokenSession),
    retry: false,
  })
  const data = identities.data
  const providers: AccountProvider[] = data?.providers ?? []
  const boundSources = new Set(data?.identities.map(identity => identity.provider))
  const unboundProviders = providers.filter(provider => !boundSources.has(provider.id))
  const availableProviders = unboundProviders.filter(provider => provider.enabled)
  const disabledProviders = unboundProviders.filter(provider => !provider.enabled)
  const localProofAvailable = data?.permission_source === 'local' && data.password_enabled
  const stale = identities.isRefetchError
  const identityName = (identity: LoginIdentity) => identity.provider_matches === false ? t('account.previousProviderNamed', { id: identity.provider }) : identity.provider_name
  const loadError = getApiError(identities.error).status === 403 ? t('common.permissionDenied') : t('account.loadError')

  const main = apiTokenSession
    ? <Notice tone="info">{t('account.apiTokenSession')}</Notice>
    : !data
      ? (
        <AdminPanel title={t('account.methods')} flush>
          {identities.isError
            ? <PanelError message={loadError} onRetry={() => { void identities.refetch() }} />
            : <PanelLoading rows={3} />}
        </AdminPanel>
      )
      : <>
        {stale && <Notice tone="warning">{t('account.stale')}</Notice>}
        {(location.state?.identityLinked || proof.linked) && !proof.unlinked && <Notice tone="ok">{t('account.linked')}</Notice>}
        {proof.unlinked && <Notice tone="ok">{t('account.unlinked')}</Notice>}
        <MethodsPanel
          data={data}
          providers={providers}
          passwordSession={principal?.login_method === 'password'}
          localProofAvailable={localProofAvailable}
          stale={stale}
          identityName={identityName}
          onUnlink={identity => proof.open({ kind: 'unlink', identity })}
        />
        {availableProviders.length > 0 && localProofAvailable && (
          <AvailablePanel
            providers={availableProviders}
            canLink={Boolean(data.can_link)}
            stale={stale}
            onLink={provider => proof.open({ kind: 'link', provider })}
          />
        )}
      </>

  return (
    <AdminPage
      description={t('account.subtitle')}
      actions={!apiTokenSession && <RefreshControl updatedAt={identities.dataUpdatedAt} fetching={identities.isFetching} onRefresh={() => { void identities.refetch() }} />}
    >
      <AdminGrid layout="main-side">
        <div className="acct-column">{main}</div>
        <div className="acct-column">
          <IdentityPanel principal={principal} data={data} />
          {data && !apiTokenSession && (
            <ExternalPanel
              none={providers.length === 0 && data.identities.length === 0}
              managed={availableProviders.length > 0 && !localProofAvailable}
              disabled={disabledProviders}
              allDisabled={providers.every(provider => !provider.enabled)}
              admin={principal?.role === 'admin'}
              explain={providers.some(provider => provider.enabled) || data.identities.length > 0}
            />
          )}
        </div>
      </AdminGrid>
      <ProofDialog proof={proof} currentIdentityId={data?.current_identity_id} identityName={identityName} />
    </AdminPage>
  )
}
