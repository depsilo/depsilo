import { useTranslation } from 'react-i18next'
import Icon from '@/components/Icon'
import type { AuthenticationImpact as Impact } from '@/lib/adminApi.types'
import { KeyValueList } from './KeyValueList'
import { PanelError } from './PanelState'

/** An observation, not a promise: accounts and sessions can change before restart. */
export default function AuthenticationImpact({ data, pending, retry }: { data?: Impact; pending: boolean; retry: () => void }) {
  const { t, i18n } = useTranslation()
  if (pending) return <p role="status" className="text-[13px] leading-5 text-muted-foreground">{t('authentication.impactLoading')}</p>
  if (!data) return <PanelError className="p-0" message={t('authentication.impactError')} onRetry={retry} />
  return <section className="space-y-2 rounded-[var(--ui-radius-md)] bg-muted px-3 py-2 text-[13px] leading-5" aria-label={t('authentication.impactTitle')}>
    <h3 className="text-[13px] leading-5 font-semibold text-foreground">{t('authentication.impactTitle')}</h3>
    <KeyValueList items={(['bound_user_count', 'dependent_managed_user_count', 'active_session_count'] as const).map(key => ({ id: key, label: t(`authentication.impact.${key}`), value: data[key] }))} />
    {data.users.length > 0 && <details className="group/impact">
      <summary className="flex min-h-7 cursor-pointer list-none items-center gap-1 rounded-[var(--ui-radius-sm)] font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"><Icon name="chevron_right" size="sm" className="text-muted-foreground transition-transform group-open/impact:rotate-90 motion-reduce:transition-none" /><span>{t('authentication.affectedUsers')}</span></summary>
      <ul className="mt-1">{data.users.map(user => <li key={user.id} className="flex flex-wrap justify-between gap-2 py-1 shadow-[inset_0_-1px_0_var(--divider)] last:shadow-none"><span className="break-all">{user.username}</span><span className="text-muted-foreground">{t(user.permission_source !== 'local' ? 'authentication.managedAccount' : 'authentication.localAccount')}{!user.enabled && ` · ${t('authentication.disabled')}`}</span></li>)}</ul>
      {data.users_truncated && <p className="mt-1 text-[12px] leading-[18px] text-muted-foreground">{t('authentication.usersTruncated')}</p>}
    </details>}
    <p className="text-[12px] leading-[18px] text-muted-foreground">{t('authentication.impactObserved', { time: new Date(data.observed_at).toLocaleString(i18n.language) })}</p>
  </section>
}
