import type { UseQueryResult } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import AdminPagination from '@/admin/components/AdminPagination'
import EcosystemChips from '@/admin/components/EcosystemChips'
import { ListPanel } from '@/admin/components/ListPanel'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { failureMessage } from '@/admin/security/queryFailure'
import SearchField from '@/components/SearchField'
import { Button } from '@/components/ui/button'
import Icon from '@/components/Icon'
import { NativeSelect } from '@/components/ui/native-select'
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { QuarantineEvent, QuarantineEventListResponse } from '@/lib/adminApi.types'
import { formatTime } from '@/lib/utils'

import EventSheet from './EventSheet'
import { EcosystemName } from '@/admin/components/PackageCell'
import { ActionWord, RowFacts, RowIdentity } from './parts'
import { QUARANTINE_ACTIONS, QUARANTINE_PAGE_SIZE } from './quarantineView'

interface EventsViewProps {
  eventsQ: UseQueryResult<QuarantineEventListResponse>
  page: number; setPage: (page: number) => void
  ecoFilter: string[]; setEcoFilter: (ids: string[]) => void
  actionFilter: string; setActionFilter: (value: string) => void
  pkgSearch: string; setPkgSearch: (value: string) => void
}

/** 拦截事件: recipe A (search, decision select, ecosystem chips, the table, the pager). */
export default function EventsView(props: EventsViewProps) {
  const { t } = useTranslation()
  const { eventsQ } = props
  const data = eventsQ.data
  const items = data?.items ?? []
  const [searchDraft, setSearchDraft] = useState(props.pkgSearch)
  const [selected, setSelected] = useState<QuarantineEvent | null>(null)

  let body
  if (eventsQ.isPending) body = <PanelLoading rows={8} head />
  else if (eventsQ.isError && !data) body = <PanelError message={failureMessage(eventsQ.error, t)} onRetry={() => { void eventsQ.refetch() }} />
  else if (items.length === 0) body = <PanelEmpty icon="policy" title={t('quarantine.events.empty_title')} hint={t('quarantine.events.empty_hint') || undefined} />
  else body = (
    <>
      <ul aria-label={t('quarantine.events.table')} data-quarantine-mobile-list="events" className="admin-rows sm:hidden">
        {items.map(event => (
          <li key={event.id} className="space-y-1.5">
            <div className="flex min-w-0 items-start justify-between gap-3">
              <RowIdentity ecosystem={event.ecosystem} packageName={event.package} version={event.version} />
              <div className="shrink-0 text-[12px] leading-[18px]"><ActionWord action={event.action} /></div>
            </div>
            <RowFacts entries={[
              { label: t('quarantine.col.reason'), value: event.reason },
              { label: t('quarantine.col.time'), value: formatTime(event.created_at) },
            ]} />
            <Button variant="link" className="min-h-10 p-0" onClick={() => setSelected(event)}>{t('quarantine.eventDetails')}</Button>
          </li>
        ))}
      </ul>
      <div className="hidden sm:block">
        <TableContainer label={t('quarantine.events.table')} minWidth={960} className="admin-scroll-region">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('quarantine.col.time')}</TableHead>
                <TableHead>{t('quarantine.col.action')}</TableHead>
                <TableHead>{t('quarantine.col.package')}</TableHead>
                <TableHead>{t('quarantine.col.version')}</TableHead>
                <TableHead>{t('quarantine.col.ecosystem')}</TableHead>
                <TableHead>{t('quarantine.col.reason')}</TableHead>
                <TableHead>{t('quarantine.client')}</TableHead>
                <TableHead className="w-10"><span className="sr-only">{t('quarantine.eventDetails')}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map(event => (
                <TableRow key={event.id} data-quarantine-event={event.id}>
                  <TableCell rowHeader className="whitespace-nowrap text-muted-foreground tabular-nums">{formatTime(event.created_at)}</TableCell>
                  <TableCell><ActionWord action={event.action} /></TableCell>
                  <TableCell>
                    <Button variant="link" className="h-auto min-h-0 p-0 text-left font-medium whitespace-normal text-foreground [overflow-wrap:anywhere]" onClick={() => setSelected(event)}>{event.package}</Button>
                  </TableCell>
                  <TableCell className="font-mono text-[12px] leading-[18px] text-foreground-2">{event.version}</TableCell>
                  <TableCell><EcosystemName ecosystem={event.ecosystem} muted /></TableCell>
                  <TableCell className="max-w-[28rem] text-[12px] leading-[18px] whitespace-normal text-muted-foreground">{event.reason}</TableCell>
                  <TableCell className={`text-[12px] leading-[18px] whitespace-nowrap text-muted-foreground ${event.client_ip ? 'font-mono' : ''}`}>{event.client_ip || '—'}</TableCell>
                  <TableCell className="w-10 pl-0 text-right">
                    <Button variant="ghost" size="icon-xs" aria-label={t('quarantine.eventDetails')} title={t('quarantine.eventDetails')} onClick={() => setSelected(event)}>
                      <Icon name="chevron_right" size="sm" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </div>
    </>
  )

  return (
    <ListPanel
      label={t('quarantine.tab.events')}
      toolbar={(
        <form data-admin-filters onSubmit={event => { event.preventDefault(); props.setPkgSearch(searchDraft.trim()) }}>
          <SearchField
            aria-label={t('quarantine.filter.package_placeholder')}
            placeholder={t('quarantine.filter.package_placeholder')}
            value={searchDraft}
            onChange={event => setSearchDraft(event.target.value)}
            className="admin-list-search"
          />
          <NativeSelect controlSize="sm" className="admin-list-select" aria-label={t('quarantine.col.action')} value={props.actionFilter} onChange={event => props.setActionFilter(event.target.value)}>
            <option value="all">{t('quarantine.filter.all_actions')}</option>
            {QUARANTINE_ACTIONS.map(action => <option key={action} value={action}>{t(`quarantine.action.${action}`)}</option>)}
          </NativeSelect>
          <Button type="submit" size="sm" variant="outline">{t('search')}</Button>
        </form>
      )}
      count={data ? t('quarantine.eventCount', { count: data.total ?? 0 }) : undefined}
      subbar={<EcosystemChips counts={data?.ecosystems} selected={props.ecoFilter} onChange={props.setEcoFilter} />}
      notice={Boolean(data) && eventsQ.isRefetchError && <StaleDataNotice refreshing={eventsQ.isFetching} onRefresh={() => eventsQ.refetch()} />}
      footer={data && <AdminPagination ready={eventsQ.isSuccess && !eventsQ.isFetching} page={props.page} pageSize={QUARANTINE_PAGE_SIZE} total={data.total ?? 0} onPageChange={props.setPage} />}
    >
      {body}
      <EventSheet event={selected} onClose={() => setSelected(null)} />
    </ListPanel>
  )
}
