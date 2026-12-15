import { useTranslation } from 'react-i18next'

import { AdminGrid } from '@/admin/components/AdminGrid'
import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { KeyValueList } from '@/admin/components/KeyValueList'
import { MarkWord } from '@/admin/components/MarkWord'
import { PanelEmpty } from '@/admin/components/PanelState'
import { useListLocale } from '@/admin/components/useListLocale'
import Icon from '@/components/Icon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { AuthenticationSourceState } from '@/lib/adminApi.types'
import { authenticationConfiguredStatus, authenticationRuntimeStatus } from '@/lib/authenticationSettings'
import { ldapConfiguredStatus } from '@/lib/ldapAuthentication'
import { formatCount } from '@/lib/numberFormat'

import './authentication.css'

function endpoint(source: AuthenticationSourceState, which: 'effective' | 'configured') {
  if (source.protocol === 'ldap') return source[which]?.ldap.url
  return source[which]?.issuer
}

function SourceRow({ source, onConfigure }: { source: AuthenticationSourceState; onConfigure: () => void }) {
  const { t } = useTranslation()
  const running = source.effective
  const name = running?.display_name || source.configured?.display_name || source.id
  const runtime = authenticationRuntimeStatus(source)
  const configured = source.protocol === 'ldap' ? ldapConfiguredStatus(source) : authenticationConfiguredStatus(source)
  return (
    <li className="auth-source-row" data-auth-source={source.id}>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="min-w-0 text-[13px] leading-5 font-medium break-all text-foreground">{name}</h3>
          <Badge variant="neutral">{source.protocol.toUpperCase()}</Badge>
          <MarkWord kind={runtime === 'enabled' ? 'ok' : 'standby'} className="text-[12px] leading-[18px] text-foreground-2">
            {t('authentication.running')}: {t(`authentication.${runtime}`)}
          </MarkWord>
        </div>
        {running && (
          <p className="mt-0.5 font-mono text-[12px] leading-[18px] break-all text-muted-foreground">
            {endpoint(source, 'effective') || t('ldap.noEndpoint')}
          </p>
        )}
        {(!running || source.pending_restart) && (
          <div className="auth-source-saved">
            <div className="flex flex-wrap items-center gap-2">
              <span>{t('authentication.savedConfig')}: {t(`authentication.${configured}`)}</span>
              {source.pending_restart && <Badge variant="warning">{t('authentication.pendingBadge')}</Badge>}
            </div>
            {source.configured && (
              <p className="break-all text-muted-foreground">
                {source.configured.display_name} · {endpoint(source, 'configured')
                  ? <span className="font-mono text-[12px] leading-[18px]">{endpoint(source, 'configured')}</span>
                  : t('ldap.noEndpoint')}
              </p>
            )}
          </div>
        )}
      </div>
      <Button variant="outline" size="sm" className="flex-none" aria-label={t('authentication.configureNamed', { name })} onClick={onConfigure}>
        {t(source.configured ? 'authentication.configure' : 'authentication.viewRemoval')}
        <Icon name="arrow_forward" size="sm" />
      </Button>
    </li>
  )
}

interface SourceListProps {
  sources: AuthenticationSourceState[]
  onConfigure: (source: AuthenticationSourceState) => void
}

/** The sources panel and, beside it, what the list means and how many sources are live. */
export default function SourceList({ sources, onConfigure }: SourceListProps) {
  const { t } = useTranslation()
  const locale = useListLocale()
  const enabled = sources.filter(source => source.effective?.enabled).length
  const pending = sources.filter(source => source.pending_restart || !source.configured).length
  return (
    <AdminGrid layout="main-side">
      <AdminPanel
        title={t('authentication.sources')}
        chip={sources.length > 0 && <PanelChip>{formatCount(sources.length, locale)}</PanelChip>}
        flush
        data-grid-align="start"
      >
        {sources.length === 0 ? (
          // A heading in the empty phrase's own type (13/20 --foreground-2), not the base 17px h3.
          <PanelEmpty
            icon="key"
            title={<h3 className="[font:inherit] [color:inherit]">{t('authentication.emptyTitle')}</h3>}
            hint={t('authentication.emptyHint')}
          />
        ) : (
          <ul className="auth-source-list">
            {sources.map(source => <SourceRow key={source.id} source={source} onConfigure={() => onConfigure(source)} />)}
          </ul>
        )}
      </AdminPanel>
      <AdminPanel title={t('authentication.overview')} data-grid-align="start">
        <div className="space-y-3 text-[13px] leading-5 text-foreground-2">
          <KeyValueList
            aria-label={t('authentication.overview')}
            items={[
              { label: t('authentication.summaryTotal'), value: formatCount(sources.length, locale) },
              { label: t('authentication.summaryEnabled'), value: formatCount(enabled, locale) },
              { label: t('authentication.summaryPending'), value: formatCount(pending, locale) },
            ]}
          />
          <p>{t('authentication.sourcesHint')}</p>
          <p className="text-[12px] leading-[18px] text-muted-foreground">{t('authentication.listHelp')}</p>
        </div>
      </AdminPanel>
    </AdminGrid>
  )
}
