import { useQuery } from '@tanstack/react-query'
import { useState, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'

import AdminPagination from '@/admin/components/AdminPagination'
import { ListPanel } from '@/admin/components/ListPanel'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { ecosystemLabel, securityEcosystems } from '@/admin/operatorEcosystems'
import DataTable from '@/components/DataTable'
import EcosystemIcon from '@/components/EcosystemIcon'
import SearchField from '@/components/SearchField'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { adminApi } from '@/lib/api'
import type { SecurityQuery, SecuritySeverity, SecurityVulnerability } from '@/lib/adminApi.types'
import { formatDate } from '@/lib/utils'

import { failureMessage } from './queryFailure'
import { SeverityWord } from './Severity'
import VulnerabilityDetails from './VulnerabilityDetails'

type EcosystemName = ComponentProps<typeof EcosystemIcon>['type']
const PER_PAGE = 20
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'unknown'] satisfies SecuritySeverity[]

/** 漏洞: recipe A, one list panel (filters as the header bar, the table, the pager). */
export default function VulnerabilitiesView() {
  const { t } = useTranslation()
  const [selected, setSelected] = useState<SecurityVulnerability | null>(null)
  const [filterParams, setFilterParams] = useSearchParams()
  const ecosystem = filterParams.get('ecosystem') || ''
  const severity = filterParams.get('severity') || ''
  const appliedSearch = filterParams.get('package') || ''
  const page = Math.max(1, Number.isSafeInteger(Number(filterParams.get('vpage'))) ? Number(filterParams.get('vpage')) : 1)
  function updateFilters(patch: Record<string, string>) {
    setFilterParams(current => { const next = new URLSearchParams(current); for (const [key, value] of Object.entries(patch)) { if (value && !(key === 'vpage' && value === '1')) next.set(key, value); else next.delete(key) } return next })
  }

  const params: SecurityQuery = { page, per_page: PER_PAGE }
  if (ecosystem) params.ecosystem = ecosystem
  if (severity) params.severity = severity as SecuritySeverity
  if (appliedSearch) params.package = appliedSearch
  const query = useQuery({
    queryKey: ['admin', 'security', 'vulnerabilities', params],
    queryFn: ({ signal }) => adminApi.listVulnerabilities(params, { signal }),
    retry: false,
  })
  const { data } = query
  const items = data?.data.items ?? []
  const total = data?.data.total ?? items.length

  const columns = [
    { key: 'package_name', label: t('security.package'), render: (v: unknown, row: SecurityVulnerability) => (
      <div className="max-w-md min-w-0 py-1">
        <span className="font-medium text-foreground [overflow-wrap:anywhere]">{v as string}</span>
        <p className="line-clamp-1 text-[12px] leading-[18px] text-muted-foreground" title={row.summary}>{row.summary}</p>
      </div>
    ) },
    { key: 'osv_id', label: t('security.osvId'), render: (v: unknown, row: SecurityVulnerability) => (
      <Button variant="link" className="h-auto min-h-0 p-0 font-mono text-[12px] leading-[18px] whitespace-nowrap" onClick={() => setSelected(row)}>{v as string}</Button>
    ) },
    { key: 'ecosystem', label: t('security.ecosystem'), render: (v: unknown) => (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <EcosystemIcon type={v as EcosystemName} size={14} />
        {typeof v === 'string' ? ecosystemLabel(v) : ''}
      </span>
    ) },
    { key: 'severity', label: t('security.severity'), render: (v: unknown) => <SeverityWord severity={String(v)} /> },
    { key: 'cvss_score', label: t('security.cvssScore'), numeric: true, render: (v: unknown) => (v != null && Number(v) > 0 ? Number(v).toFixed(1) : '—') },
    { key: 'published_at', label: t('security.published'), render: (v: unknown) => (
      <span className="whitespace-nowrap text-muted-foreground tabular-nums">{formatDate(v as string)}</span>
    ) },
  ]

  function applySearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    updateFilters({ package: String(new FormData(event.currentTarget).get('package') ?? '').trim(), vpage: '1' })
  }

  const filtered = Boolean(appliedSearch || ecosystem || severity)
  let body
  if (query.isPending) body = <PanelLoading rows={8} head />
  else if (query.isError && !data) body = <PanelError message={failureMessage(query.error, t)} onRetry={() => { void query.refetch() }} />
  else if (items.length === 0) body = <PanelEmpty icon="verified" title={t(filtered ? 'security.noMatchingAdvisories' : 'security.noVulnerabilities')} hint={t('security.advisoryScope')} />
  else body = (
    <>
      <ul className="admin-rows sm:hidden" aria-label={t('security.vulnerabilitiesTable')}>
        {items.map(item => (
          <li key={item.id} className="space-y-1">
            <div className="flex min-w-0 items-start justify-between gap-3">
              <Button variant="link" className="h-auto min-h-10 min-w-0 p-0 text-left text-[13px] break-all whitespace-normal" onClick={() => setSelected(item)}>{item.package_name} · {item.osv_id}</Button>
              <SeverityWord severity={item.severity} className="min-h-10 text-[12px]" />
            </div>
            <p className="sec-row-meta break-words">{item.summary}</p>
          </li>
        ))}
      </ul>
      <div className="hidden sm:block">
        <DataTable columns={columns} data={items.map(item => ({ ...item }))} rowKey={row => row.id as number} ariaLabel={t('security.vulnerabilitiesTable')} minWidth={820} bounded />
      </div>
    </>
  )

  return (
    <ListPanel
      label={t('security.vulnerabilities')}
      toolbar={(
        <form data-security-vulnerability-filters data-admin-filters onSubmit={applySearch}>
          <SearchField key={appliedSearch} name="package" defaultValue={appliedSearch} aria-label={t('security.packageSearch')} placeholder={t('security.searchPlaceholder')} className="w-full flex-none sm:w-auto sm:max-w-60 sm:basis-60" />
          <NativeSelect controlSize="sm" className="w-auto" aria-label={t('security.ecosystem')} value={ecosystem} onChange={event => updateFilters({ ecosystem: event.target.value, vpage: '1' })}>
            <option value="">{t('filters.allEcosystems')}</option>
            {securityEcosystems.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.label}</option>)}
          </NativeSelect>
          <NativeSelect controlSize="sm" className="w-auto" aria-label={t('security.severity')} value={severity} onChange={event => updateFilters({ severity: event.target.value, vpage: '1' })}>
            <option value="">{t('security.allSeverities')}</option>
            {SEVERITIES.map(value => <option key={value} value={value}>{t(`security.${value}`)}</option>)}
          </NativeSelect>
          <Button type="submit" size="sm" variant="outline">{t('search')}</Button>
        </form>
      )}
      count={data ? t('security.advisoryCount', { count: total }) : undefined}
      notice={data && query.isRefetchError && <StaleDataNotice refreshing={query.isFetching} onRefresh={() => query.refetch()} />}
      footer={<AdminPagination ready={query.isSuccess && !query.isFetching} page={page} pageSize={PER_PAGE} total={total} onPageChange={next => updateFilters({ vpage: String(next) })} />}
    >
      {body}
      <VulnerabilityDetails item={selected} onClose={() => setSelected(null)} />
    </ListPanel>
  )
}
