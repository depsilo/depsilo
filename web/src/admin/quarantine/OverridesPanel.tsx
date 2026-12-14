import type { UseQueryResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { failureMessage } from '@/admin/security/queryFailure'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { MalwareOverride } from '@/lib/adminApi.types'

import { EcosystemName } from '@/admin/components/PackageCell'
import { dangerOnHover } from '@/admin/components/RowIconAction'
import { RowFacts, RowIdentity } from './parts'
import { formatRemaining } from './quarantineView'

interface OverridesPanelProps {
  query: UseQueryResult<unknown>
  overrides: MalwareOverride[]
  /** The server's clock for the countdowns (or the mount time). */
  now: number
  canWrite: boolean
  onRevoke: (row: MalwareOverride) => void
}

/** 恶意包豁免: 24-hour exemptions, the time left as the warning word; expired rows go quiet. */
export default function OverridesPanel({ query, overrides, now, canWrite, onRevoke }: OverridesPanelProps) {
  const { t } = useTranslation()
  const active = overrides.filter(row => new Date(row.expires_at).getTime() > now).length
  const remaining = (row: MalwareOverride) => new Date(row.expires_at).getTime() - now

  let body
  if (query.isPending) body = <PanelLoading rows={3} head />
  else if (query.isError && !query.data) body = <PanelError message={failureMessage(query.error, t)} onRetry={() => { void query.refetch() }} />
  else if (overrides.length === 0) body = <PanelEmpty icon="verified_user" title={t('quarantine.blocklist.no_overrides_title')} hint={t('quarantine.blocklist.no_overrides_hint') || undefined} />
  else body = (
    <>
      <ul aria-label={t('quarantine.blocklist.overrides_table')} data-quarantine-mobile-list="overrides" className="admin-rows sm:hidden">
        {overrides.map(row => {
          const msLeft = remaining(row)
          const expired = msLeft <= 0
          return (
            <li key={row.id} className="space-y-1.5" data-expired={expired || undefined}>
              <RowIdentity ecosystem={row.ecosystem} packageName={row.package} version={row.version || t('quarantine.blocklist.all_versions')} />
              <RowFacts entries={[
                { label: t('quarantine.col.reason'), value: row.reason },
                { label: t('quarantine.blocklist.col_expires'), value: expired ? t('quarantine.blocklist.expired') : <span className="text-[color:var(--warn-text)]">{formatRemaining(msLeft)}</span> },
              ]} />
              {canWrite && !expired && (
                <Button className={`w-full ${dangerOnHover}`} variant="outline" onClick={() => onRevoke(row)}>
                  <Icon name="undo" size="sm" /> {t('quarantine.revoke.cta')}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      <div className="hidden sm:block">
        <TableContainer label={t('quarantine.blocklist.overrides_table')} minWidth={760}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('quarantine.col.package')}</TableHead>
                <TableHead>{t('quarantine.col.version')}</TableHead>
                <TableHead>{t('quarantine.col.ecosystem')}</TableHead>
                <TableHead>{t('quarantine.col.reason')}</TableHead>
                <TableHead numeric>{t('quarantine.blocklist.col_expires')}</TableHead>
                <TableHead><span className="sr-only">{t('actions')}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overrides.map(row => {
                const msLeft = remaining(row)
                const expired = msLeft <= 0
                return (
                  <TableRow key={row.id} data-expired={expired || undefined} className={expired ? 'text-muted-foreground' : undefined}>
                    <TableCell rowHeader className={`font-medium [overflow-wrap:anywhere] ${expired ? 'text-muted-foreground' : ''}`}>{row.package}</TableCell>
                    <TableCell className={`text-[12px] leading-[18px] text-foreground-2 ${row.version ? 'font-mono' : ''}`}>{row.version || t('quarantine.blocklist.all_versions')}</TableCell>
                    <TableCell><EcosystemName ecosystem={row.ecosystem} muted /></TableCell>
                    <TableCell className="max-w-[28rem] text-[12px] leading-[18px] whitespace-normal text-muted-foreground">{row.reason}</TableCell>
                    <TableCell numeric className={expired ? 'text-muted-foreground' : 'text-[color:var(--warn-text)]'}>
                      {expired ? t('quarantine.blocklist.expired') : formatRemaining(msLeft)}
                    </TableCell>
                    <TableCell className="w-px text-right whitespace-nowrap">
                      {canWrite && !expired && (
                        <Button size="xs" variant="ghost" className={dangerOnHover} onClick={() => onRevoke(row)}>
                          <Icon name="undo" size="sm" /> {t('quarantine.revoke.cta')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </TableContainer>
      </div>
    </>
  )

  return (
    <AdminPanel
      title={t('quarantine.blocklist.overrides_title')}
      chip={overrides.length > 0 ? <PanelChip tone={active > 0 ? 'warning' : undefined}>{active}</PanelChip> : undefined}
      flush
      data-blocklist-overrides
    >
      <p className="px-3 py-2 text-[12px] leading-[18px] text-muted-foreground shadow-[inset_0_-1px_0_var(--divider)]">{t('quarantine.blocklist.overrides_hint')}</p>
      {Boolean(query.data) && query.isRefetchError && <div className="px-3 pt-2"><StaleDataNotice refreshing={query.isFetching} onRefresh={() => query.refetch()} /></div>}
      {body}
    </AdminPanel>
  )
}
