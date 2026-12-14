import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { Button } from '@/components/ui/button'
import { adminApi } from '@/lib/api'
import { getReadiness } from '@/lib/readiness'
import { unreachableByRole } from '@/lib/upstreamGroups'

/**
 * What could stop this client's first request: the service not ready
 * (danger), related Upstreams in use that fail (warning, with the fake-IP
 * remedy when that is the cause), and notes on unreachable standbys and on
 * health that could not be read.
 */
export default function ConnectionHealth({ ecosystem, onNavigate }: { ecosystem: string; onNavigate: (destination: 'dashboard' | 'upstreams') => void }) {
  const { t } = useTranslation()
  const ready = useQuery({ queryKey: ['admin', 'readiness'], queryFn: async ({ signal }) => (await getReadiness({ signal })).data, refetchInterval: 30_000, retry: false })
  const upstreams = useQuery({ queryKey: ['admin', 'connect-upstreams'], queryFn: async ({ signal }) => (await adminApi.listUpstreams({ signal })).data, refetchInterval: 30_000, retry: false })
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
    <div className="connection-health">
      {notReady && <Notice tone="danger" className="connection-notice connection-danger">
        {ready.isError && `${t('onboarding.lastKnownHealth')} `}
        {t('onboarding.proxyUnavailable')} <Button variant="link" size="xs" className="connection-inline-action" type="button" onClick={() => onNavigate('dashboard')}>{t('onboarding.viewServiceStatus')}</Button>
      </Notice>}
      {affected.length > 0 && <Notice tone="warning" className="connection-notice connection-warning">
        {upstreams.isError && `${t('onboarding.lastKnownHealth')} `}
        {t('onboarding.upstreamAttention', { names: affected.map(upstream => upstream.name).join(', ') })}{' '}
        {fakeIP.length > 0 && <span data-connect-upstream-failure="egress_fake_ip">
          {t('onboarding.upstreamFakeIP', { names: fakeIP.map(upstream => upstream.name).join(', ') })} {t('upstreams.failure.egress_fake_ip.action')}{' '}
        </span>}
        <Button variant="link" size="xs" className="connection-inline-action" type="button" onClick={() => onNavigate('upstreams')}>{t('onboarding.viewUpstreams')}</Button>
      </Notice>}
      {standby.length > 0 && <p data-connect-standby className="connection-note">
        {t('onboarding.standbyUnreachable', { count: standby.length, names: standby.map(upstream => upstream.name).join(', ') })}
        {tokenStandby.length > 0 && ` ${t('onboarding.standbyTokens', { count: tokenStandby.length, names: tokenStandby.map(upstream => upstream.name).join(', ') })}`}
      </p>}
      {unknown && <p className="connection-note">{t('onboarding.healthUnknown')} <Button variant="link" size="xs" className="connection-inline-action" type="button" onClick={() => onNavigate('dashboard')}>{t('onboarding.viewServiceStatus')}</Button></p>}
    </div>
  )
}
