import { Fragment, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ecosystemAction, ecosystemStateView, errorHintKey } from '@/admin/blocklist/syncStatus'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import EcosystemIcon from '@/components/EcosystemIcon'
import Icon from '@/components/Icon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { isAdminEcosystem, type BlocklistEcosystem, type BlocklistSyncRequest } from '@/lib/adminApi.types'
import { formatBytes, formatTime } from '@/lib/utils'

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
 * Each dataset ecosystem's sync state: a list on narrow screens, a dense
 * table in a named scroll region otherwise. A failing ecosystem's remedy, by
 * its error kind, sits under its row.
 */
export default function BlocklistEcosystems({ ecosystems, canSync, pending, onSync, onApplyDeletions }: BlocklistEcosystemsProps) {
  const { t, i18n } = useTranslation()
  const number = (value: number) => value.toLocaleString(i18n.language)
  const time = (value: string | null) => value ? formatTime(value) : '—'

  function stateBadge(ecosystem: BlocklistEcosystem) {
    const view = ecosystemStateView(ecosystem)
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <Badge variant={view.variant}>{t(view.labelKey, { percent: view.percent ?? 0 })}</Badge>
        {view.noteKey && <span className="max-w-[260px] whitespace-normal text-[12px] leading-4 text-[var(--muted-foreground)]">{t(view.noteKey)}</span>}
      </div>
    )
  }

  function action(ecosystem: BlocklistEcosystem, wide: boolean) {
    const kind = ecosystemAction(ecosystem)
    if (!kind || !canSync) return null
    const busy = pending !== null && pending.ecosystem === ecosystem.ecosystem && !pending.full
    const label = kind === 'download' ? t('quarantine.blocklist.download_now') : t('quarantine.blocklist.retry_now')
    return (
      <Button
        size="sm"
        variant="outline"
        className={wide ? 'min-h-[40px] w-full' : undefined}
        aria-busy={busy || undefined}
        disabled={pending !== null}
        aria-label={`${label}: ${ecosystemLabel(ecosystem.ecosystem)}`}
        onClick={() => onSync(ecosystem.ecosystem)}
      >
        <Icon name={kind === 'download' ? 'download' : 'sync'} size="sm" /> {busy ? t('quarantine.blocklist.requesting') : label}
      </Button>
    )
  }

  function heldDeletions(ecosystem: BlocklistEcosystem) {
    if (ecosystem.held_deletions <= 0) return <span className="text-[var(--muted-foreground)]">0</span>
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono tabular-nums text-[var(--warn-text)]">{number(ecosystem.held_deletions)}</span>
        {canSync && (
          <Button
            size="sm"
            variant="outline"
            disabled={pending !== null}
            aria-label={`${t('quarantine.blocklist.apply_deletions')}: ${ecosystemLabel(ecosystem.ecosystem)}`}
            onClick={() => onApplyDeletions(ecosystem)}
          >
            {t('quarantine.blocklist.apply_deletions')}
          </Button>
        )}
      </div>
    )
  }

  function failure(ecosystem: BlocklistEcosystem): ReactNode {
    const hintKey = errorHintKey(ecosystem)
    if (!hintKey) return null
    return (
      <div className="space-y-1 rounded-md border border-[var(--border)] bg-[var(--muted)] px-3 py-2" data-blocklist-failure={ecosystem.ecosystem}>
        <p className="text-[13px] leading-5 text-[var(--foreground)]">{t(hintKey, { status: ecosystem.http_status ?? '' })}</p>
        {ecosystem.last_error && <p className="break-words font-mono text-[12px] leading-5 text-[var(--muted-foreground)]">{ecosystem.last_error}</p>}
      </div>
    )
  }

  function identity(ecosystem: BlocklistEcosystem, size: number) {
    return (
      <div className="flex min-w-0 items-center gap-1.5">
        {isAdminEcosystem(ecosystem.ecosystem) && <EcosystemIcon type={ecosystem.ecosystem} size={size} />}
        <span className="text-[13px] font-[500]">{ecosystemLabel(ecosystem.ecosystem)}</span>
      </div>
    )
  }

  return (
    <>
      <ul aria-label={t('quarantine.blocklist.ecosystems_table')} data-blocklist-mobile-list className="divide-y divide-[var(--border)] sm:hidden">
        {ecosystems.map(ecosystem => (
          <li key={ecosystem.ecosystem} className="space-y-3 py-4 first:pt-0" data-blocklist-ecosystem={ecosystem.ecosystem}>
            <div className="flex min-w-0 items-start justify-between gap-3">
              <div className="shrink-0">{identity(ecosystem, 16)}</div>
              <div className="min-w-0 text-right">{stateBadge(ecosystem)}</div>
            </div>
            {ecosystem.state !== 'not_served' && (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[13px]">
                <Detail label={t('quarantine.blocklist.col.advisories')}>
                  {number(ecosystem.advisories)} · {t('quarantine.blocklist.entries_count', { count: ecosystem.entries })}
                </Detail>
                <Detail label={t('quarantine.blocklist.col.data_as_of')}>{time(ecosystem.data_as_of)}</Detail>
                <Detail label={t('quarantine.blocklist.col.checked')}>{time(ecosystem.checked_at)}</Detail>
                <Detail label={t('quarantine.blocklist.col.next_check')}>{time(ecosystem.next_check_at)}</Detail>
                <Detail label={t('quarantine.blocklist.col.downloaded')}>
                  {formatBytes(ecosystem.bytes_total)} · {t('quarantine.blocklist.last_run_bytes', { size: formatBytes(ecosystem.bytes_last_run) })}
                </Detail>
                <Detail label={t('quarantine.blocklist.col.held')}>{heldDeletions(ecosystem)}</Detail>
              </dl>
            )}
            {failure(ecosystem)}
            {action(ecosystem, true)}
          </li>
        ))}
      </ul>
      <div className="hidden sm:block">
        <TableContainer label={t('quarantine.blocklist.ecosystems_table')} minWidth={1040}>
          <div className="rounded-md border" style={{ borderColor: 'var(--border)' }}>
            <Table className="w-full" style={{ borderCollapse: 'collapse' }}>
              <TableHeader style={{ background: 'var(--muted)' }}>
                <TableRow>
                  <TableHead className="px-3 py-2.5 text-left">{t('quarantine.col.ecosystem')}</TableHead>
                  <TableHead className="px-3 py-2.5 text-left">{t('quarantine.blocklist.col.state')}</TableHead>
                  <TableHead className="px-3 py-2.5 text-left">{t('quarantine.blocklist.col.advisories')}</TableHead>
                  <TableHead className="px-3 py-2.5 text-left">{t('quarantine.blocklist.col.data_as_of')}</TableHead>
                  <TableHead className="px-3 py-2.5 text-left">{t('quarantine.blocklist.col.checked')}</TableHead>
                  <TableHead className="px-3 py-2.5 text-left">{t('quarantine.blocklist.col.next_check')}</TableHead>
                  <TableHead className="px-3 py-2.5 text-left">{t('quarantine.blocklist.col.downloaded')}</TableHead>
                  <TableHead className="px-3 py-2.5 text-left">{t('quarantine.blocklist.col.held')}</TableHead>
                  <TableHead className="px-3 py-2.5 text-left"><span className="sr-only">{t('quarantine.blocklist.col.actions')}</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ecosystems.map(ecosystem => {
                  const served = ecosystem.state !== 'not_served'
                  const failureNote = failure(ecosystem)
                  return (
                    <Fragment key={ecosystem.ecosystem}>
                      <TableRow data-blocklist-ecosystem={ecosystem.ecosystem} style={{ borderTop: '1px solid var(--border)' }}>
                        <TableCell rowHeader className="px-3 py-2 align-top">{identity(ecosystem, 14)}</TableCell>
                        <TableCell className="px-3 py-2 align-top">{stateBadge(ecosystem)}</TableCell>
                        <TableCell className="px-3 py-2 align-top">
                          {served && (
                            <div className="flex flex-col gap-0.5">
                              <span className="font-mono text-[13px] tabular-nums">{number(ecosystem.advisories)}</span>
                              <span className="text-[12px] text-[var(--muted-foreground)]">{t('quarantine.blocklist.entries_count', { count: ecosystem.entries })}</span>
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="px-3 py-2 align-top"><span className="font-mono text-[12px]">{served ? time(ecosystem.data_as_of) : ''}</span></TableCell>
                        <TableCell className="px-3 py-2 align-top">
                          {served && (
                            <div className="flex flex-col gap-0.5">
                              <span className="font-mono text-[12px]">{time(ecosystem.checked_at)}</span>
                              {ecosystem.last_full_check_at && (
                                <span className="text-[12px] text-[var(--muted-foreground)]">{t('quarantine.blocklist.full_checked', { time: formatTime(ecosystem.last_full_check_at) })}</span>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="px-3 py-2 align-top"><span className="font-mono text-[12px] text-[var(--muted-foreground)]">{served ? time(ecosystem.next_check_at) : ''}</span></TableCell>
                        <TableCell className="px-3 py-2 align-top">
                          {served && (
                            <div className="flex flex-col gap-0.5">
                              <span className="font-mono text-[12px] tabular-nums">{formatBytes(ecosystem.bytes_total)}</span>
                              <span className="text-[12px] text-[var(--muted-foreground)]">{t('quarantine.blocklist.last_run_bytes', { size: formatBytes(ecosystem.bytes_last_run) })}</span>
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="px-3 py-2 align-top text-[13px]">{served ? heldDeletions(ecosystem) : null}</TableCell>
                        <TableCell className="px-3 py-2 align-top">{action(ecosystem, false)}</TableCell>
                      </TableRow>
                      {failureNote && (
                        <TableRow data-blocklist-failure-row={ecosystem.ecosystem}>
                          <TableCell colSpan={COLUMNS} className="px-3 pb-3 pt-0">{failureNote}</TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        </TableContainer>
      </div>
    </>
  )
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] font-[600] text-[var(--muted-foreground)]">{label}</dt>
      <dd className="mt-0.5 break-words font-mono text-[12px] tabular-nums text-[var(--foreground)]">{children}</dd>
    </div>
  )
}
