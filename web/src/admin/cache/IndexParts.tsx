import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { KeyValueList } from '@/admin/components/KeyValueList'
import { MarkWord } from '@/admin/components/MarkWord'
import { EcosystemName } from '@/admin/components/PackageCell'
import { PanelEmpty } from '@/admin/components/PanelState'
import { useListLocale } from '@/admin/components/useListLocale'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import type { CacheIndexEntry, CacheIndexStatus, CacheIndexSummary } from '@/lib/adminApi.types'
import { formatCount } from '@/lib/numberFormat'
import { formatTime } from '@/lib/utils'

import './cache.css'

/**
 * Freshness as a mark and its word. A stale index is routine: it is
 * revalidated on the next request and does not mean a download failed, so it
 * wears the quiet hollow mark, never the warning colour.
 */
export function IndexFreshness({ status }: { status: CacheIndexStatus }) {
  const { t } = useTranslation()
  return (
    <MarkWord kind={status === 'fresh' ? 'ok' : 'standby'}>
      {t(status === 'fresh' ? 'cacheIndexes.statusFresh' : 'cacheIndexes.statusStale')}
    </MarkWord>
  )
}

/**
 * 索引概览: one cell per ecosystem (indexes, stale count), over every cached
 * index whatever the list's filters; a compact empty state when nothing is
 * cached (the page shows it only while filters hide the list's own).
 */
export function IndexSummaryPanel({ summary }: { summary: readonly CacheIndexSummary[] }) {
  const { t } = useTranslation()
  const locale = useListLocale()
  const total = summary.reduce((sum, item) => sum + item.total, 0)
  return (
    <AdminPanel
      title={t('cacheIndexes.summaryTitle')}
      chip={<PanelChip>{formatCount(total, locale)}</PanelChip>}
      flush
      data-index-summary
    >
      {summary.length === 0 ? <PanelEmpty icon="inventory_2" title={t('cacheIndexes.emptyUnfilteredTitle')} /> : <div className="cw-cells">
        {summary.map(item => (
          <div key={item.adapter_type} className="cw-cell" data-index-summary-ecosystem={item.adapter_type}>
            <span className="text-[12px] leading-[18px] font-medium text-foreground-2"><EcosystemName ecosystem={item.adapter_type} /></span>
            <span className="cw-cell-value">{formatCount(item.total, locale)}</span>
            <span className="cw-cell-sub" title={item.last_updated ? `${t('cacheIndexes.lastUpdated')} ${formatTime(item.last_updated)}` : undefined}>
              {t('cacheIndexes.staleCount', { count: item.stale })}
            </span>
          </div>
        ))}
      </div>}
      {summary.length > 0 && <p className="cw-note">{t('cacheIndexes.freshnessHint')}</p>}
    </AdminPanel>
  )
}

/** The detail of one cached index: the facts as label/value pairs, mono only for the key and validators. */
export function IndexDetailDialog({ item, onClose }: { item: CacheIndexEntry | null; onClose: () => void }) {
  const { t } = useTranslation()
  const locale = useListLocale()
  return (
    <Dialog open={item !== null} onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogTitle className="pr-10">{item?.package_name || t('cacheIndexes.details')}</DialogTitle>
        {item && (
          <>
            <KeyValueList
              layout="pairs"
              items={[
                { label: t('cacheIndexes.key'), value: item.key, mono: true },
                { label: t('cacheIndexes.ecosystem'), value: ecosystemLabel(item.adapter_type) },
                { label: t('cacheIndexes.status'), value: <IndexFreshness status={item.status} /> },
                { label: t('cacheIndexes.hitCount'), value: formatCount(item.hit_count, locale) },
                { label: 'ETag', value: item.etag || t('cacheIndexes.noValidator'), mono: Boolean(item.etag) },
                { label: 'Last-Modified', value: item.last_modified || t('cacheIndexes.noValidator') },
                { label: t('cacheIndexes.lastAccessed'), value: formatTime(item.last_accessed) },
                { label: t('cacheIndexes.expiresAt'), value: formatTime(item.expires_at) },
                { label: t('cacheIndexes.updatedAt'), value: formatTime(item.updated_at) },
              ]}
            />
            {item.refresh_supported === false && <p className="text-[13px] leading-5 text-muted-foreground">{t('cacheIndexes.refreshUnsupported')}</p>}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
