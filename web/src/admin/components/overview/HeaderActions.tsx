import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useImmersiveMode } from '@/hooks/useImmersiveMode'
import type { DashboardRange } from '@/lib/adminApi.types'
import { DASHBOARD_RANGES } from '@/lib/dashboardOverview'
import { formatTime } from '@/lib/utils'

const RANGE_LABEL: Record<DashboardRange, string> = {
  '1h': 'overview.range1h',
  '24h': 'overview.range24h',
  '7d': 'overview.range7d',
  '30d': 'overview.range30d',
  all: 'filters.timeAll',
}

interface HeaderActionsProps {
  range: DashboardRange
  onRangeChange: (range: DashboardRange) => void
  /** Newest retrieval time of the overview, live and runtime reads (ms), 0 before the first. */
  lastUpdated: number
  fetching: boolean
  onRefresh: () => void
}

/**
 * B0 right group (R-HDR-1, R-HDR-4): 更新于 (hidden under an 810px Overview;
 * the refresh button's tooltip and description then carry it), refresh and
 * fullscreen 4px apart, then the range control. md controls, 8px apart.
 */
export default function HeaderActions({ range, onRangeChange, lastUpdated, fetching, onRefresh }: HeaderActionsProps) {
  const { t } = useTranslation()
  const immersive = useImmersiveMode()
  const updated = t('overview.updatedAt', { time: lastUpdated > 0 ? formatTime(new Date(lastUpdated).toISOString(), 'time') : '—' })
  const fullscreenLabel = t(immersive.active ? 'overview.fullscreenExit' : 'overview.fullscreenEnter')
  // Without the Fullscreen API the mode only hides the top bar, so the control
  // is offered only where the bar holds the workspace tabs (desktop widths).
  const fullscreenSupported = typeof document !== 'undefined' && document.fullscreenEnabled
  return (
    <>
      <span className="ov-updated" data-ov-updated>{updated}</span>
      <span className="ov-tools" data-dashboard-refresh-group>
        <Tooltip>
          <TooltipTrigger
            render={(
              <Button
                variant="outline"
                size="icon"
                type="button"
                aria-label={t('overview.refresh')}
                aria-description={updated}
                aria-busy={fetching || undefined}
                onClick={onRefresh}
              />
            )}
          >
            <Icon name="refresh" size="sm" className={fetching ? 'motion-safe:animate-spin' : undefined} />
          </TooltipTrigger>
          <TooltipContent>{t('overview.refresh')} · {updated}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={(
              <Button
                variant="outline"
                size="icon"
                type="button"
                data-dashboard-fullscreen
                aria-label={fullscreenLabel}
                onClick={immersive.toggle}
                className={fullscreenSupported ? undefined : 'hidden lg:inline-flex'}
              />
            )}
          >
            <Icon name={immersive.active ? 'fullscreen_exit' : 'fullscreen'} size="sm" />
          </TooltipTrigger>
          <TooltipContent>{fullscreenLabel}</TooltipContent>
        </Tooltip>
      </span>
      <ToggleGroup
        variant="segmented"
        value={[range]}
        onValueChange={values => {
          const next = DASHBOARD_RANGES.find(value => value === values[0])
          if (next) onRangeChange(next)
        }}
        aria-label={t('overview.rangeGroup')}
        className="ov-range"
      >
        {DASHBOARD_RANGES.map(value => (
          <ToggleGroupItem key={value} value={value} className="tabular-nums">{t(RANGE_LABEL[value])}</ToggleGroupItem>
        ))}
      </ToggleGroup>
    </>
  )
}
