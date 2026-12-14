import { useTranslation } from 'react-i18next'

import { EcosystemName } from '@/admin/components/PackageCell'
import RowIconAction from '@/admin/components/RowIconAction'
import { useListLocale } from '@/admin/components/useListLocale'
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { CacheEntry } from '@/lib/adminApi.types'
import { formatBytes, formatCount } from '@/lib/numberFormat'
import { formatTime } from '@/lib/utils'

import './cache.css'

// Object type and freshness drop out when the list is narrower than 960px (a
// laptop's main column); the detail sheet still shows both, and the row
// actions stay on screen without scrolling the table sideways.
const narrowHidden = '@max-[960px]/table:hidden'

interface EntryTableProps {
  items: readonly CacheEntry[]
  canWrite: boolean
  onOpen: (entry: CacheEntry) => void
  onPurge: (entry: CacheEntry) => void
  onDelete: (entry: CacheEntry) => void
}

/**
 * Cached objects, one 32px line each: the package (sans 500, opens the detail
 * sheet that holds the cache key), the ecosystem, the object type, size and hits right-aligned
 * tabular, freshness and last access muted, then purge and delete.
 */
export default function EntryTable({ items, canWrite, onOpen, onPurge, onDelete }: EntryTableProps) {
  const { t } = useTranslation()
  const locale = useListLocale()
  return (
    <TableContainer label={t('cache.table')} minWidth={640} className="admin-scroll-region">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t('cache.object')}</TableHead>
            <TableHead scope="col">{t('cacheIndexes.ecosystem')}</TableHead>
            <TableHead scope="col" className={narrowHidden}>{t('cache.detail.kind')}</TableHead>
            <TableHead scope="col" numeric>{t('cache.size')}</TableHead>
            <TableHead scope="col" numeric>{t('cache.hitCount')}</TableHead>
            <TableHead scope="col" className={narrowHidden}>{t('cache.freshness')}</TableHead>
            <TableHead scope="col">{t('cache.lastAccessed')}</TableHead>
            <TableHead scope="col"><span className="sr-only">{t('actions')}</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map(row => {
            const name = row.package_name || row.key.split('/').pop() || row.key
            return (
              <TableRow key={row.id} data-cache-entry={row.id}>
                <TableCell rowHeader className="max-w-80">
                  <button type="button" className="cw-name-button" title={name} onClick={() => onOpen(row)}><span>{name}</span></button>
                </TableCell>
                <TableCell>{row.adapter_type ? <EcosystemName ecosystem={row.adapter_type} /> : null}</TableCell>
                <TableCell className={`text-foreground-2 ${narrowHidden}`}>{row.cache_kind ? t(row.cache_kind === 'metadata' ? 'cache.metadata' : 'cache.artifact') : '—'}</TableCell>
                <TableCell numeric className="text-foreground">{formatBytes(row.size || 0, locale)}</TableCell>
                <TableCell numeric>{formatCount(row.hit_count || 0, locale)}</TableCell>
                {/* A null expiry is an object that never expires: only cleanup or a purge removes it. */}
                <TableCell className={`text-muted-foreground ${narrowHidden}`}>{row.expires_at ? t('cache.revalidatesAfter', { time: formatTime(row.expires_at) }) : t('cache.neverExpires')}</TableCell>
                <TableCell className="cw-time">{formatTime(row.last_accessed)}</TableCell>
                <TableCell>
                  {canWrite && (
                    <div className="cw-actions">
                      {row.package_name && <RowIconAction danger icon="cached" label={t('cache.purgeNamed', { package: row.package_name })} onClick={() => onPurge(row)} />}
                      <RowIconAction danger icon="delete" label={t('cache.deleteNamed', { key: row.key })} onClick={() => onDelete(row)} />
                    </div>
                  )}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableContainer>
  )
}
