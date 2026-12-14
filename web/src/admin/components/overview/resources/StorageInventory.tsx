import { useTranslation } from 'react-i18next'

import { Skeleton } from '@/components/ui/skeleton'
import { PLACEHOLDER } from '@/lib/numberFormat'
import type { StorageInventory as InventoryModel } from '@/lib/overviewResources'

/**
 * R-MOD-34: 包 and 对象 on one muted 24px line under the composition table
 * (`包 21,877 · 对象 184,203`), starting at the table's text edge. Two
 * spread pairs lined up with no table column; 包 is not a total of 占用,
 * so it does not sit under it. A muted dash (with the reason for screen
 * readers) while the inventory is unknown, a skeleton while the first runtime
 * read is pending, and 缓存库存与资源统计暂不可用 when it failed.
 */
export default function StorageInventory({ inventory, pending, failed }: {
  inventory: InventoryModel | null
  pending: boolean
  failed: boolean
}) {
  const { t } = useTranslation()
  if (!inventory && failed) return <p className="rs-stor-note" role="status">{t('overview.resourcesUnavailable')}</p>
  if (!inventory && pending) return <div className="rs-inv" aria-hidden="true"><Skeleton className="rs-skeleton-bar" /><Skeleton className="rs-skeleton-bar" /></div>
  if (!inventory) return null

  const value = (figure: string) => (figure === PLACEHOLDER ? (
    <span data-empty="">
      <span aria-hidden="true">{PLACEHOLDER}</span>
      <span className="sr-only">{t('overview.cacheInventoryUnavailable')}</span>
    </span>
  ) : figure)

  return (
    <dl className="rs-inv" data-cache-inventory="">
      <div className="rs-inv-i">
        <dt>{t('overview.packagesLabel')}</dt>
        <dd>{value(inventory.packages)}</dd>
      </div>
      <span className="rs-inv-sep" aria-hidden="true">·</span>
      <div className="rs-inv-i">
        <dt>{t('overview.objectsLabel')}</dt>
        <dd>{value(inventory.objects)}</dd>
      </div>
    </dl>
  )
}
