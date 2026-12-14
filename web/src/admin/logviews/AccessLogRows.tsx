import { useTranslation } from 'react-i18next'

import { TableRow, TableCell } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import Icon from '@/components/Icon'
import { MarkWord } from '@/admin/components/MarkWord'
import { PackageName } from '@/admin/components/PackageCell'
import { HttpStatus } from '@/admin/pages/logsWorkspace'
import { accessOutcome, isSlow } from '@/admin/pages/logsOutcome'
import { formatTime } from '@/lib/utils'
import { formatBytes, formatLatency } from '@/lib/numberFormat'
import type { AccessLog } from '@/lib/adminApi.types'

interface RowProps {
  row: AccessLog
  locale: string
  onOpen: () => void
}

/** The cache hint of a row's outcome (title and screen-reader text). */
function useCacheHint(row: AccessLog): string {
  const { t } = useTranslation()
  return t(row.cache_result === 'hit' ? 'logs.hitHint' : row.cache_result === 'miss' ? 'logs.missHint' : 'logs.unknownHint')
}

/** The row's outcome as the Overview words it: status first, then the cache result. */
function Outcome({ row }: { row: AccessLog }) {
  const { t } = useTranslation()
  const outcome = accessOutcome(row)
  const hint = useCacheHint(row)
  return (
    <MarkWord kind={outcome.kind} title={hint}>
      {t(outcome.word)}
      <span className="sr-only">{hint}</span>
    </MarkWord>
  )
}

function DetailButton({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation()
  return (
    <Tooltip>
      <TooltipTrigger render={
        <Button onClick={onOpen} variant="ghost" size="icon-xs" data-icon-button aria-label={t('logs.viewDetails')} />
      }>
        <Icon name="chevron_right" size="sm" />
      </TooltipTrigger>
      <TooltipContent>{t('logs.viewDetails')}</TooltipContent>
    </Tooltip>
  )
}

/** One access log in the desktop table (sm and up). */
export function AccessLogRow({ row, locale, onOpen }: RowProps) {
  const { t } = useTranslation()
  // A hit never reached an Upstream: the column stays a dash, as in the specimen.
  const upstream = row.cache_result !== 'hit' ? row.upstream : ''
  return (
    <TableRow data-log-id={row.id}>
      <TableCell rowHeader className="lw-time">
        <time dateTime={row.created_at} title={row.created_at}>{formatTime(row.created_at)}</time>
      </TableCell>
      <TableCell><Outcome row={row} /></TableCell>
      <TableCell className="max-w-[360px]"><PackageName ecosystem={row.adapter_type} name={row.package_name} /></TableCell>
      <TableCell className="max-w-[200px]">{row.version ? <span className="lw-mono lw-truncate" title={row.version}>{row.version}</span> : <span className="lw-ph">—</span>}</TableCell>
      <TableCell className="max-w-[160px]">{upstream ? <span className="lw-truncate" title={upstream}>{upstream}</span> : <span className="lw-ph">—</span>}</TableCell>
      <TableCell numeric><span className={isSlow(row.latency_ms) ? 'lw-slow' : undefined}>{formatLatency(row.latency_ms, locale)}</span></TableCell>
      <TableCell numeric>{formatBytes(row.bytes_sent, locale)}</TableCell>
      <TableCell numeric><HttpStatus code={row.status_code} blockedTitle={t('quarantine.action.blocked')} failedTitle={t('logs.statusFailed')} /></TableCell>
      <TableCell className="lw-ip">{row.client_ip ? <span className="lw-mono">{row.client_ip}</span> : <span className="lw-ph">—</span>}</TableCell>
      <TableCell className="lw-act"><DetailButton onOpen={onOpen} /></TableCell>
    </TableRow>
  )
}

/**
 * One access log as a phone row (below sm): the package and its outcome,
 * then time · latency · size · status in muted tabular figures, and the
 * chevron that opens the detail sheet.
 */
export function AccessLogPhoneRow({ row, locale, onOpen }: RowProps) {
  return (
    <li className="lw-prow" data-log-id={row.id}>
      <div className="lw-prow-main">
        <div className="lw-row-head">
          <PackageName ecosystem={row.adapter_type} name={row.package_name} />
          <Outcome row={row} />
        </div>
        <p className="lw-row-facts">
          <time dateTime={row.created_at} title={row.created_at}>{formatTime(row.created_at)}</time>
          <span className={isSlow(row.latency_ms) ? 'lw-slow' : undefined}>{formatLatency(row.latency_ms, locale)}</span>
          <span>{formatBytes(row.bytes_sent, locale)}</span>
          {row.status_code > 0 && <span>HTTP {row.status_code}</span>}
        </p>
      </div>
      <DetailButton onOpen={onOpen} />
    </li>
  )
}
