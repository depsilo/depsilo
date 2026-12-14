import { Fragment, useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import EcosystemIcon from '@/components/EcosystemIcon'
import type { UpstreamItem } from '@/components/UpstreamCard'
import type { useUpstreamHistory } from '@/components/useUpstreamHistory'
import { Button } from '@/components/ui/button'
import { isEcosystemType } from '@/lib/ecosystemTypes'
import { priorityTiers } from '@/lib/upstreamGroups'
import { upstreamStatus } from '@/lib/upstreamStatus'

import { groupTone, layoutGroups } from './upstreamLayout'
import UpstreamRow, { type ViaState } from './UpstreamRow'

type UpstreamHistory = ReturnType<typeof useUpstreamHistory>
import './upstreams.css'

interface UpstreamGroupsProps {
  /** The visible Upstreams, filtered by health and search. */
  upstreams: UpstreamItem[]
  /** The 24-hour history (read once by the page, which also decides `showBeats`). */
  history: UpstreamHistory
  via: ViaState
  sharedFakeIP: boolean
  checkFailures: ReadonlySet<number>
  formatTime: (iso: string) => string
  renderActions?: (upstream: UpstreamItem) => ReactNode
  /** The header action of an ecosystem's panel (Restore built-in upstreams). */
  renderGroupAction?: (adapter: string) => ReactNode
  /** Every strip would be empty: the rows drop it and the toolbar says so once. */
  showBeats: boolean
}

export default function UpstreamGroups({ upstreams, history, via, sharedFakeIP, checkFailures, formatTime, renderActions, renderGroupAction, showBeats }: UpstreamGroupsProps) {
  const { t } = useTranslation()
  const groups = useMemo(() => {
    const map = new Map<string, UpstreamItem[]>()
    for (const item of upstreams) {
      const list = map.get(item.adapter)
      if (list) list.push(item)
      else map.set(item.adapter, [item])
    }
    return layoutGroups(Array.from(map.entries()))
  }, [upstreams])

  return (
    <>
      {history.failed && (
        <Notice
          tone="warning"
          role="status"
          data-upstream-history-error
          action={<Button type="button" variant="outline" size="sm" onClick={() => { void history.refetch() }}>{t('common.retry')}</Button>}
        >
          {t('monitor.historyUnavailable')}
        </Notice>
      )}
      {/* Masonry columns: every ecosystem a half-width panel at its own height,
          packed without holes; the only ecosystem takes the whole width. */}
      <div className="up-masonry-frame">
      <div className="up-masonry" data-upstream-grouped-panel data-upstream-panel-layout="masonry" data-single={groups.length === 1 || undefined}>
        {groups.map(({ adapter, items, wide }) => {
          const healthy = items.filter(item => upstreamStatus(item) === 'healthy').length
          return (
            <AdminPanel
              key={adapter}
              data-upstream-group={adapter}
              data-upstream-group-layout={wide ? 'full' : 'tile'}
              title={(
                <span className="up-group-title">
                  {isEcosystemType(adapter) && <EcosystemIcon type={adapter} size={16} decorative />}
                  <span className="truncate">{ecosystemLabel(adapter)}</span>
                </span>
              )}
              chip={<PanelChip tone={groupTone(items)}>{t('monitor.healthySummary', { healthy, total: items.length })}</PanelChip>}
              action={renderGroupAction?.(adapter) ?? undefined}
              flush
            >
              <div data-upstream-item-grid={wide ? 'auto-fill' : 'stack'} className="up-items">
                {priorityTiers(items).map(tier => (
                  <Fragment key={tier.priority}>
                    {/* A shared tier is named once; the switching rule is said once in the toolbar. */}
                    {tier.members.length > 1 && (
                      <p data-upstream-tier-caption={tier.priority} className="up-tier-caption">
                        {t('upstreams.priorityValue', { priority: tier.priority })}
                      </p>
                    )}
                    {tier.members.map(item => (
                      <UpstreamRow
                        key={item.id ?? `${item.adapter}:${item.name}:${item.url ?? ''}`}
                        upstream={item}
                        showBeat={showBeats}
                        showPriority={tier.members.length <= 1}
                        shortFailure={sharedFakeIP}
                        checkFailed={item.id !== undefined && checkFailures.has(item.id)}
                        via={via}
                        formatTime={formatTime}
                        actions={renderActions?.(item)}
                      />
                    ))}
                  </Fragment>
                ))}
              </div>
            </AdminPanel>
          )
        })}
      </div>
      </div>
    </>
  )
}
