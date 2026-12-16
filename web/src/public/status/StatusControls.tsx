import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import SegmentedFilter from '@/admin/components/SegmentedFilter'
import EndpointChip from '@/components/EndpointChip'
import Icon from '@/components/Icon'
import SearchField from '@/components/SearchField'
import { Button } from '@/components/ui/button'

export type StatusFilter = 'all' | 'problems'

interface Props {
  query: string
  onQuery: (value: string) => void
  filter: StatusFilter
  onFilter: (value: StatusFilter) => void
  total: number
  problems: number
  /** No stats were read yet (pending or failed): the filter has nothing to count or narrow. */
  unavailable?: boolean
  /** When the stats on screen were read (ms since the epoch), or 0 before the first answer. */
  updatedAt: number
}

/**
 * The Status band's controls: the upstream search (`/` focuses it from
 * anywhere on the page, Escape clears it), the 全部 / 仅问题 filter with
 * counts (left out, and the filter disabled, until stats are read), the
 * time of the last answer and the endpoint to copy.
 */
export default function StatusControls({ query, onQuery, filter, onFilter, total, problems, unavailable = false, updatedAt }: Props) {
  const { t, i18n } = useTranslation()
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== '/' || event.defaultPrevented) return
      const target = event.target as HTMLElement
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable) return
      event.preventDefault()
      searchRef.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  return (
    <>
      <div role="search" className="st-search">
        <SearchField
          ref={searchRef}
          type="text"
          value={query}
          aria-keyshortcuts="/"
          aria-label={t('status.searchPlaceholder')}
          placeholder={t('status.searchPlaceholder')}
          onChange={event => onQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              onQuery('')
              event.currentTarget.blur()
            }
          }}
        />
        {query && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-icon-button
            aria-label={t('status.clearSearch')}
            onClick={() => {
              onQuery('')
              searchRef.current?.focus()
            }}
          >
            <Icon name="close" size="sm" />
          </Button>
        )}
      </div>
      <SegmentedFilter
        label={t('status.filterLabel')}
        value={filter}
        onChange={onFilter}
        itemHook="data-status-filter"
        options={[
          { value: 'all', label: t('status.filterAll'), disabled: unavailable, content: <><span>{t('status.filterAll')}</span>{!unavailable && <span className="st-count">{total}</span>}</> },
          { value: 'problems', label: t('status.onlyProblems'), disabled: unavailable || problems === 0, content: <><span>{t('status.onlyProblems')}</span>{!unavailable && <span className="st-count">{problems}</span>}</> },
        ]}
      />
      {updatedAt > 0 && (
        <span className="st-updated" data-status-updated>
          {t('status.updatedAt', { time: new Date(updatedAt).toLocaleTimeString(i18n.language === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) })}
        </span>
      )}
      <EndpointChip />
    </>
  )
}
