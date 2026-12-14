import { useTranslation } from 'react-i18next'

import { dangerOnHover } from '@/admin/components/RowIconAction'
import { useListLocale } from '@/admin/components/useListLocale'
import Icon from '@/components/Icon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { Snapshot } from '@/lib/adminApi.types'
import { formatBytes, formatCount } from '@/lib/numberFormat'
import { formatTime } from '@/lib/utils'

import './cache.css'

interface SnapshotTableProps {
  snapshots: readonly Snapshot[]
  activeId: number
  canWrite: boolean
  activatePending: boolean
  onActivate: (snapshot: Snapshot) => void
  onDeactivate: () => void
  onExport: (snapshot: Snapshot) => void
  onDelete: (snapshot: Snapshot) => void
}

/** Saved snapshots: name (sans 500, 已启用 chip, note), artifacts and size right-aligned, the date muted, then the actions. */
export default function SnapshotTable({ snapshots, activeId, canWrite, activatePending, onActivate, onDeactivate, onExport, onDelete }: SnapshotTableProps) {
  const { t } = useTranslation()
  const locale = useListLocale()
  return (
    <TableContainer label={t('snapshot.table')} minWidth={760}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t('snapshot.name')}</TableHead>
            <TableHead scope="col" numeric>{t('snapshot.artifacts')}</TableHead>
            <TableHead scope="col" numeric>{t('snapshot.size')}</TableHead>
            <TableHead scope="col">{t('snapshot.createdAt')}</TableHead>
            <TableHead scope="col"><span className="sr-only">{t('snapshot.actions')}</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {snapshots.map(snapshot => (
            <TableRow key={snapshot.id} data-snapshot-row={snapshot.id}>
              <TableCell rowHeader className="max-w-96">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 truncate font-medium text-foreground">{snapshot.name}</span>
                  {snapshot.id === activeId && <Badge variant="success">{t('snapshot.active')}</Badge>}
                </div>
                {snapshot.note && <p className="cw-sub truncate">{snapshot.note}</p>}
              </TableCell>
              <TableCell numeric>{formatCount(snapshot.artifact_count, locale)}</TableCell>
              <TableCell numeric>{formatBytes(snapshot.total_bytes, locale)}</TableCell>
              <TableCell className="cw-time" title={new Date(snapshot.created_at).toLocaleString(locale)}>{formatTime(snapshot.created_at)}</TableCell>
              <TableCell>
                <div className="cw-actions">
                  {canWrite && (snapshot.id === activeId ? (
                    <Button variant="outline" size="xs" onClick={onDeactivate} disabled={activatePending}>{t('snapshot.deactivate')}</Button>
                  ) : (
                    <Button variant="outline" size="xs" onClick={() => onActivate(snapshot)} disabled={activatePending}>{t('snapshot.activate')}</Button>
                  ))}
                  <Button variant="ghost" size="xs" onClick={() => onExport(snapshot)}>
                    <Icon name="download" size="sm" />
                    {t('snapshot.export')}
                  </Button>
                  {canWrite && (
                    <Button variant="ghost" size="xs" className={dangerOnHover} onClick={() => onDelete(snapshot)}>
                      <Icon name="delete" size="sm" />
                      {t('delete')}
                    </Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  )
}
