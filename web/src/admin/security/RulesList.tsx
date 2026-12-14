import type { UseQueryResult } from '@tanstack/react-query'
import type { AxiosResponse } from 'axios'
import { useTranslation } from 'react-i18next'

import { ListPanel } from '@/admin/components/ListPanel'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import EcosystemChips from '@/admin/components/EcosystemChips'
import { EcosystemName } from '@/admin/components/PackageCell'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import DataTable from '@/components/DataTable'
import Icon from '@/components/Icon'
import SearchField from '@/components/SearchField'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { RuleListResponse, RuleRecord } from '@/lib/adminApi.types'
import { formatTime } from '@/lib/utils'

import { failureMessage } from './queryFailure'
import { RuleActionWord } from './RuleActionWord'
import { ruleEcosystemCounts, ruleEcosystems, type RuleFilters } from './rulesView'
import './security.css'

interface RulesListProps {
  query: UseQueryResult<AxiosResponse<RuleListResponse>>
  allItems: RuleRecord[]
  items: RuleRecord[]
  filters: RuleFilters
  setFilter: (key: 'q' | 'filter_ecosystem' | 'action', value: string) => void
  canWrite: boolean
  onOpen: (rule: RuleRecord) => void
  onEdit: (rule: RuleRecord) => void
  onDelete: (rule: RuleRecord) => void
}

/** The rules as one list panel: search and two selects in the header bar, the table, the count. */
export default function RulesList({ query, allItems, items, filters, setFilter, canWrite, onOpen, onEdit, onDelete }: RulesListProps) {
  const { t } = useTranslation()
  // In a row the wildcard reads as 全部生态; the form keeps the precise 全部包规则生态 (*).
  const ecosystemName = (ecosystem: string) => ecosystem === '*' ? t('filters.allEcosystems') : ecosystemLabel(ecosystem)
  // Row icons are neutral; delete takes the danger colour only on hover and focus, then confirms in a dialog.
  const iconButton = (label: string, icon: 'edit' | 'delete', onClick: () => void, danger?: boolean) => (
    <Tooltip>
      <TooltipTrigger render={<Button onClick={onClick} variant="ghost" size="icon-xs" data-icon-button aria-label={label} className={danger ? 'text-foreground-2 hover:text-[color:var(--danger-text)] focus-visible:text-[color:var(--danger-text)]' : 'text-foreground-2'} />}>
        <Icon name={icon} size="sm" />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )

  const columns = [
    { key: 'package_name', label: t('rules.packageName'), render: (v: unknown, row: RuleRecord) => (
      <Button variant="link" className="h-auto min-h-0 p-0 text-left font-medium whitespace-normal text-foreground [overflow-wrap:anywhere]" onClick={() => onOpen(row)}>{v as string}</Button>
    ) },
    { key: 'ecosystem', label: t('rules.ecosystem'), render: (v: unknown) => (
      <span className="text-foreground-2"><EcosystemName ecosystem={String(v)} label={ecosystemName(String(v))} /></span>
    ) },
    { key: 'version', label: t('rules.version'), render: (v: unknown) => (v as string) === '*'
      ? <span className="text-muted-foreground">{t('rules.allVersions')}</span>
      : <span className="font-mono text-[12px] leading-[18px] text-foreground-2">{v as string}</span> },
    { key: 'action', label: t('rules.actionColumn'), render: (v: unknown) => <RuleActionWord action={String(v)} /> },
    { key: 'reason', label: t('rules.reason'), render: (v: unknown) => <span className="block max-w-[28rem] truncate text-[12px] leading-[18px] text-muted-foreground" title={v as string}>{(v as string) || '—'}</span> },
    { key: 'created_at', label: t('users.createdAt'), render: (v: unknown) => <span className="whitespace-nowrap text-muted-foreground tabular-nums" title={formatTime(v as string)}>{formatTime(v as string, 'relative')}</span> },
    ...(canWrite ? [{ key: 'id', label: t('actions'), render: (_v: unknown, row: RuleRecord) => (
      <span className="flex gap-1">
        {iconButton(t('rules.editNamed', { name: row.package_name }), 'edit', () => onEdit(row))}
        {iconButton(t('rules.deleteNamed', { name: row.package_name }), 'delete', () => onDelete(row), true)}
      </span>
    ) }] : []),
  ]

  let body
  if (query.isPending) body = <PanelLoading rows={8} head />
  else if (query.isError && !query.data) body = <PanelError message={failureMessage(query.error, t)} onRetry={() => { void query.refetch() }} />
  else if (items.length === 0) body = <PanelEmpty icon="rule" title={t(allItems.length ? 'rules.noMatchingRules' : 'rules.noRules')} hint={t('rules.testScope')} />
  else body = (
    <>
      <ul className="admin-rows sm:hidden" aria-label={t('rules.table')}>
        {items.map(rule => (
          <li key={rule.id} className="space-y-1">
            <div className="flex min-w-0 items-start justify-between gap-3">
              <Button variant="link" className="h-auto min-h-10 min-w-0 p-0 text-left font-medium break-all whitespace-normal text-foreground" onClick={() => onOpen(rule)}>{rule.package_name}</Button>
              <span className="min-h-10 shrink-0 py-2.5 text-[12px] leading-[18px]"><RuleActionWord action={rule.action} /></span>
            </div>
            <p className="sec-row-meta">{ecosystemName(rule.ecosystem)} · {rule.version === '*' ? t('rules.allVersions') : <span className="font-mono break-all">{rule.version}</span>}</p>
            {rule.reason && <p className="sec-row-meta line-clamp-2">{rule.reason}</p>}
          </li>
        ))}
      </ul>
      <div className="hidden sm:block">
        <DataTable columns={columns} rowHeader="package_name" data={items.map(rule => ({ ...rule }))} rowKey={row => row.id as number} ariaLabel={t('rules.table')} minWidth={860} bounded />
      </div>
    </>
  )

  return (
    <ListPanel
      label={t('rules.title')}
      toolbar={(
        <form data-admin-filters onSubmit={event => event.preventDefault()}>
          <SearchField aria-label={t('rules.search')} placeholder={t('rules.search')} value={filters.search} onChange={event => setFilter('q', event.target.value)} className="w-full flex-none sm:w-auto sm:max-w-60 sm:basis-60" />
          <NativeSelect controlSize="sm" className="w-auto" aria-label={t('rules.action')} value={filters.action} onChange={event => setFilter('action', event.target.value)}>
            <option value="">{t('quarantine.filter.all_actions')}</option>
            <option value="allow">{t('rules.allow')}</option>
            <option value="deny">{t('rules.deny')}</option>
          </NativeSelect>
        </form>
      )}
      count={query.data ? t('rules.ruleCount', { count: items.length }) : undefined}
      subbar={query.data ? (
        <EcosystemChips
          counts={ruleEcosystemCounts(allItems, filters)}
          selected={ruleEcosystems(filters)}
          onChange={ids => setFilter('filter_ecosystem', ids.join(','))}
          labelFor={id => (id === '*' ? t('rules.allEcosystems') : undefined)}
        />
      ) : undefined}
      notice={query.data && query.isRefetchError && <StaleDataNotice refreshing={query.isFetching} onRefresh={() => query.refetch()} />}
    >
      {body}
    </ListPanel>
  )
}
