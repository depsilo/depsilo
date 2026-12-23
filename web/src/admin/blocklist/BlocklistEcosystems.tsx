import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'

import { ecosystemAction, errorHintKey } from '@/admin/blocklist/syncStatus'
import { Notice } from '@/admin/components/Notice'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import EcosystemIcon from '@/components/EcosystemIcon'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { BlocklistEcosystem, BlocklistSyncRequest } from '@/lib/adminApi.types'
import { isEcosystemType } from '@/lib/ecosystemTypes'
import { formatBytes, formatTime } from '@/lib/utils'

import { EcosystemPhoneList, StateWord, TwoLine } from './BlocklistEcosystemParts'

interface BlocklistEcosystemsProps {
  ecosystems: BlocklistEcosystem[]
  /** Whether the viewer may request syncs and this instance downloads at all. */
  canSync: boolean
  /** The sync request in flight, if any. */
  pending: BlocklistSyncRequest | null
  onSync: (ecosystem: string) => void
  onApplyDeletions: (ecosystem: BlocklistEcosystem) => void
}

const COLUMNS = 9

/**
 * Each dataset ecosystem's sync state: ruled rows on phones, the default
 * table in a named scroll region otherwise (state as mark + word, counts
 * and sizes right-aligned, times sans tabular). A failing ecosystem's
 * remedy, by its error kind, sits under its row as a warning notice.
 */
export default function BlocklistEcosystems(props: BlocklistEcosystemsProps) {
  const { ecosystems, canSync, pending, onSync, onApplyDeletions } = props
  const { t, i18n } = useTranslation()
  const number = (value: number) => value.toLocaleString(i18n.language)
  const time = (value: string | null) => value ? formatTime(value) : '—'

  function action(ecosystem: BlocklistEcosystem, wide: boolean) {
    const kind = ecosystemAction(ecosystem)
    if (!kind || !canSync) return null
    const busy = pending !== null && pending.ecosystem === ecosystem.ecosystem && !pending.full
    const label = kind === 'download' ? t('quarantine.blocklist.download_now') : t('quarantine.blocklist.retry_now')
    return (
      <Button
        size={wide ? 'md' : 'xs'}
        variant="outline"
        className={wide ? 'w-full' : undefined}
        aria-busy={busy || undefined}
        disabled={pending !== null}
        aria-label={`${label}: ${ecosystemLabel(ecosystem.ecosystem)}`}
        onClick={() => onSync(ecosystem.ecosystem)}
      >
        <Icon name={kind === 'download' ? 'download' : 'sync'} size="sm" /> {busy ? t('quarantine.blocklist.requesting') : label}
      </Button>
    )
  }

  function held(ecosystem: BlocklistEcosystem) {
    if (ecosystem.held_deletions <= 0) return <span className="text-muted-foreground">0</span>
    return (
      <span className="inline-flex flex-wrap items-center justify-end gap-2">
        <span className="font-semibold text-[color:var(--warn-text)]">{number(ecosystem.held_deletions)}</span>
        {canSync && (
          <Button size="xs" variant="outline" disabled={pending !== null} aria-label={`${t('quarantine.blocklist.apply_deletions')}: ${ecosystemLabel(ecosystem.ecosystem)}`} onClick={() => onApplyDeletions(ecosystem)}>
            {t('quarantine.blocklist.apply_deletions')}
          </Button>
        )}
      </span>
    )
  }

  function failure(ecosystem: BlocklistEcosystem) {
    const hintKey = errorHintKey(ecosystem)
    if (!hintKey) return null
    return (
      <Notice tone="warning" data-blocklist-failure={ecosystem.ecosystem}>
        <p>{t(hintKey, { status: ecosystem.http_status ?? '' })}</p>
        {ecosystem.last_error && <p className="text-[12px] leading-[18px] [overflow-wrap:anywhere] text-muted-foreground">{ecosystem.last_error}</p>}
      </Notice>
    )
  }

  return (
    <>
      <EcosystemPhoneList ecosystems={ecosystems} number={number} time={time} held={held} failure={failure} action={action} />
      <div className="hidden sm:block">
        <TableContainer label={t('quarantine.blocklist.ecosystems_table')} minWidth={1040}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('quarantine.col.ecosystem')}</TableHead>
                <TableHead>{t('quarantine.blocklist.col.state')}</TableHead>
                <TableHead numeric>{t('quarantine.blocklist.col.advisories')}</TableHead>
                <TableHead>{t('quarantine.blocklist.col.data_as_of')}</TableHead>
                <TableHead>{t('quarantine.blocklist.col.checked')}</TableHead>
                <TableHead>{t('quarantine.blocklist.col.next_check')}</TableHead>
                <TableHead numeric>{t('quarantine.blocklist.col.downloaded')}</TableHead>
                <TableHead numeric>{t('quarantine.blocklist.col.held')}</TableHead>
                <TableHead><span className="sr-only">{t('quarantine.blocklist.col.actions')}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ecosystems.map(ecosystem => {
                const served = ecosystem.state !== 'not_served'
                const failureNote = failure(ecosystem)
                return (
                  <Fragment key={ecosystem.ecosystem}>
                    <TableRow data-blocklist-ecosystem={ecosystem.ecosystem} className="align-top">
                      <TableCell rowHeader className="py-1.5">
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          {isEcosystemType(ecosystem.ecosystem) && <EcosystemIcon type={ecosystem.ecosystem} size={14} />}
                          {ecosystemLabel(ecosystem.ecosystem)}
                        </span>
                      </TableCell>
                      <TableCell className="py-1.5 whitespace-normal"><StateWord ecosystem={ecosystem} /></TableCell>
                      <TableCell numeric className="py-1.5">
                        {served && <TwoLine end main={number(ecosystem.advisories)} sub={t('quarantine.blocklist.entries_count', { count: ecosystem.entries })} />}
                      </TableCell>
                      <TableCell className="py-1.5 whitespace-nowrap text-foreground-2 tabular-nums">{served ? time(ecosystem.data_as_of) : ''}</TableCell>
                      <TableCell className="py-1.5 whitespace-nowrap tabular-nums">
                        {served && <TwoLine main={time(ecosystem.checked_at)} sub={ecosystem.last_full_check_at ? t('quarantine.blocklist.full_checked', { time: formatTime(ecosystem.last_full_check_at) }) : null} />}
                      </TableCell>
                      <TableCell className="py-1.5 whitespace-nowrap text-muted-foreground tabular-nums">{served ? time(ecosystem.next_check_at) : ''}</TableCell>
                      <TableCell numeric className="py-1.5">
                        {served && <TwoLine end main={formatBytes(ecosystem.bytes_total)} sub={t('quarantine.blocklist.last_run_bytes', { size: formatBytes(ecosystem.bytes_last_run) })} />}
                      </TableCell>
                      <TableCell numeric className="py-1.5">{served ? held(ecosystem) : null}</TableCell>
                      <TableCell className="w-px py-1.5 text-right whitespace-nowrap">{action(ecosystem, false)}</TableCell>
                    </TableRow>
                    {failureNote && (
                      <TableRow data-blocklist-failure-row={ecosystem.ecosystem}>
                        <TableCell colSpan={COLUMNS} className="pt-0 pb-2 whitespace-normal">{failureNote}</TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                )
              })}
            </TableBody>
          </Table>
        </TableContainer>
      </div>
    </>
  )
}
