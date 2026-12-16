import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { Notice } from '@/admin/components/Notice'
import { getAdminRouteHref } from '@/admin/routes'
import { adminApi } from '@/lib/api'
import { getReadiness } from '@/lib/readiness'
import { unreachableByRole } from '@/lib/upstreamGroups'

function HealthLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className="admin-link qs-verify-inline-link">{children}</Link>
}

/**
 * What could stop this client's first request: the service not ready
 * (danger), related Upstreams in use that fail (warning, with the fake-IP
 * remedy when that is the cause), and notes on unreachable standbys and on
 * health that could not be read.
 */
export default function ConnectionHealth({ ecosystem }: { ecosystem: string }) {
  const { t } = useTranslation()
  const ready = useQuery({ queryKey: ['admin', 'readiness'], queryFn: async ({ signal }) => (await getReadiness({ signal })).data, refetchInterval: 30_000, retry: false })
  const upstreams = useQuery({ queryKey: ['admin', 'verify-upstreams'], queryFn: async ({ signal }) => (await adminApi.listUpstreams({ signal })).data, refetchInterval: 30_000, retry: false })
  const related = upstreams.data?.items.filter(upstream => upstream.adapter_type === ecosystem) ?? []
  // A standby carries no traffic, so one that cannot be reached is a note, not a warning about this client's requests.
  const { inUse: affected, standby } = unreachableByRole(related)
  // Hugging Face tokens go only to upstreams trusted with them: when none of those can be reached, gated and private models cannot be either.
  const tokenStandby = related.some(upstream => upstream.forward_credentials && upstream.healthy)
    ? [] : standby.filter(upstream => upstream.forward_credentials)
  // Fake-IP DNS that Depsilo cannot connect through fails every public upstream at once, with the same fixes for all, so name them here instead of only on the Upstreams page.
  const fakeIP = affected.filter(upstream => upstream.last_failure?.code === 'egress_fake_ip')
  const notReady = ready.data?.status === 'not_ready'
  const unknown = ready.isError || upstreams.isError
  if (!notReady && affected.length === 0 && standby.length === 0 && !unknown) return null
  return (
    <div className="qs-verify-health">
      {notReady && <Notice tone="danger" className="qs-verify-notice">
        {ready.isError && `${t('quickstart.verify.lastKnownHealth')} `}
        {t('quickstart.verify.proxyUnavailable')} <HealthLink to={getAdminRouteHref('dashboard')}>{t('quickstart.verify.viewServiceStatus')}</HealthLink>
      </Notice>}
      {affected.length > 0 && <Notice tone="warning" className="qs-verify-notice" data-verify-upstream-warning>
        {upstreams.isError && `${t('quickstart.verify.lastKnownHealth')} `}
        {t('quickstart.verify.upstreamAttention', { names: affected.map(upstream => upstream.name).join(', ') })}{' '}
        {fakeIP.length > 0 && <span data-verify-upstream-failure="egress_fake_ip">
          {t('quickstart.verify.upstreamFakeIP', { names: fakeIP.map(upstream => upstream.name).join(', ') })} {t('upstreams.failure.egress_fake_ip.action')}{' '}
        </span>}
        <HealthLink to={getAdminRouteHref('upstreams')}>{t('quickstart.verify.viewUpstreams')}</HealthLink>
      </Notice>}
      {standby.length > 0 && <p data-verify-standby className="qs-verify-note">
        {t('quickstart.verify.standbyUnreachable', { count: standby.length, names: standby.map(upstream => upstream.name).join(', ') })}
        {tokenStandby.length > 0 && ` ${t('quickstart.verify.standbyTokens', { count: tokenStandby.length, names: tokenStandby.map(upstream => upstream.name).join(', ') })}`}
      </p>}
      {unknown && <p className="qs-verify-note">{t('quickstart.verify.healthUnknown')} <HealthLink to={getAdminRouteHref('dashboard')}>{t('quickstart.verify.viewServiceStatus')}</HealthLink></p>}
    </div>
  )
}
