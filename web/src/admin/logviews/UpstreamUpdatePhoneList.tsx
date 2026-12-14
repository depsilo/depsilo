import { useTranslation } from 'react-i18next'

import { formatLatency } from '@/lib/numberFormat'
import type { AdminUpstreamUpdateEvent } from '@/lib/adminApi.types'

import type { UpstreamUpdateCells } from './useUpstreamUpdateCells'

/** The records as phone rows (below md): ruled rows, not cards. */
export function UpstreamUpdatePhoneList({ events, cells }: { events: AdminUpstreamUpdateEvent[]; cells: UpstreamUpdateCells }) {
  const { t } = useTranslation()
  return (
    <ul data-upstream-update-mobile-list className="admin-rows lw-rows md:hidden">
      {events.map(event => (
        <li key={event.id}>
          <div className="lw-row-head">
            {cells.packageLink(event)}
            {cells.outcome(event)}
          </div>
          <div className="text-[12px] leading-[18px]">{cells.source(event)}</div>
          <p className="text-muted-foreground">{cells.detail(event)}</p>
          <div className="lw-row-meta">
            {cells.observation(event)}
            {cells.latency(event, t('upstreamUpdates.latestLatencyValue', { latency: formatLatency(event.latency_ms, cells.locale) }))}
          </div>
        </li>
      ))}
    </ul>
  )
}
