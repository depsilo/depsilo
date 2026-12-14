import { useTranslation } from 'react-i18next'

import { KeyValueList, type KeyValueItem } from '@/admin/components/KeyValueList'
import { useListLocale } from '@/admin/components/useListLocale'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import type { CacheEntry } from '@/lib/adminApi.types'
import { formatBytes, formatCount } from '@/lib/numberFormat'
import { formatTime } from '@/lib/utils'

/**
 * One cached object in a 480px sheet: the facts as label/value pairs, mono
 * only for the cache key, storage path, digest, validator and media type.
 */
export default function EntrySheet({ entry, onClose }: { entry: CacheEntry | null; onClose: () => void }) {
  const { t } = useTranslation()
  const locale = useListLocale()
  const name = entry ? entry.package_name || entry.key.split('/').pop() || entry.key : ''
  const items: KeyValueItem[] = entry ? [
    { label: t('logs.cacheKey'), value: entry.key, mono: true, rowProps: { 'data-kv': 'key' } },
    { label: t('cacheIndexes.ecosystem'), value: entry.adapter_type ? ecosystemLabel(entry.adapter_type) : '—' },
    { label: t('cache.detail.kind'), value: entry.cache_kind ? t(entry.cache_kind === 'metadata' ? 'cache.metadata' : 'cache.artifact') : '—' },
    { label: t('cache.size'), value: formatBytes(entry.size || 0, locale) },
    { label: t('cache.hitCount'), value: formatCount(entry.hit_count || 0, locale) },
    { label: t('cache.freshness'), value: entry.expires_at ? t('cache.revalidatesAfter', { time: formatTime(entry.expires_at) }) : t('cache.neverExpires') },
    { label: t('cache.lastAccessed'), value: formatTime(entry.last_accessed) },
    ...(entry.created_at ? [{ label: t('cache.detail.created'), value: formatTime(entry.created_at) }] : []),
    ...(entry.content_type ? [{ label: t('cache.detail.contentType'), value: entry.content_type, mono: true }] : []),
    ...(entry.content_sha256 ? [{ label: 'SHA-256', value: entry.content_sha256, mono: true }] : []),
    ...(entry.etag ? [{ label: 'ETag', value: entry.etag, mono: true }] : []),
    ...(entry.storage_path ? [{ label: t('setup.storage_path'), value: entry.storage_path, mono: true }] : []),
  ] : []
  return (
    <Sheet open={entry !== null} onOpenChange={(open) => { if (!open) onClose() }} modal>
      <SheetContent side="right" className="w-[min(480px,100vw)] gap-0" finalFocus>
        <SheetHeader>
          <p className="text-[12px] leading-[18px] font-medium text-muted-foreground">{t('cache.detail.title')}</p>
          <SheetTitle className="text-[16px] leading-6 font-semibold break-words text-foreground">{name}</SheetTitle>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2" data-cache-entry-detail>
          <KeyValueList layout="pairs" labelWidth="narrow" items={items} />
        </div>
      </SheetContent>
    </Sheet>
  )
}
