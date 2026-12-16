import { useTranslation } from 'react-i18next'

import { PanelChip } from '@/admin/components/AdminPanel'
import { useListLocale } from '@/admin/components/useListLocale'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import EcosystemIcon from '@/components/EcosystemIcon'
import { HealthMark } from '@/components/StatusMark'
import { HeartbeatBar, type UpstreamItem } from '@/components/UpstreamCard'
import { isEcosystemType } from '@/lib/ecosystemTypes'
import { formatLatency, formatPercent } from '@/lib/numberFormat'
import { upstreamRole } from '@/lib/upstreamGroups'
import { upstreamStatus } from '@/lib/upstreamStatus'

import './status.css'

interface Props {
  /** The upstreams to list, already searched and filtered. */
  items: UpstreamItem[]
  /** Every upstream, for each ecosystem's healthy share. */
  all: UpstreamItem[]
}

function groupByAdapter(items: UpstreamItem[]): [string, UpstreamItem[]][] {
  const groups = new Map<string, UpstreamItem[]>()
  for (const item of items) groups.set(item.adapter, [...(groups.get(item.adapter) ?? []), item])
  return [...groups.entries()]
}

function Row({ upstream }: { upstream: UpstreamItem }) {
  const { t } = useTranslation()
  const locale = useListLocale()
  const status = upstreamStatus(upstream)
  const role = upstreamRole(upstream)
  const observed = upstream.has_observations !== false
  // A failed upstream's average includes the time its failed attempts took,
  // which is not a response latency.
  const latency = status === 'failed' || !observed || (upstream.has_observations === undefined && upstream.avg_latency_ms <= 1)
    ? '—'
    : formatLatency(upstream.avg_latency_ms, locale)
  const address = (upstream.url ?? '').replace(/^https?:\/\//, '')
  return (
    <div
      role="row"
      className="st-row"
      data-upstream-row
      data-upstream-status={status}
      data-upstream-in-use={role ? String(role === 'in_use') : undefined}
    >
      <div role="cell" className="st-name" title={upstream.name}>{upstream.name}</div>
      <div role="cell" className="st-address" title={upstream.url}>{address || '—'}</div>
      <div role="cell" className="st-status"><HealthMark status={status} />{t(`status.${status}`)}</div>
      <div role="cell" className="st-num st-latency">{latency}</div>
      <div role="cell" className="st-num st-success">{observed ? formatPercent(upstream.success_rate) : '—'}</div>
      <div role="cell" className="st-history"><HeartbeatBar upstream={upstream} /></div>
      <div role="cell" className="st-role">
        {role && <span className="st-role-chip" data-upstream-role={role}>{t(`status.role.${role}`)}</span>}
      </div>
    </div>
  )
}

/**
 * The upstream directory as one dense table grouped by ecosystem (an ARIA
 * table, so phones can restack each row): name, address, health with its
 * mark and word, average response, success rate, the 24-hour heartbeat and
 * whether the upstream carries traffic now.
 */
export default function UpstreamStatusTable({ items, all }: Props) {
  const { t } = useTranslation()
  const totals = new Map(groupByAdapter(all).map(([adapter, group]) => [adapter, {
    total: group.length,
    healthy: group.filter(item => upstreamStatus(item) === 'healthy').length,
    failed: group.filter(item => upstreamStatus(item) === 'failed').length,
  }]))
  return (
    <div className="st-frame">
      <div role="table" aria-label={t('status.table.title')} className="st-table">
        <div role="rowgroup" className="st-head">
          <div role="row" className="st-row st-head-row">
            <div role="columnheader">{t('status.table.name')}</div>
            <div role="columnheader">{t('status.table.address')}</div>
            <div role="columnheader">{t('status.table.state')}</div>
            <div role="columnheader" className="st-num">{t('status.table.latency')}</div>
            <div role="columnheader" className="st-num st-success">{t('status.table.success')}</div>
            <div role="columnheader">{t('status.table.history')}</div>
            <div role="columnheader"><span className="sr-only">{t('status.table.role')}</span></div>
          </div>
        </div>
        {groupByAdapter(items).map(([adapter, group]) => {
          const total = totals.get(adapter)
          return (
            <div role="rowgroup" key={adapter} className="st-group" data-upstream-group={adapter}>
              <div role="row" className="st-group-row">
                <div role="cell" aria-colspan={7} className="st-group-cell">
                  {isEcosystemType(adapter) && <EcosystemIcon type={adapter} size={16} decorative />}
                  <span className="st-group-name">{ecosystemLabel(adapter)}</span>
                  {total && (
                    <PanelChip tone={total.failed > 0 ? 'warning' : undefined}>
                      {t('status.healthySummary', { healthy: total.healthy, total: total.total })}
                    </PanelChip>
                  )}
                </div>
              </div>
              {group.map((upstream, index) => <Row key={upstream.id ?? `${upstream.name}-${index}`} upstream={upstream} />)}
            </div>
          )
        })}
      </div>
    </div>
  )
}
