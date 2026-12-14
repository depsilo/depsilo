import type { UseQueryResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { EcosystemName } from '@/admin/components/PackageCell'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import RankBar from '@/admin/components/RankBar'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { useListLocale } from '@/admin/components/useListLocale'
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'
import { lruThresholdInForce } from '@/lib/dashboardOverview'
import { buildCompositionRows } from '@/lib/overviewBreakdowns'
import { cacheCapacityTone } from '@/lib/overviewThresholds'
import { formatBytes, formatPercent } from '@/lib/numberFormat'

import './cache.css'

type DistributionQuery = UseQueryResult<Awaited<ReturnType<typeof adminApi.getCacheDistribution>>>

/** An accessible value text reads plain spaces, not the figures' no-break spaces. */
const plain = (text: string) => text.replaceAll('\u00a0', ' ')

/**
 * 存储概览: the cache against its quota in the Overview's words and numbers
 * (缓存占用 as a percentage, the LRU cleanup threshold as the meter's tick,
 * warning only above threshold + margin), then 缓存构成 by ecosystem with
 * the Overview's neutral rank bars and its 其余 N 类 aggregate.
 */
export default function StoragePanel({ query }: { query: DistributionQuery }) {
  const { t } = useTranslation()
  const locale = useListLocale()
  const response = query.data
  const distribution = response?.data
  const error = getApiError(query.error)

  let body
  if (query.isPending) body = <PanelLoading rows={6} density="compact" />
  else if (query.isError && !response) {
    body = <PanelError message={error.status === 403 ? t('common.permissionDenied') : error.message} onRetry={() => { void query.refetch() }} />
  } else if (distribution) {
    const quota = distribution.max_size
    const ratio = quota > 0 ? distribution.total_size / quota : null
    const lru = lruThresholdInForce(distribution.lru_threshold_percent)
    const tone = ratio === null ? null : cacheCapacityTone(ratio * 100, distribution.lru_threshold_percent)
    const rows = buildCompositionRows(distribution.by_type, locale)
    const bars = rows.some(row => row.rank !== null)
    const used = formatBytes(distribution.total_size, locale)
    body = (
      <>
        {query.isRefetchError && <div className="px-3 pt-2"><StaleDataNotice onRefresh={() => query.refetch()} /></div>}
        <div className="cw-capacity" data-cache-capacity>
          <div className="cw-capacity-figure">
            <span className="cw-capacity-value">{used}</span>
            {quota > 0 && <span className="cw-capacity-of">/ {formatBytes(quota, locale)}</span>}
            {ratio !== null && <span className="cw-capacity-percent" data-tone={tone ?? undefined}>{formatPercent(ratio, 0)}</span>}
          </div>
          {ratio !== null && (
            <>
              <Meter className="w-full" value={distribution.total_size} max={quota} aria-label={t('cache.storageOverview')} aria-valuetext={plain(`${formatBytes(distribution.total_size)} / ${formatBytes(quota)}`)}>
                <MeterTrack tick={lru / 100}><MeterIndicator tone={tone ?? 'neutral'} /></MeterTrack>
              </Meter>
              <div className="cw-capacity-legend">
                <span>{t('overview.cacheUsageLabel')}</span>
                <span>{t('cache.lruThreshold', { percent: lru })}</span>
              </div>
            </>
          )}
          {ratio === null && <p className="cw-capacity-legend">{t('overview.noQuotaShort')}</p>}
        </div>
        {rows.length === 0 ? (
          <PanelEmpty className="shadow-[inset_0_1px_0_var(--divider)]" icon="storage" title={t('overview.storageEmpty')} />
        ) : (
          <Table density="compact" aria-label={t('overview.colComposition')} data-cache-share className="shadow-[inset_0_1px_0_var(--divider)]">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('overview.colComposition')}</TableHead>
                <TableHead scope="col" numeric colSpan={bars ? 2 : 1}>{t('overview.colUsed')}</TableHead>
                <TableHead scope="col" numeric>{t('overview.colObjects')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(row => (
                <TableRow key={row.key} data-ecosystem={row.type ?? undefined}>
                  <TableCell rowHeader>
                    {row.type ? <EcosystemName ecosystem={row.type} /> : <span className="text-muted-foreground">{row.aggregate ? t(row.aggregate.key, row.aggregate.params) : ''}</span>}
                  </TableCell>
                  <TableCell numeric className="font-medium text-foreground">{row.used}</TableCell>
                  {bars && (
                    <TableCell className="w-[28%]">
                      {row.rank !== null && <RankBar ratio={row.rank} />}
                    </TableCell>
                  )}
                  <TableCell numeric>{row.objects}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </>
    )
  }

  return (
    <AdminPanel
      title={t('cache.storageOverview')}
      chip={thresholdChip(distribution, t)}
      flush
      data-cache-storage
    >
      {body}
    </AdminPanel>
  )
}

/** A warning chip only while the cache is past its attention level (the Overview's cache item). */
function thresholdChip(distribution: { total_size: number; max_size: number; lru_threshold_percent: number } | undefined, t: (key: string) => string) {
  if (!distribution || distribution.max_size <= 0) return undefined
  const level = cacheCapacityTone((distribution.total_size / distribution.max_size) * 100, distribution.lru_threshold_percent)
  return level ? <PanelChip tone="warning">{t('cache.aboveThreshold')}</PanelChip> : undefined
}
