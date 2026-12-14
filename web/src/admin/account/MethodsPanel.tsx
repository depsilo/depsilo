import { useTranslation } from 'react-i18next'

import { AdminPanel } from '@/admin/components/AdminPanel'
import { KeyValueList } from '@/admin/components/KeyValueList'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { LoginIdentitiesResponse, LoginIdentity } from '@/lib/adminApi.types'
import { formatDate, formatTime } from '@/lib/utils'

import MethodRow from './MethodRow'
import type { AccountProvider } from './useProofAction'

interface MethodsPanelProps {
  data: LoginIdentitiesResponse
  providers: AccountProvider[]
  /** This session signed in with the local password. */
  passwordSession: boolean
  localProofAvailable: boolean
  /** The last refresh failed: actions wait for a fresh read. */
  stale: boolean
  identityName: (identity: LoginIdentity) => string
  onUnlink: (identity: LoginIdentity) => void
}

const stamp = (value: string) => `${formatDate(value)} ${formatTime(value, 'time')}`

/** 当前登录方式: the local password and every bound identity, one row each. */
export default function MethodsPanel({ data, providers, passwordSession, localProofAvailable, stale, identityName, onUnlink }: MethodsPanelProps) {
  const { t } = useTranslation()
  return (
    <AdminPanel title={t('account.methods')} flush>
      <ul className="acct-rows">
        <MethodRow
          icon="key"
          name={t('account.password')}
          badges={<>
            {passwordSession && <Badge variant="outline">{t('account.currentSession')}</Badge>}
            <Badge variant={data.password_enabled ? 'success' : 'neutral'}>{t(data.password_enabled ? 'account.available' : 'account.notConfigured')}</Badge>
          </>}
        >
          <p>{t(data.password_enabled ? 'account.passwordHint' : 'account.passwordUnavailable')}</p>
        </MethodRow>
        {data.identities.map(identity => {
          const provider = providers.find(source => source.id === identity.provider)
          const loginAvailable = identity.provider_matches !== false && (identity.login_available ?? Boolean(provider?.enabled))
          const current = data.current_identity_id === identity.id && (!data.current_provider_id || data.current_provider_id === identity.provider)
          return (
            <MethodRow
              key={identity.id}
              icon="link"
              name={<span className="break-all">{identityName(identity)}</span>}
              badges={<>
                {current && <Badge variant="outline">{t('account.currentSession')}</Badge>}
                <Badge variant={loginAvailable ? 'success' : 'warning'}>{t(loginAvailable ? 'account.bound' : 'account.boundUnavailable')}</Badge>
              </>}
              action={localProofAvailable && identity.can_unlink && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={identity.provider_matches === false ? t('account.unlinkTitle', { name: identityName(identity) }) : undefined}
                  disabled={stale}
                  onClick={() => onUnlink(identity)}
                >
                  {t('account.unlink')}
                </Button>
              )}
              detailsLabel={t('account.detailsFor', { name: identityName(identity) })}
              details={<>
                <p className="break-all">{t('account.sourceId', { id: identity.provider })}</p>
                {loginAvailable && Boolean(provider?.session_ttl_seconds) && <p>{t('account.sessionMinutes', { count: (provider?.session_ttl_seconds ?? 0) / 60 })}</p>}
                <KeyValueList
                  layout="pairs"
                  labelWidth="narrow"
                  ruled={false}
                  items={[
                    { label: t('account.boundAt'), value: stamp(identity.created_at) },
                    { label: t('users.lastLogin'), value: identity.last_login_at ? stamp(identity.last_login_at) : t('account.neverSignedIn') },
                  ]}
                />
              </>}
            >
              <p className="acct-row-identity">{identity.display_name}</p>
              {identity.provider_matches === false
                ? <p>{t('account.boundProviderChanged')}</p>
                : !loginAvailable && <p>{t(provider?.enabled === false ? 'account.boundProviderDisabled' : 'account.boundProviderUnknown')}</p>}
              {!identity.can_unlink && <p>{t('account.managedHint')}</p>}
            </MethodRow>
          )
        })}
      </ul>
    </AdminPanel>
  )
}
