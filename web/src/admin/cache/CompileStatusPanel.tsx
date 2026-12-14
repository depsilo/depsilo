import type { UseQueryResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter'
import type { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'
import { formatBytes } from '@/lib/utils'

import './cache.css'

export type CompileStatusQuery = UseQueryResult<Awaited<ReturnType<typeof adminApi.getCompileCacheStatus>>>

/**
 * 服务状态: the enabled chip, the four figures in a row divided by rules,
 * then the capacity meter with its sans tabular legend. A disabled service
 * shows how to enable it instead of figures.
 */
export default function CompileStatusPanel({ query, numberFormatter }: { query: CompileStatusQuery; numberFormatter: Intl.NumberFormat }) {
  const { t } = useTranslation()
  const response = query.data
  const status = response?.data
  const error = getApiError(query.error)

  let body
  if (query.isPending) body = <PanelLoading rows={3} />
  else if (query.isError && !response) {
    body = <PanelError message={error.status === 403 ? t('common.permissionDenied') : t('compileCache.statusLoadError')} onRetry={() => { void query.refetch() }} />
  } else if (status) {
    const stats = status.enabled ? status.stats : null
    body = (
      <>
        {response && query.isRefetchError && (
          <div className="px-3 pt-2">
            <StaleDataNotice message={t('compileCache.statusStale')} refreshing={query.isFetching} onRefresh={() => query.refetch()} />
          </div>
        )}
        {stats ? (
          <>
            <div className="cw-metrics-frame">
              <div className="cw-metrics" data-compile-cache-metrics>
                <Figure label={t('compileCache.capacityUsed')} value={formatBytes(stats.size_bytes)} unit />
                <Figure label={t('compileCache.entries')} value={numberFormatter.format(stats.entries)} of={numberFormatter.format(stats.max_entries)} />
                <Figure label={t('compileCache.hits')} value={numberFormatter.format(stats.hits)} />
                <Figure label={t('compileCache.namespaces')} value={numberFormatter.format(stats.namespace_count)} />
              </div>
            </div>
            <div className="cw-capacity shadow-[inset_0_1px_0_var(--divider)]">
              <div className="cw-capacity-legend">
                <span className="font-medium text-foreground-2">{t('compileCache.capacity')}</span>
                <span>{formatBytes(stats.size_bytes)}{stats.max_bytes > 0 && ` / ${formatBytes(stats.max_bytes)}`}</span>
              </div>
              {stats.max_bytes > 0 && (
                <Meter
                  aria-label={t('compileCache.capacity')}
                  value={stats.size_bytes}
                  max={stats.max_bytes}
                  aria-valuetext={`${formatBytes(stats.size_bytes)} / ${formatBytes(stats.max_bytes)}`}
                >
                  <MeterTrack><MeterIndicator /></MeterTrack>
                </Meter>
              )}
            </div>
          </>
        ) : (
          <div className="p-3">
            <Notice tone="warning" title={t('compileCache.disabledTitle')}>
              <p>{t('compileCache.disabledHint')}</p>
              <pre className="cw-code mt-2 font-mono">[compile_cache]{'\n'}enabled = true</pre>
            </Notice>
          </div>
        )}
      </>
    )
  }

  return (
    <AdminPanel
      title={t('compileCache.statusTitle')}
      chip={status ? (
        <PanelChip tone={status.enabled ? 'ok' : 'warning'}>{t(status.enabled ? 'compileCache.enabled' : 'compileCache.disabled')}</PanelChip>
      ) : undefined}
      flush
      data-compile-cache-status
    >
      {body}
    </AdminPanel>
  )
}

/**
 * One figure of the metric row, in the Overview KPI tile's anatomy: 24/32 600
 * tabular value, a 13/20 muted unit (sizes) and an optional quiet "/ max"
 * line, so a long quota never runs into the next cell.
 */
function Figure({ label, value, unit = false, of }: { label: string; value: string; unit?: boolean; of?: string }) {
  const [number, suffix] = unit ? value.split(' ') : [value, undefined]
  return (
    <div className="cw-figure" data-metric-label={label}>
      <span className="cw-figure-label">{label}</span>
      <span className="cw-figure-value" data-metric-value title={of ? `${value} / ${of}` : value}>
        <span>{number}</span>
        {suffix && <> <span className="cw-figure-unit">{suffix}</span></>}
        {of && <> <span className="cw-figure-of">/ {of}</span></>}
      </span>
    </div>
  )
}
