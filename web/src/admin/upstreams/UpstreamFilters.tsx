import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'

import SegmentedFilter from '@/admin/components/SegmentedFilter'
import Icon from '@/components/Icon'
import SearchField from '@/components/SearchField'
import { HealthMark } from '@/components/StatusMark'
import { HEARTBEAT_WINDOW } from '@/components/UpstreamCard'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { upstreamStatus } from '@/lib/upstreamStatus'

export type UpstreamHealth = ReturnType<typeof upstreamStatus>
export type UpstreamStatusFilter = 'all' | 'attention' | UpstreamHealth

export interface StatusOption {
  value: UpstreamStatusFilter
  label: string
  count: number
  dot?: UpstreamHealth
}

interface UpstreamFiltersProps {
  options: StatusOption[]
  status: UpstreamStatusFilter
  onStatus: (value: UpstreamStatusFilter) => void
  search: string
  onSearch: (value: string) => void
  searchRef: RefObject<HTMLInputElement | null>
  /** The history answered and no Upstream has an observation in its window. */
  noObservations?: boolean
}

/**
 * The Upstreams toolbar (spec §6 toolbars): the health filter as an sm
 * segmented control with sans tabular counts and the priority switching
 * rule (said once for the page), the search field with its `/` shortcut,
 * and the heartbeat window note at the right; with no observations at all
 * the note says so once instead of every row drawing an empty strip.
 */
export default function UpstreamFilters({ options, status, onStatus, search, onSearch, searchRef, noObservations = false }: UpstreamFiltersProps) {
  const { t } = useTranslation()
  return (
    <div data-upstream-toolbar className="up-toolbar">
      <SegmentedFilter
        label={t('upstreams.statusFilterLabel')}
        value={status}
        onChange={onStatus}
        className="up-filter"
        options={options.map(option => ({
          value: option.value,
          label: option.label,
          content: (
            <>
              {option.dot && <HealthMark status={option.dot} />}
              <span>{option.label}</span>
              <span className="up-filter-count">{option.count}</span>
            </>
          ),
        }))}
      />
      <Tooltip>
        <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="-ml-1 text-muted-foreground" aria-label={t('upstreams.tierRule')} data-upstream-tier-rule />}>
          <Icon name="info" size="sm" />
        </TooltipTrigger>
        <TooltipContent className="max-w-[min(320px,calc(100vw-32px))]">{t('upstreams.tierRule')}</TooltipContent>
      </Tooltip>
      <div role="search" className="up-toolbar-search flex min-w-0 items-center gap-1">
        <SearchField
          ref={searchRef}
          aria-keyshortcuts="/"
          type="text"
          value={search}
          aria-label={t('upstreams.searchLabel')}
          placeholder={t('upstreams.searchPlaceholder')}
          onChange={(event) => onSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              onSearch('')
              event.currentTarget.blur()
            }
          }}
        />
        {search ? (
          <Tooltip>
            <TooltipTrigger render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                data-icon-button
                aria-label={t('upstreams.clearSearch')}
                className="text-muted-foreground"
                onClick={() => {
                  onSearch('')
                  searchRef.current?.focus()
                }}
              />
            }>
              <Icon name="close" size="sm" />
            </TooltipTrigger>
            <TooltipContent>{t('upstreams.clearSearch')}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      <span className="up-toolbar-note" data-upstream-history-note={noObservations ? 'empty' : 'window'}>
        {noObservations ? t('upstreams.noObservations24h') : t('monitor.historyWindow', { count: HEARTBEAT_WINDOW })}
        <Tooltip>
          <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label={t('monitor.historyWindow', { count: HEARTBEAT_WINDOW })} />}>
            <Icon name="info" size="sm" />
          </TooltipTrigger>
          <TooltipContent className="max-w-[min(360px,calc(100vw-32px))]">{t('monitor.historyLegend')}</TooltipContent>
        </Tooltip>
      </span>
    </div>
  )
}
