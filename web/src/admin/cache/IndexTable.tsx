import { useTranslation } from 'react-i18next'

import { EcosystemName } from '@/admin/components/PackageCell'
import { useListLocale } from '@/admin/components/useListLocale'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { CacheIndexEntry } from '@/lib/adminApi.types'
import { formatBytes, formatCount } from '@/lib/numberFormat'
import { formatTime } from '@/lib/utils'

import { IndexFreshness } from './IndexParts'
import './cache.css'

interface IndexTableProps {
  items: readonly CacheIndexEntry[]
  canWrite: boolean
  /** The row whose manual revalidation is in flight (its button reads 加载中). */
  refreshingId: number | undefined
  refreshPending: boolean
  onOpen: (item: CacheIndexEntry) => void
  onRefresh: (item: CacheIndexEntry, name: string) => void
}

/**
 * The cached indexes: package (sans, opens the detail), ecosystem, freshness
 * as a mark and word, hits and size right-aligned tabular, expiry muted, then
 * 详情 and 刷新. The index key stays in the detail dialog.
 */
export default function IndexTable({ items, canWrite, refreshingId, refreshPending, onOpen, onRefresh }: IndexTableProps) {
  const { t } = useTranslation()
  const locale = useListLocale()
  return (
    <TableContainer label={t('cacheIndexes.tableLabel')} minWidth={760} className="admin-scroll-region">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t('cacheIndexes.packageName')}</TableHead>
            <TableHead scope="col">{t('cacheIndexes.ecosystem')}</TableHead>
            <TableHead scope="col">{t('cacheIndexes.status')}</TableHead>
            <TableHead scope="col" numeric>{t('cacheIndexes.hitCount')}</TableHead>
            <TableHead scope="col" numeric>{t('cacheIndexes.size')}</TableHead>
            <TableHead scope="col">{t('cacheIndexes.expiresAt')}</TableHead>
            <TableHead scope="col"><span className="sr-only">{t('cacheIndexes.actions')}</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map(item => {
            const name = item.package_name || item.key
            return (
              <TableRow key={item.id} data-index-row={item.id}>
                <TableCell rowHeader className="max-w-72">
                  <button type="button" className={item.package_name ? 'cw-name-button' : 'cw-name-button font-mono text-[12px]'} title={name} onClick={() => onOpen(item)}>
                    <span>{name}</span>
                  </button>
                </TableCell>
                <TableCell><EcosystemName ecosystem={item.adapter_type} /></TableCell>
                <TableCell><IndexFreshness status={item.status} /></TableCell>
                <TableCell numeric>{formatCount(item.hit_count, locale)}</TableCell>
                <TableCell numeric>{formatBytes(item.size, locale)}</TableCell>
                <TableCell className="cw-time">{formatTime(item.expires_at)}</TableCell>
                <TableCell>
                  <div className="cw-actions">
                    <Button variant="ghost" size="xs" onClick={() => onOpen(item)}>{t('cacheIndexes.details')}</Button>
                    {canWrite && (
                      <Button
                        variant="outline"
                        size="xs"
                        aria-label={t('cacheIndexes.refreshNamed', { name })}
                        disabled={refreshPending || item.refresh_supported === false}
                        onClick={() => onRefresh(item, name)}
                      >
                        {t(refreshPending && refreshingId === item.id ? 'loading' : 'cacheIndexes.refresh')}
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableContainer>
  )
}
