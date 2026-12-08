import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Field, FieldLabel } from '@/components/ui/field'
import { useEffect, useState, useRef, type ComponentProps } from 'react'
import VulnerabilityDetails from '@/admin/security/VulnerabilityDetails'
import { useTranslation } from 'react-i18next'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router'
import { adminApi } from '@/lib/api'
import { formatDate, formatTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import Icon from '@/components/Icon'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter'
import Metric from '@/components/Metric'
import SectionHeader from '@/components/SectionHeader'

import DataTable from '@/components/DataTable'
import EcosystemIcon from '@/components/EcosystemIcon'
import QueryErrorState from '@/components/QueryErrorState'
import AdminPage from '@/admin/components/AdminPage'
import AdminPagination from '@/admin/components/AdminPagination'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { securityEcosystems } from '@/admin/operatorEcosystems'
import { getAdminRouteHref } from '@/admin/routes'
import { usePrincipal } from '@/hooks/usePrincipal'
import { getApiError } from '@/lib/apiError'
import type {
  SecurityQuery,
  SecuritySeverity,
  SecurityVulnerability,
  CapabilityFact,
} from '@/lib/adminApi.types'

const SEVERITY_BADGE_MAP: Record<string, 'destructive' | 'warning' | 'default' | 'success'> = {
  critical: 'destructive',
  high: 'warning',
  medium: 'default',
  low: 'success',
}

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'unknown']
const severityRank = (severity: string) => {
  const index = SEVERITY_ORDER.indexOf(severity)
  return index === -1 ? SEVERITY_ORDER.length : index
}
// A single red-to-neutral ramp: severity is ordinal, so colour intensity
// falls with it. Low and unknown stay neutral rather than green, which
// would read as "safe".
const SEVERITY_COLOR: Record<string, string> = {
  critical: 'var(--sev-critical)',
  high: 'var(--sev-high)',
  medium: 'var(--sev-medium)',
  low: 'var(--sev-low)',
  unknown: 'var(--sev-unknown)',
}

type EcosystemName = ComponentProps<typeof EcosystemIcon>['type']

function CapabilityOverview() {
  const { t } = useTranslation()
  const query = useQuery({
    queryKey: ['admin', 'capabilities', 'summary'],
    refetchInterval: 60_000,
    queryFn: ({ signal }) => adminApi.getCapabilitySummary({ signal }),
    retry: false,
  })
  const facts = query.data?.data.capabilities ?? []
  const grouped = new Map<string, CapabilityFact[]>()
  for (const fact of facts) {
    const list = grouped.get(fact.name) ?? []
    list.push(fact)
    grouped.set(fact.name, list)
  }
  const capabilityLabels: Record<string, string> = {
    proxy_cache: t('security.capability_proxy_cache'),
    manual_rules: t('security.capability_manual_rules'),
    malicious_blocklist: t('security.capability_malicious_blocklist'),
    vulnerability_scanning: t('security.capability_vulnerability_scanning'),
    minimum_release_age: t('security.capability_minimum_release_age'),
    tamper_alerts: t('security.capability_tamper_alerts'),
    policy_snapshot: t('security.capability_policy_snapshot'),
  }
  const label = (value: string) => capabilityLabels[value] ?? value.replaceAll('_', ' ')
  const value = (fact: CapabilityFact, field: 'support' | 'mode' | 'data_status') => {
    const raw = fact[field]
    if (raw === 'safety_disabled') return t('security.capabilitySafetyDisabled')
    if (raw === 'supported') return t('security.capabilitySupported')
    if (raw === 'unsupported') return t('security.capabilityUnsupported')
    if (raw === 'off') return t('security.capabilityOff')
    if (raw === 'warn') return t('security.capabilityWarn')
    if (raw === 'block') return t('security.capabilityBlock')
    if (raw === 'source_bound') return t('security.capabilitySourceBound')
    if (raw === 'approximate') return t('security.capabilityApproximate')
    if (raw === 'observed') return t('security.capabilityObserved')
    if (raw === 'never_synced') return t('security.capabilityNeverSynced')
    if (raw === 'fresh') return t('security.capabilityFresh')
    if (raw === 'stale') return t('security.capabilityStale')
    if (raw === 'error') return t('security.capabilityError')
    if (raw === 'unknown') return t('security.capabilityUnknown')
    if (raw === 'alert_only') return t('security.capabilityAlertOnly')
    return raw
  }
  return (
    <section aria-label={t('security.capabilityTitle')} className="space-y-3">
      <SectionHeader title={t('security.capabilityTitle')} />
      {query.isPending && <p className="text-[12px] text-[var(--muted-foreground)]" aria-busy="true">{t('security.capabilityLoading')}</p>}
      {query.isError && <Alert variant={"warning"}><AlertDescription>{t('security.capabilityUnavailable')}</AlertDescription></Alert>}
      {!query.isPending && !query.isError && facts.length === 0 && <Alert variant={"warning"}><AlertDescription>{t('security.capabilityNoData')}</AlertDescription></Alert>}
      {facts.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {[...grouped.entries()].map(([name, rows]) => (
            <details key={name} className="rounded-md border border-[var(--border)] bg-[var(--muted)] px-3 py-2">
              <summary className="cursor-pointer stripe-focus-ring text-[14px] font-[600]">
                {label(name)}
                {rows.some(fact => fact.data_status === 'error' || fact.data_status === 'stale') && <Badge variant="warning" className="ml-2">{t('security.capabilityNeedsReview')}</Badge>}
              </summary>
              <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {rows.map((fact) => (
                  <div key={`${fact.ecosystem ?? 'all'}-${fact.name}`} className="min-w-0 rounded-sm bg-[var(--background)] p-2 text-[12px]">
                    <div className="mb-1 font-[600]">{fact.ecosystem ? ecosystemLabel(fact.ecosystem) : t('security.capabilityOverall')}</div>
                    <div><span className="text-[var(--muted-foreground)]">{t('security.capabilitySupport')}: </span>{value(fact, 'support')}</div>
                    <div><span className="text-[var(--muted-foreground)]">{t('security.capabilityMode')}: </span>{value(fact, 'mode')}</div>
                    <div><span className="text-[var(--muted-foreground)]">{t('security.capabilityData')}: </span>{value(fact, 'data_status')}</div>
                    {fact.name === 'minimum_release_age' && fact.ecosystem === 'docker' && fact.support === 'safety_disabled' && (
                      <div className="mt-1 text-[var(--muted-foreground)]">{t('security.dockerAgeExcluded')}</div>
                    )}
                    {fact.last_success_at && <div className="text-[var(--muted-foreground)]">{t('security.capabilityLastSuccess')}: {formatTime(fact.last_success_at)}</div>}
                    {fact.recent_failure && <div className="break-words text-[var(--danger)]">{t('security.capabilityRecentFailure')}: {fact.recent_failure}</div>}
                  </div>
                ))}
              </div>
            </details>
          ))}
        </div>
      )}
    </section>
  )
}

// ─── Overview Tab ────────────────────────────────────────────────────

function OverviewTab() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()

  const query = useQuery({
    queryKey: ['admin', 'security', 'dashboard'],
    queryFn: ({ signal }) => adminApi.getSecurityDashboard({ signal }),
    refetchInterval: 60000,
    retry: false,
  })
  const { data } = query

  const scanMutation = useMutation({
    mutationFn: () => adminApi.triggerSecurityScan(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'security'] })
    },
  })

  const dashboard = data?.data
  const scanInProgress = scanMutation.isPending || dashboard?.scan_in_progress === true
  // Most severe first; any severity the API adds later sorts after the known ones.
  const severityDist = Object.entries(dashboard?.by_severity ?? {})
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => ({ severity, count }))
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
  const maxCount = Math.max(...severityDist.map((s) => s.count), 1)

  if (query.isPending) {
    return (
      <div aria-busy="true" className="space-y-12">
        <div aria-hidden="true">
        <div className="grid grid-cols-2 gap-6 py-2 lg:grid-cols-3 lg:gap-8">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="flex flex-col items-center gap-3">
              <Skeleton className="h-3 w-20 rounded" style={{ background: 'var(--muted)' }} />
              <Skeleton className="h-11 w-32 rounded" style={{ background: 'var(--muted)' }} />
            </div>
          ))}
        </div>
        </div>
      </div>
    )
  }

  if (query.isError && !data) {
    const normalized = getApiError(query.error)
    return <QueryErrorState message={normalized.status === 403 ? t('common.permissionDenied') : normalized.message} onRetry={() => { void query.refetch() }} />
  }

  return (
    <div className="space-y-6">
      {data && query.isRefetchError && <StaleDataNotice refreshing={query.isFetching} onRefresh={() => query.refetch()} />}
      {/* ── Scan summary: headline counts and the scan action share one card ── */}
      <Card data-security-summary className="gap-0 p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
            <h2 className="text-[13px] font-semibold text-foreground">{t('security.scanStatus')}</h2>
            <span className="text-muted-foreground">
              {t('security.lastScan')}: {dashboard?.last_scan_at ? formatTime(dashboard.last_scan_at, 'relative') : t('security.never')}
            </span>
          </div>
          {canWrite && (
            <Button
              variant="outline"
              onClick={() => scanMutation.mutate()}
              aria-busy={scanInProgress || undefined}
              disabled={scanInProgress}
            >
              <Icon name="radar" size="sm" />
              {scanInProgress ? t('security.scanning') : t('security.scanNow')}
            </Button>
          )}
        </div>
        {(scanMutation.isSuccess || scanMutation.isError) && (
          <div className="px-5 pt-3">
            {scanMutation.isSuccess && <Alert variant="success"><AlertDescription>{t('security.scanStarted')}</AlertDescription></Alert>}
            {scanMutation.isError && <Alert variant="destructive"><AlertDescription>{getApiError(scanMutation.error).status === 409 ? t('security.scanConflict') : getApiError(scanMutation.error).message}</AlertDescription></Alert>}
          </div>
        )}
        <div className="grid grid-cols-1 divide-y divide-[var(--border)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          <Link className="stripe-focus-ring px-5 py-4 no-underline hover:bg-muted" to={`${getAdminRouteHref('security')}?tab=vulnerabilities`}><Metric align="start" size={32} label={t('security.totalVulnerabilities')} value={String(dashboard?.total_vulnerabilities ?? 0)} /></Link>
          <div className="px-5 py-4"><Metric align="start" size={32} label={t('security.affectedPackages')} value={String(dashboard?.affected_packages ?? 0)} /></div>
          <Link className="stripe-focus-ring px-5 py-4 no-underline hover:bg-muted" to={`${getAdminRouteHref('security')}?tab=vulnerabilities&severity=critical`}><Metric align="start" size={32} label={t('security.criticalCount')} value={String(dashboard?.by_severity.critical ?? 0)} /></Link>
        </div>
        <p className="border-t border-[var(--border)] px-5 py-3 text-[12px] leading-5 text-muted-foreground">{t('security.advisoryScope')}</p>
      </Card>

      {/* ── Severity distribution ──────────────────── */}
      <Card data-security-severity className="gap-0 p-0">
        <h2 className="border-b border-[var(--border)] px-5 py-3 text-[13px] font-semibold">{t('security.severityDistribution')}</h2>
        {severityDist.length > 0 ? (
          <ul className="space-y-3 px-5 py-4">
            {severityDist.map((item) => (
              <li key={item.severity} data-severity={item.severity} className="grid grid-cols-[5.5rem_minmax(0,1fr)_3rem] items-center gap-3">
                <span className="flex items-center gap-2 text-[13px]">
                  <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: SEVERITY_COLOR[item.severity] ?? SEVERITY_COLOR.unknown }} />
                  {t(`security.${item.severity}`, { defaultValue: item.severity })}
                </span>
                <Meter value={item.count} max={maxCount} format={{ style: 'decimal' }} aria-label={`${t('security.totalVulnerabilities')} · ${t(`security.${item.severity}`, { defaultValue: item.severity })}`}>
                  <MeterTrack className="h-2">
                    <MeterIndicator style={{ background: SEVERITY_COLOR[item.severity] ?? SEVERITY_COLOR.unknown, minWidth: item.count > 0 ? '4px' : '0' }} />
                  </MeterTrack>
                </Meter>
                <span className="text-right font-mono text-[13px] tabular-nums">{item.count}</span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty style={{ minHeight: 140 }}><EmptyHeader><EmptyMedia variant="icon"><Icon name={"verified"} size="sm" /></EmptyMedia><EmptyTitle>{t('security.noVulnerabilities')}</EmptyTitle></EmptyHeader></Empty>
        )}
      </Card>
      <CapabilityOverview />
    </div>
  )
}

// ─── Vulnerabilities Tab ─────────────────────────────────────────────

function VulnerabilitiesTab() {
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
  const setPage = (page: number) => updateFilters({ vpage: String(page) })
  const perPage = 20

  const params: SecurityQuery = { page, per_page: perPage }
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
    {
      key: 'osv_id',
      label: t('security.osvId'),
      render: (v: unknown, row: SecurityVulnerability) => (
        <Button variant="link" className="h-auto min-h-10 p-0 text-left whitespace-normal" onClick={() => setSelected(row)}>{v as string}</Button>
      ),
    },
    {
      key: 'ecosystem',
      label: t('security.ecosystem'),
      render: (v: unknown) => (
        <div className="flex items-center gap-1.5">
          <EcosystemIcon type={v as EcosystemName} size={14} />
          <Badge variant="default">{typeof v === 'string' ? ecosystemLabel(v) : ''}</Badge>
        </div>
      ),
    },
    {
      key: 'package_name',
      label: t('security.package'),
      render: (v: unknown, row: SecurityVulnerability) => (
        <div className="max-w-sm"><span className="font-mono text-[14px]">{v as string}</span><p className="mt-1 line-clamp-2 text-[13px] text-muted-foreground">{row.summary}</p></div>
      ),
    },
    {
      key: 'severity',
      label: t('security.severity'),
      render: (v: unknown) => {
        const s = v as string
        const variant = SEVERITY_BADGE_MAP[s] || 'default'
        return <Badge variant={variant}>{s?.toUpperCase()}</Badge>
      },
    },
    {
      key: 'cvss_score',
      label: t('security.cvssScore'),
      render: (v: unknown) => (
        <span className="font-mono text-[12px] tabular-nums" style={{ color: 'var(--foreground)' }}>
          {v != null ? Number(v).toFixed(1) : '-'}
        </span>
      ),
    },
    {
      key: 'published_at',
      label: t('security.published'),
      render: (v: unknown) => (
        <span className="text-[12px] whitespace-nowrap" style={{ color: 'var(--muted-foreground)' }}>{formatDate(v as string)}</span>
      ),
    },
  ]

  function applySearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    updateFilters({ package: String(new FormData(event.currentTarget).get('package') ?? '').trim(), vpage: '1' })
  }

  return (
    <div className="space-y-4">
      {/* Filter bar */}
      <form data-security-vulnerability-filters className="flex flex-wrap items-end gap-3" onSubmit={applySearch}>
        <div className="w-40">
          <Field>
            <FieldLabel>{t('security.ecosystem')}</FieldLabel>
            <NativeSelect value={ecosystem} onChange={(e) => updateFilters({ ecosystem: e.target.value, vpage: '1' })}>
              <option value="">{t('all')}</option>
              {securityEcosystems.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>{candidate.label}</option>
              ))}
            </NativeSelect>
          </Field>
        </div>
        <div className="w-36">
          <Field>
            <FieldLabel>{t('security.severity')}</FieldLabel>
            <NativeSelect value={severity} onChange={(e) => updateFilters({ severity: e.target.value, vpage: '1' })}>
              <option value="">{t('all')}</option>
              {(['critical', 'high', 'medium', 'low', 'unknown'] satisfies SecuritySeverity[]).map((value) => (
                <option key={value} value={value}>{t(`security.${value}`)}</option>
              ))}
            </NativeSelect>
          </Field>
        </div>
        <div className="flex-1 min-w-[200px]">
          <Field>
            <FieldLabel>{t('security.packageSearch')}</FieldLabel>
            <Input className="font-mono"
              key={appliedSearch}
              name="package"
              defaultValue={appliedSearch}
              placeholder={t('security.searchPlaceholder')}
            />
          </Field>
        </div>
        <Button type="submit" size="sm">
          <Icon name="search" size="sm" />
          {t('search')}
        </Button>
      </form>

      {/* Table — bare (no Card wrap) */}
      {query.isPending ? (
        <div role="status" aria-busy="true" className="py-8 text-center text-[14px]" style={{ color: 'var(--muted-foreground)' }}>{t('loading')}</div>
      ) : query.isError && !data ? (
        <QueryErrorState message={getApiError(query.error).status === 403 ? t('common.permissionDenied') : getApiError(query.error).message} onRetry={() => { void query.refetch() }} />
      ) : (
        <div className="space-y-3">
        {data && query.isRefetchError && <StaleDataNotice refreshing={query.isFetching} onRefresh={() => query.refetch()} />}
        {items.length === 0 ? <Empty style={{ minHeight: 200 }}><EmptyHeader><EmptyMedia variant="icon"><Icon name={"verified"} size="sm" /></EmptyMedia><EmptyTitle>{t(appliedSearch || ecosystem || severity ? 'security.noMatchingAdvisories' : 'security.noVulnerabilities')}</EmptyTitle><EmptyDescription>{t('security.advisoryScope')}</EmptyDescription></EmptyHeader></Empty> : <><ul className="divide-y sm:hidden" aria-label={t('security.vulnerabilitiesTable')}>
          {items.map(item => <li key={item.id} className="py-4 space-y-2"><Button variant="link" className="h-auto min-h-10 p-0 whitespace-normal text-left break-all" onClick={() => setSelected(item)}>{item.package_name} · {item.osv_id}</Button><p className="text-[14px] text-muted-foreground break-words">{item.summary}</p><Badge variant={SEVERITY_BADGE_MAP[item.severity] ?? 'default'}>{t(`security.${item.severity}`)}</Badge></li>)}
        </ul><div className="hidden sm:block"><DataTable
          columns={columns}
          data={items.map((item) => ({ ...item }))}
          rowKey={(row) => row.id as number}
          ariaLabel={t('security.vulnerabilitiesTable')}
          minWidth={800}
        /></div></>}
        </div>
      )}

      <AdminPagination ready={query.isSuccess && !query.isFetching} page={page} pageSize={perPage} total={total} onPageChange={setPage} />
      <VulnerabilityDetails item={selected} onClose={() => setSelected(null)} />
    </div>
  )
}

// ─── Suggestions Tab ─────────────────────────────────────────────────

function SuggestionsTab() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()
  const [pageParams, setPageParams] = useSearchParams()
  const page = Math.max(1, Number.isSafeInteger(Number(pageParams.get('spage'))) ? Number(pageParams.get('spage')) : 1)
  const setPage = (page: number) => setPageParams(current => { const next = new URLSearchParams(current); if (page > 1) next.set('spage', String(page)); else next.delete('spage'); return next })
  const [dismissTarget, setDismissTarget] = useState<SecurityVulnerability | null>(null)
  const [selected, setSelected] = useState<SecurityVulnerability | null>(null)

  const query = useQuery({
    queryKey: ['admin', 'security', 'suggestions', { page }],
    queryFn: ({ signal }) => adminApi.listSuggestions({ page, per_page: 20 }, { signal }),
    retry: false,
  })
  const { data } = query

  const items = data?.data.items ?? []
  const total = data?.data.total ?? items.length

  const dismissMutation = useMutation({
    mutationFn: (vulnId: number) => adminApi.dismissSuggestion(vulnId),
    onSuccess: () => {
      setDismissTarget(null)
      queryClient.invalidateQueries({ queryKey: ['admin', 'security'] })
    },
  })

  function openDismiss(item: SecurityVulnerability) {
    dismissMutation.reset()
    setDismissTarget(item)
  }

  function closeDismiss() {
    if (dismissMutation.isPending) return
    setDismissTarget(null)
    dismissMutation.reset()
  }

  if (query.isPending) {
    return (
      <div aria-busy="true" className="space-y-4">
        <div aria-hidden="true" className="contents">
        {[...Array(3)].map((_, i) => (
          <Skeleton key={i} className="h-20 rounded" style={{ background: 'var(--muted)' }} />
        ))}
        </div>
      </div>
    )
  }

  if (query.isError && !data) {
    const normalized = getApiError(query.error)
    return <QueryErrorState message={normalized.status === 403 ? t('common.permissionDenied') : normalized.message} onRetry={() => { void query.refetch() }} />
  }

  return (
    <div className="space-y-3">
      {data && query.isRefetchError && <StaleDataNotice refreshing={query.isFetching} onRefresh={() => query.refetch()} />}
      {items.length > 0 && <Alert variant={"warning"}><AlertDescription>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>{t('security.manualRuleRequired')}</span>
          <Link
            to={getAdminRouteHref('rules')}
            className="stripe-focus-ring inline-flex min-h-10 shrink-0 items-center rounded-sm px-2 text-[12px] font-[600] text-[var(--brand-text)] no-underline hover:bg-[var(--accent)]"
          >
            {t('security.openPackageRules')}
          </Link>
        </div>
      </AlertDescription></Alert>}
      {items.length === 0 ? <Empty style={{ minHeight: 240 }}><EmptyHeader><EmptyMedia variant="icon"><Icon name={"verified"} size="sm" /></EmptyMedia><EmptyTitle>{t('security.noSuggestions')}</EmptyTitle></EmptyHeader></Empty> : <>
      <div>
        {items.map((item: SecurityVulnerability, idx: number) => {
          const severityVariant = SEVERITY_BADGE_MAP[item.severity] || 'default'
          const isActing = dismissMutation.isPending && dismissMutation.variables === item.id

          return (
            <div
              key={item.id}
              className="flex min-w-0 flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
              style={{ borderBottom: idx < items.length - 1 ? '1px solid var(--border)' : 'none' }}
            >
              <div className="flex-1 min-w-0">
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  <Button variant="link" className="h-auto min-h-10 p-0 text-left whitespace-normal" onClick={() => setSelected(item)}>{item.osv_id}</Button>
                  <Badge variant={severityVariant}>{item.severity?.toUpperCase()}</Badge>
                  {item.cvss_score != null && (
                    <span className="font-mono text-[12px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
                      CVSS {Number(item.cvss_score).toFixed(1)}
                    </span>
                  )}
                </div>
                <div className="mb-1 flex min-w-0 flex-wrap items-center gap-2">
                  {item.ecosystem && <EcosystemIcon type={item.ecosystem as EcosystemName} size={14} />}
                  <span className="min-w-0 break-all font-mono text-[13px]" style={{ color: 'var(--foreground)' }}>
                    {item.package_name}
                  </span>
                </div>
                <p className="text-[14px] leading-6 text-muted-foreground break-words">{item.summary}</p>
              </div>
              {canWrite && <div className="flex shrink-0 flex-wrap gap-2 self-end sm:self-start">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isActing}
                  onClick={() => openDismiss(item)}
                >
                  <Icon name="close" size="sm" />
                  {t('security.dismiss')}
                </Button>
              </div>}
            </div>
          )
        })}
      </div>

      </>}
      <AdminPagination ready={query.isSuccess && !query.isFetching} page={page} pageSize={20} total={total} onPageChange={setPage} />
      <VulnerabilityDetails item={selected} onClose={() => setSelected(null)} />
      <ConfirmActionDialog
        open={dismissTarget !== null}
        title={t('security.dismissTitle')}
        description={t('security.dismissImpact', { name: dismissTarget?.package_name ?? '' })}
        details={dismissTarget ? [
          { label: t('security.package'), value: dismissTarget.package_name, mono: true },
          { label: t('security.ecosystem'), value: ecosystemLabel(dismissTarget.ecosystem) },
          { label: t('security.osvId'), value: dismissTarget.osv_id, mono: true },
          {
            label: t('security.cvssScore'),
            value: Number(dismissTarget.cvss_score).toFixed(1),
            mono: true,
          },
        ] : []}
        cancelLabel={t('cancel')}
        confirmLabel={t('security.confirmDismiss')}
        pendingLabel={t('security.dismissing')}
        pending={dismissMutation.isPending}
        errorMessage={dismissMutation.isError ? getApiError(dismissMutation.error).message : null}
        onClose={closeDismiss}
        onConfirm={() => {
          if (!dismissTarget || !canWrite) return
          dismissMutation.mutate(dismissTarget.id)
        }}
      />
    </div>
  )
}

// ─── Import Tab ──────────────────────────────────────────────────────

function ImportTab() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const importInFlightRef = useRef(false)

  const importMutation = useMutation({
    mutationFn: (formData: FormData) => adminApi.importVulnerabilities(formData),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'security'] })
    },
    onSettled: () => { importInFlightRef.current = false },
  })

  function submitImport(file: File) {
    if (!canWrite || importInFlightRef.current) return
    importInFlightRef.current = true
    const formData = new FormData()
    formData.append('file', file)
    importMutation.mutate(formData)
  }

  function handleImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (file) submitImport(file)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  return (
    <section>
      <SectionHeader title={t('security.offlineImport')} hint={t('security.offlineImportDesc')} />
      {canWrite && <div
        data-security-import-dropzone
        className="rounded-sm p-6 text-center transition-colors duration-150"
        style={{
          border: '2px dashed var(--border)',
          background: 'var(--muted)',
        }}
        onDragOver={(e) => { e.preventDefault(); e.stopPropagation() }}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          const file = e.dataTransfer.files[0]
          if (file) submitImport(file)
        }}
        aria-busy={importMutation.isPending || undefined}
      >
        <Button variant="ghost"
          type="button"
          className="h-auto min-h-[40px] flex-col whitespace-normal px-4 py-2 text-muted-foreground"
          onClick={() => fileInputRef.current?.click()}
          disabled={importMutation.isPending}
        >
          <Icon name="upload_file" size="lg" />
          <span className="mt-2 text-[13px]">
            {importMutation.isPending ? t('security.importing') : t('security.dropOrClick')}
          </span>
        </Button>
        <label htmlFor="security-vulnerability-import" className="sr-only">
          {t('security.dropOrClick')}
        </label>
        <input
          id="security-vulnerability-import"
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          disabled={importMutation.isPending}
          onChange={handleImport}
          className="sr-only"
        />
      </div>}
      {importMutation.isSuccess && (
        <div className="mt-2"><Alert variant={"success"}><AlertDescription>
          <p>{t('security.importSuccess', { count: importMutation.data.data.imported })}</p>
          <p className="mt-1 text-[12px]">
            {t('security.importSummary', {
              received: importMutation.data.data.received,
              packages: importMutation.data.data.packages,
              duplicates: importMutation.data.data.duplicates,
              skipped: importMutation.data.data.skipped,
            })}
          </p>
        </AlertDescription></Alert></div>
      )}
      {importMutation.isError && (
        <div className="mt-2"><Alert variant={"destructive"}><AlertDescription>{getApiError(importMutation.error).message}</AlertDescription></Alert></div>
      )}
    </section>
  )
}

// ─── Main Security Page ──────────────────────────────────────────────

export default function Security() {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const serializedSearchParams = searchParams.toString()
  const requestedTab = searchParams.get('tab')
  const hasValidTab = ['overview', 'vulnerabilities', 'suggestions', 'import'].includes(requestedTab ?? '')
  const tab = hasValidTab
    ? requestedTab!
    : 'overview'
  const activeTabRef = useRef(tab)
  useEffect(() => {
    activeTabRef.current = tab
  }, [tab])
  useEffect(() => {
    if (requestedTab === null || hasValidTab) return
    const nextParams = new URLSearchParams(serializedSearchParams)
    nextParams.delete('tab')
    setSearchParams(nextParams, { replace: true })
  }, [hasValidTab, requestedTab, serializedSearchParams, setSearchParams])

  const views = [
    { key: 'overview', label: t('security.overview'), content: <OverviewTab /> },
    { key: 'vulnerabilities', label: t('security.vulnerabilities'), content: <VulnerabilitiesTab /> },
    { key: 'suggestions', label: t('security.suggestions'), content: <SuggestionsTab /> },
    { key: 'import', label: t('security.offlineImport'), content: <ImportTab /> },
  ]

  return (
    <AdminPage description={t('security.subtitle')}>
    <div className="space-y-6">
      <div className="max-w-xs">
          <Field>
            <FieldLabel>{t('security.view')}</FieldLabel>
            <NativeSelect
              value={tab}
              onChange={(event) => {
                const nextTab = event.target.value
                if (nextTab === activeTabRef.current) return
                activeTabRef.current = nextTab
                const nextParams = new URLSearchParams(searchParams)
                if (nextTab === 'overview') nextParams.delete('tab')
                else nextParams.set('tab', nextTab)
                setSearchParams(nextParams)
              }}
            >
              {views.map(view => <option key={view.key} value={view.key}>{view.label}</option>)}
            </NativeSelect>
          </Field>
      </div>
      {views.find(view => view.key === tab)?.content}
    </div>
    </AdminPage>
  )
}
