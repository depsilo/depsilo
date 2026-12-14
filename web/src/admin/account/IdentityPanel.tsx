import { useTranslation } from 'react-i18next'

import { AdminPanel } from '@/admin/components/AdminPanel'
import { KeyValueList } from '@/admin/components/KeyValueList'
import { Badge } from '@/components/ui/badge'
import type { usePrincipal } from '@/hooks/usePrincipal'
import type { LoginIdentitiesResponse } from '@/lib/adminApi.types'

type Principal = ReturnType<typeof usePrincipal>['principal']

/**
 * 当前账户 (side): who is signed in, with which role, where the permissions
 * come from, and how this session signed in; the authority sentence under it.
 */
export default function IdentityPanel({ principal, data }: { principal: Principal; data?: LoginIdentitiesResponse }) {
  const { t } = useTranslation()
  const managed = principal?.permission_source === 'oidc' || principal?.permission_source === 'ldap'
  const method = principal?.login_method
  const provider = data?.providers?.find(source => source.id === data.current_provider_id)
  const session = method === 'password' ? t('account.password')
    : method === 'api_token' ? t('account.sessionApiToken')
    : provider?.name ?? method?.toUpperCase() ?? ''
  return (
    <AdminPanel title={t('account.identityTitle')} footer={<p className="acct-caption">{t(managed ? 'account.managedAuthority' : 'account.localAuthority')}</p>}>
      <KeyValueList
        items={[
          { label: t('users.user'), value: <span className="acct-username">{principal?.username}</span> },
          { label: t('users.role'), value: <Badge variant="neutral">{t(principal?.role === 'admin' ? 'users.admin' : 'users.readonly')}</Badge> },
          { label: t('account.permissionSource'), value: t(managed ? 'account.externalSource' : 'account.localSource') },
          { label: t('account.sessionMethod'), value: session },
        ]}
      />
    </AdminPanel>
  )
}
