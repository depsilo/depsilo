import type { ReactNode } from 'react'
import { useMemo } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import EcosystemIcon from '@/components/EcosystemIcon'
import { getAdminRouteHref } from '@/admin/routes'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { MarkWord } from '@/admin/components/MarkWord'
import { useListLocale } from '@/admin/components/useListLocale'
import { isSlow, updateOutcome } from '@/admin/pages/logsOutcome'
import { cn, formatTime as formatClock } from '@/lib/utils'
import { formatLatency } from '@/lib/numberFormat'
import type { AdminUpstreamUpdateEvent, UpstreamUpdateResult } from '@/lib/adminApi.types'
import { isEcosystemType } from '@/lib/ecosystemTypes'

type Event = AdminUpstreamUpdateEvent

/**
 * The metadata refresh records' cells (table and phone rows): the outcome,
 * the package link, the source (ecosystem · upstream), the observation
 * time range and the latency, with their labels in the current locale.
 */
export function useUpstreamUpdateCells() {
  const { t } = useTranslation()
  const locale = useListLocale()
  const timeFormatter = useMemo(() => new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }), [locale])
  const formatTime = (value: string) => timeFormatter.format(new Date(value))

  const resultLabels = {
    updated: t('upstreamUpdates.results.updated'),
    unchanged: t('upstreamUpdates.results.unchanged'),
    error: t('upstreamUpdates.results.error'),
  } satisfies Record<UpstreamUpdateResult, string>
  const detailLabels: Record<string, string> = {
    'cached metadata refreshed': t('upstreamUpdates.details.refreshed'),
    'upstream metadata not modified': t('upstreamUpdates.details.notModified'),
    'metadata refresh failed': t('upstreamUpdates.details.failed'),
    // Preserve the localized projection for rows written before the History
    // Module stopped promising diagnostics that the safe log did not contain.
    'metadata refresh failed; inspect server logs': t('upstreamUpdates.details.failed'),
  }

  const outcome = (event: Event) => <MarkWord kind={updateOutcome(event.result)}>{resultLabels[event.result]}</MarkWord>
  const detail = (event: Event) => detailLabels[event.detail] ?? event.detail

  const packageLink = (event: Event, className?: string) => (
    <Link className={`lw-name ${className ?? ''}`} title={event.package} to={`${getAdminRouteHref('cacheIndexes')}?${new URLSearchParams({ package: event.package })}`}>
      {event.package}
    </Link>
  )

  const source = (event: Event) => (
    <Link className="lw-pkg underline-offset-4 hover:underline focus-visible:outline-2" to={`${getAdminRouteHref('upstreams')}?${new URLSearchParams({ search: event.ecosystem })}`}>
      {isEcosystemType(event.ecosystem) && <EcosystemIcon type={event.ecosystem} size={14} useColor decorative />}
      <span className="shrink-0 text-foreground">{ecosystemLabel(event.ecosystem)}</span>
      <span aria-hidden="true" className="lw-ph">·</span>
      <span className="min-w-0 truncate" title={event.upstream || undefined}>
        {event.upstream || t('upstreamUpdates.unknownUpstream')}
      </span>
    </Link>
  )

  const observation = (event: Event) => {
    const { occurrence_count: count, first_seen_at: firstAt, last_seen_at: lastAt } = event
    const firstSeen = formatTime(firstAt)
    const lastSeen = formatTime(lastAt)
    const isEpisode = firstAt !== lastAt
    return (
      <div
        className="min-w-0"
        aria-label={isEpisode
          ? t('upstreamUpdates.observationRange', { first: firstSeen, last: lastSeen, count })
          : t('upstreamUpdates.singleObservation', { time: firstSeen, count })}
      >
        <div className="lw-time lw-time-range" title={isEpisode ? `${firstSeen} → ${lastSeen}` : firstSeen}>
          <time dateTime={firstAt}>{formatClock(firstAt)}</time>
          {isEpisode && <><span className="lw-arrow" aria-hidden="true">→</span><time dateTime={lastAt}>{formatClock(lastAt)}</time></>}
          {count > 1 && (
            <span className="lw-count" aria-label={t('upstreamUpdates.checkCount', { count })}>{`×${count}`}</span>
          )}
        </div>
      </div>
    )
  }

  // Tabular whether slow or not: the phone list stacks these durations in one
  // right-aligned column, and its meta line sets no figures of its own.
  const latency = (event: Event, children?: ReactNode) => (
    <span className={cn('tabular-nums', isSlow(event.latency_ms) && 'lw-slow')}>{children ?? formatLatency(event.latency_ms, locale)}</span>
  )

  return { locale, resultLabels, outcome, detail, packageLink, source, observation, latency }
}

export type UpstreamUpdateCells = ReturnType<typeof useUpstreamUpdateCells>
