import { TableContainer, Table, TableHeader, TableRow, TableBody, TableHead, TableCell } from '@/components/ui/table'
import { isKnownEcosystemId } from '@/admin/operatorEcosystems'
import EcosystemChips from '@/admin/components/EcosystemChips'
import RefreshControl from '@/admin/components/RefreshControl'
import { parseEcosystemList, serializeEcosystemList } from '@/admin/listFilters'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from '@/components/ui/empty'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Field, FieldLabel } from '@/components/ui/field'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { getAdminRouteHref } from '@/admin/routes'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { adminApi } from '@/lib/api'
import { formatTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import EcosystemIcon from '@/components/EcosystemIcon'
import Icon from '@/components/Icon'

import { Input } from '@/components/ui/input'

import QueryErrorState from '@/components/QueryErrorState'
import { NativeSelect } from '@/components/ui/native-select'
import AdminPage from '@/admin/components/AdminPage'
import AdminPagination from '@/admin/components/AdminPagination'
import { useAppToast } from '@/components/Toast'
import { usePrincipal } from '@/hooks/usePrincipal'
import { getApiError } from '@/lib/apiError'
import { isAdminEcosystem, type BlocklistEcosystem, type BlocklistOverrideListResponse, type BlocklistSyncRequest, type QuarantineApproval, type MalwareOverride, type QuarantineApprovalListResponse, type QuarantineEvent, type QuarantineEventListResponse } from '@/lib/adminApi.types'
import { maliciousBlocklistEcosystems } from '@/admin/operatorEcosystems'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import BlocklistEcosystems from '@/admin/blocklist/BlocklistEcosystems'
import { formatInterval, syncAvailable, syncInFlight } from '@/admin/blocklist/syncStatus'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'

const ACTIONS = ['blocked', 'malware_blocked', 'tamper_detected', 'integrity_mismatch', 'served_eligible', 'bypassed', 'malware_bypassed', 'warned', 'malware_warned', 'approved', 'approval_revoked', 'override_created', 'override_revoked']
const PAGE_SIZE = 20

function actionBadge(action: string, t: (k: string) => string) {
  switch (action) {
    case 'blocked':
      return <Badge variant="destructive">{t('quarantine.action.blocked')}</Badge>
    case 'malware_blocked':
      return <Badge variant="destructive">{t('quarantine.action.malware_blocked')}</Badge>
    case 'tamper_detected':
      return <Badge variant="destructive">{t('quarantine.action.tamper_detected')}</Badge>
    case 'integrity_mismatch':
      return <Badge variant="warning">{t('quarantine.action.integrity_mismatch')}</Badge>
    case 'served_eligible':
      return <Badge variant="warning">{t('quarantine.action.served_eligible')}</Badge>
    case 'bypassed':
      return <Badge variant="success">{t('quarantine.action.bypassed')}</Badge>
    case 'malware_bypassed':
      return <Badge variant="warning">{t('quarantine.action.malware_bypassed')}</Badge>
    case 'warned':
      return <Badge variant="warning">{t('quarantine.action.warned')}</Badge>
    case 'malware_warned':
      return <Badge variant="warning">{t('quarantine.action.malware_warned')}</Badge>
    case 'approved':
      return <Badge variant="success">{t('quarantine.action.approved')}</Badge>
    case 'approval_revoked':
      return <Badge>{t('quarantine.action.approval_revoked')}</Badge>
    case 'override_created':
      return <Badge variant="warning">{t('quarantine.action.override_created')}</Badge>
    case 'override_revoked':
      return <Badge>{t('quarantine.action.override_revoked')}</Badge>
    default:
      return <Badge>{action}</Badge>
  }
}

export default function Quarantine() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { canWrite } = usePrincipal()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'approvals' ? 'approvals' : params.get('tab') === 'blocklist' ? 'blocklist' : 'events'
  const pageNumber = (value: string | null) => Math.max(1, Number.isSafeInteger(Number(value)) ? Number(value) : 1)
  const eventsPage = pageNumber(params.get('page'))
  const approvalsPage = pageNumber(params.get('approvals_page'))
  const ecoFilter = parseEcosystemList(params.get('ecosystem'), id => isKnownEcosystemId(id))
  const actionFilter = params.get('action') || 'all'
  const pkgSearch = params.get('package') || ''
  function updateParams(patch: Record<string, string>) {
    setParams(current => { const next = new URLSearchParams(current); for (const [key, value] of Object.entries(patch)) { if (value && value !== 'all' && !(key.endsWith('page') && value === '1')) next.set(key, value); else next.delete(key) } return next })
  }
  const setTab = (value: string) => updateParams({ tab: value === 'events' ? '' : value, draft: '', version: '' })
  const setEventsPage = (page: number) => updateParams({ page: String(page) })
  const setApprovalsPage = (page: number) => updateParams({ approvals_page: String(page) })

  const [revokeOpen, setRevokeOpen] = useState(false)
  const [revokeTarget, setRevokeTarget] = useState<QuarantineApproval | null>(null)
  const [revokeReason, setRevokeReason] = useState('')

  // ── Data ──────────────────────────────────────────────────────
  const eventsParams: Record<string, string | number> = { limit: PAGE_SIZE, offset: (eventsPage - 1) * PAGE_SIZE }
  const ecosystemParam = serializeEcosystemList(ecoFilter)
  if (ecosystemParam) eventsParams.ecosystem = ecosystemParam
  if (actionFilter !== 'all') eventsParams.action = actionFilter
  if (pkgSearch.trim()) eventsParams.package = pkgSearch.trim()

  const eventsQ = useQuery({
    queryKey: ['admin', 'quarantine', 'events', eventsParams],
    queryFn: async ({ signal }) => {
      const res = await adminApi.listQuarantineEvents(eventsParams, { signal })
      return res.data
    },
    enabled: tab === 'events',
    refetchInterval: 30_000,
    retry: false,
  })

  const approvalsQ = useQuery({
    queryKey: ['admin', 'quarantine', 'approvals', approvalsPage],
    queryFn: async ({ signal }) => {
      const res = await adminApi.listQuarantineApprovals({ limit: PAGE_SIZE, offset: (approvalsPage - 1) * PAGE_SIZE }, { signal })
      return res.data
    },
    enabled: tab === 'approvals',
    refetchInterval: 30_000,
    retry: false,
  })

  // ── Mutations ─────────────────────────────────────────────────
  const revokeM = useMutation({
    mutationFn: () =>
      adminApi.revokeQuarantineApproval(revokeTarget!.id, { reason: revokeReason.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'quarantine'] })
      if (approvalsPage > 1 && approvalsQ.data?.items.length === 1) setApprovalsPage(approvalsPage - 1)
      setRevokeOpen(false)
      setRevokeTarget(null)
      setRevokeReason('')
    },
  })

  // ── Render ────────────────────────────────────────────────────
  return (
    <AdminPage
      description={t('quarantine.subtitle')}
      actions={tab === 'blocklist' ? undefined : (
        <RefreshControl
          updatedAt={tab === 'events' ? eventsQ.dataUpdatedAt : approvalsQ.dataUpdatedAt}
          fetching={tab === 'events' ? eventsQ.isFetching : approvalsQ.isFetching}
          onRefresh={() => { void (tab === 'events' ? eventsQ.refetch() : approvalsQ.refetch()) }}
        />
      )}
    >
    <div className="space-y-6">
      <div className="max-w-xs">
          <Field>
            <FieldLabel>{t('quarantine.view')}</FieldLabel>
            <NativeSelect
              value={tab}
              onChange={(event) => {
                const value = event.target.value
                if (value === 'events' || value === 'approvals' || value === 'blocklist') setTab(value)
              }}
            >
              <option value="events">{t('quarantine.tab.events')}</option>
              <option value="approvals">{t('quarantine.tab.approvals')}</option>
              <option value="blocklist">{t('quarantine.tab.blocklist')}</option>
            </NativeSelect>
          </Field>
      </div>
      {tab === 'events' && <EventsTab key={pkgSearch}
        eventsQ={eventsQ}
        page={eventsPage}
        setPage={setEventsPage}
        ecoFilter={ecoFilter}
        setEcoFilter={ids => updateParams({ ecosystem: serializeEcosystemList(ids) ?? '', page: '1' })}
        actionFilter={actionFilter}
        setActionFilter={value => updateParams({ action: value, page: '1' })}
        pkgSearch={pkgSearch}
        setPkgSearch={value => updateParams({ package: value, page: '1' })}
      />}
      {tab === 'approvals' && <ApprovalsTab approvalsQ={approvalsQ} page={approvalsPage} setPage={setApprovalsPage} canWrite={canWrite} onRevoke={(row) => {
        revokeM.reset()
        setRevokeTarget(row)
        setRevokeReason('')
        setRevokeOpen(true)
      }} />}
      {tab === 'blocklist' && <BlocklistTab />}

      {/* Revoke dialog */}
        <Dialog open={revokeOpen} onOpenChange={(nextOpen) => { if (!nextOpen && !revokeM.isPending) setRevokeOpen(false) }} modal>
          <DialogContent style={{ maxWidth: 440 }} finalFocus={true} closeDisabled={revokeM.isPending}>
            <DialogTitle className="pr-10">{t('quarantine.revoke.title')}</DialogTitle>
            {revokeTarget && (
              <div className="space-y-4">
                <p className="text-[13px]" style={{ color: 'var(--muted-foreground)' }}>
                  {t('quarantine.revoke.body', { eco: revokeTarget.ecosystem, pkg: revokeTarget.package, ver: revokeTarget.version })}
                </p>
                <Field disabled={revokeM.isPending}>
                  <FieldLabel>{t('quarantine.col.reason')}</FieldLabel>
                  <Input
                    placeholder={t('quarantine.reason_placeholder')}
                    value={revokeReason}
                    onChange={(e) => setRevokeReason(e.target.value)}
                    disabled={revokeM.isPending}
                    autoFocus
                  />
                </Field>
                {revokeM.isError && <Alert variant={"destructive"}><AlertDescription>{getApiError(revokeM.error).message}</AlertDescription></Alert>}
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setRevokeOpen(false)} disabled={revokeM.isPending}>
                    {t('cancel')}
                  </Button>
                  <Button
                    variant="destructive"
                    onClick={() => revokeM.mutate()}
                    aria-busy={revokeM.isPending || undefined}
                    disabled={revokeReason.trim().length < 3 || revokeM.isPending || !canWrite}
                  >
                    {revokeM.isPending ? t('quarantine.revoke.submitting') : t('quarantine.revoke.submit')}
                  </Button>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>
    </div>
    </AdminPage>
  )
}

// ── Events tab ─────────────────────────────────────────────────────

function EventsTab(props: {
  eventsQ: UseQueryResult<QuarantineEventListResponse>
  page: number; setPage: (page: number) => void
  ecoFilter: string[]; setEcoFilter: (ids: string[]) => void
  actionFilter: string; setActionFilter: (v: string) => void
  pkgSearch: string; setPkgSearch: (v: string) => void
}) {
  const { t } = useTranslation()
  const data = props.eventsQ.data
  const items = data?.items ?? []
  const [searchDraft, setSearchDraft] = useState(props.pkgSearch)
  const [selected, setSelected] = useState<QuarantineEvent | null>(null)
  const { canWrite } = usePrincipal()
  const interventionHref = (event: QuarantineEvent, view: string) => `${getAdminRouteHref('quarantine')}?${new URLSearchParams({ tab: view, draft: '1', ecosystem: event.ecosystem, package: event.package, version: event.version })}`

  return (
    <div className="space-y-4">
      {/* Filter bar */}
      <form data-admin-filters className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center" onSubmit={event => { event.preventDefault(); props.setPkgSearch(searchDraft.trim()) }}>
        <div className="flex min-w-0 gap-2 sm:contents">
          <Input
            aria-label={t('quarantine.filter.package_placeholder')}
            placeholder={t('quarantine.filter.package_placeholder')}
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            className="min-w-0 flex-1 sm:w-[260px] sm:flex-none"
          />
          <Button type="submit" variant="outline" className="min-h-10 shrink-0 sm:order-last">{t('search')}</Button>
        </div>
        <div className="flex min-w-0 flex-col gap-2 sm:contents">
        <NativeSelect className="min-h-10 sm:min-h-9 sm:w-auto" aria-label={t('quarantine.col.action')} value={props.actionFilter} onChange={(event) => (props.setActionFilter)(event.target.value)}>
          {([
            { value: 'all', label: t('quarantine.filter.all_actions') },
            ...ACTIONS.map((a) => ({ value: a, label: t(`quarantine.action.${a}`) })),
          ]).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </NativeSelect>
        </div>
      </form>
      <EcosystemChips counts={data?.ecosystems} selected={props.ecoFilter} onChange={props.setEcoFilter} />

      {/* Table */}
      {props.eventsQ.isPending ? (
        <p aria-busy="true" className="text-[13px]" style={{ color: 'var(--muted-foreground)' }}><span aria-hidden="true">{t('loading')}</span></p>
      ) : props.eventsQ.isError && !props.eventsQ.data ? (
        <QueryErrorState message={getApiError(props.eventsQ.error).status === 403 ? t('common.permissionDenied') : getApiError(props.eventsQ.error).message} onRetry={() => { void props.eventsQ.refetch() }} />
      ) : (
        <div className="space-y-3">
        {Boolean(data) && props.eventsQ.isRefetchError && <Alert variant={"warning"}><AlertDescription><div className="flex flex-wrap items-center justify-between gap-3"><span>{t('now.staleData')}</span><Button type="button" variant="outline" size="sm" onClick={() => { void props.eventsQ.refetch() }}>{t('now.refresh')}</Button></div></AlertDescription></Alert>}
        {items.length === 0 ? <Empty style={{ minHeight: 160 }}><EmptyHeader><EmptyMedia variant="icon"><Icon name={"policy"} size="sm" /></EmptyMedia><EmptyTitle>{t('quarantine.events.empty_title')}</EmptyTitle>{t('quarantine.events.empty_hint') && <EmptyDescription>{t('quarantine.events.empty_hint')}</EmptyDescription>}</EmptyHeader></Empty> : (
        <>
        <ul
          aria-label={t('quarantine.events.table')}
          data-quarantine-mobile-list="events"
          className="divide-y divide-[var(--border)] sm:hidden"
        >
          {items.map((ev) => (
            <li key={ev.id} className="space-y-3 py-4 first:pt-0">
              <div className="flex min-w-0 items-start justify-between gap-3">
                <MobilePackageIdentity
                  ecosystem={ev.ecosystem}
                  packageName={ev.package}
                  version={ev.version}
                />
                <div className="shrink-0">{actionBadge(ev.action, t)}</div>
              </div>
              <Button variant="link" className="p-0 min-h-10" onClick={() => setSelected(ev)}>{t('quarantine.eventDetails')}</Button>
              <MobileMetadata
                entries={[
                  { label: t('quarantine.col.reason'), value: ev.reason },
                  { label: t('quarantine.col.time'), value: formatTime(ev.created_at), mono: true },
                ]}
              />
            </li>
          ))}
        </ul>
        <div className="hidden sm:block">
        <TableContainer label={t('quarantine.events.table')} minWidth={920}>
          <div className="rounded-md border" style={{ borderColor: 'var(--border)' }}>
            <Table className="w-full" style={{ borderCollapse: 'collapse' }}>
            <TableHeader style={{ background: 'var(--muted)' }}>
              <TableRow>
                <Th>{t('quarantine.col.time')}</Th>
                <Th>{t('quarantine.col.ecosystem')}</Th>
                <Th>{t('quarantine.col.package')}</Th>
                <Th>{t('quarantine.col.version')}</Th>
                <Th>{t('quarantine.col.action')}</Th>
                <Th>{t('quarantine.col.reason')}</Th>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((ev) => (
                <TableRow key={ev.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <Td rowHeader>
                    <span className="text-[12px] font-mono whitespace-nowrap" style={{ color: 'var(--muted-foreground)' }}>
                      {formatTime(ev.created_at)}
                    </span>
                  </Td>
                  <Td>
                    <div className="flex items-center gap-1.5">
                      {isAdminEcosystem(ev.ecosystem) && <EcosystemIcon type={ev.ecosystem} size={14} />}
                      <span className="text-[12px] font-mono">{ev.ecosystem}</span>
                    </div>
                  </Td>
                  <Td><Button variant="link" className="h-auto min-h-10 p-0 whitespace-normal text-left" onClick={() => setSelected(ev)}>{ev.package}</Button></Td>
                  <Td><span className="text-[13px] font-mono" style={{ color: 'var(--muted-foreground)' }}>{ev.version}</span></Td>
                  <Td>{actionBadge(ev.action, t)}</Td>
                  <Td>
                    <span className="text-[12px]" style={{ color: 'var(--muted-foreground)' }}>{ev.reason}</span>
                  </Td>
                </TableRow>
              ))}
            </TableBody>
            </Table>
          </div>
        </TableContainer>
        </div>
        </>
        )}
        <AdminPagination ready={props.eventsQ.isSuccess && !props.eventsQ.isFetching} page={props.page} pageSize={PAGE_SIZE} total={data?.total ?? 0} onPageChange={props.setPage} />
        </div>
      )}
      <Sheet open={selected !== null} onOpenChange={open => { if (!open) setSelected(null) }}>
        <SheetContent className="w-full overflow-y-auto sm:w-[520px]" finalFocus>
          <SheetHeader className="p-5 pr-14"><SheetTitle className="text-[18px]">{t('quarantine.eventDetails')}</SheetTitle></SheetHeader>
          {selected && <div className="space-y-5 px-5 pb-6 text-[14px] leading-6">
            <p className="font-mono break-all">{selected.ecosystem} / {selected.package}@{selected.version}</p>
            {actionBadge(selected.action, t)}
            <p className="whitespace-pre-wrap break-words">{selected.reason || '—'}</p>
            <dl className="space-y-3">
              <div><dt className="text-muted-foreground">{t('quarantine.col.time')}</dt><dd>{formatTime(selected.created_at)}</dd></div>
              {selected.threshold_seconds > 0 && <><div><dt className="text-muted-foreground">{t('quarantine.eventThreshold')}</dt><dd>{t('quarantine.seconds', { count: selected.threshold_seconds })}</dd></div><div><dt className="text-muted-foreground">{t('quarantine.eventAge')}</dt><dd>{selected.age_at_call_seconds > 0 ? t('quarantine.seconds', { count: selected.age_at_call_seconds }) : t('quarantine.ageUnavailable')}</dd></div></>}
              <div><dt className="text-muted-foreground">{t('quarantine.actor')}</dt><dd>{selected.actor_id ? `#${selected.actor_id}` : t('quarantine.systemActor')}</dd></div>
              {selected.client_ip && <div><dt className="text-muted-foreground">{t('quarantine.client')}</dt><dd className="font-mono">{selected.client_ip}</dd></div>}
            </dl>
            <p className="text-muted-foreground">{t('quarantine.historicalEvidence')}</p>
            {canWrite && selected.action === 'blocked' && <Button render={<Link to={interventionHref(selected, 'approvals')} />} nativeButton={false} role="link">{t('quarantine.approvals.create')}</Button>}
            {canWrite && selected.action === 'malware_blocked' && <Button render={<Link to={interventionHref(selected, 'blocklist')} />} nativeButton={false} role="link">{t('quarantine.blocklist.add_override')}</Button>}
          </div>}
        </SheetContent>
      </Sheet>
    </div>
  )
}

// ── Approvals tab ──────────────────────────────────────────────────

function ApprovalsTab(props: {
  approvalsQ: UseQueryResult<QuarantineApprovalListResponse>
  page: number; setPage: (page: number) => void
  canWrite: boolean
  onRevoke: (row: QuarantineApproval) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const toast = useAppToast()
  const [params, setParams] = useSearchParams()
  const [createOpen, setCreateOpen] = useState(params.get('draft') === '1')
  const [form, setForm] = useState({ ecosystem: params.get('ecosystem') || '', package: params.get('package') || '', version: params.get('version') || '', reason: '' })
  function closeCreate() { setCreateOpen(false); setParams(current => { const next = new URLSearchParams(current); next.delete('draft'); next.delete('version'); return next }, { replace: true }) }
  const capabilityQ = useQuery({
    queryKey: ['admin', 'capabilities', 'summary'],
    queryFn: ({ signal }) => adminApi.getCapabilitySummary({ signal }),
    enabled: props.canWrite,
    staleTime: 30_000,
    retry: false,
  })
  const activeEcosystems = (capabilityQ.data?.data.capabilities ?? [])
    .filter(fact => fact.name === 'minimum_release_age' && fact.support === 'supported'
      && (fact.mode === 'warn' || fact.mode === 'block') && fact.ecosystem)
    .map(fact => fact.ecosystem!)
  const createM = useMutation({
    mutationFn: () => adminApi.approveQuarantine({
      ecosystem: form.ecosystem,
      package: form.package.trim(),
      version: form.version.trim(),
      reason: form.reason.trim(),
    }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'quarantine'] })
      props.setPage(1)
      closeCreate()
      setForm({ ecosystem: '', package: '', version: '', reason: '' })
      toast.show({ tone: 'success', message: t('quarantine.approvals.createSuccess') })
    },
  })
  const data = props.approvalsQ.data
  const items = data?.items ?? []

  if (props.approvalsQ.isPending) {
    return <p aria-busy="true" className="text-[13px]" style={{ color: 'var(--muted-foreground)' }}><span aria-hidden="true">{t('loading')}</span></p>
  }
  if (props.approvalsQ.isError && !props.approvalsQ.data) {
    const normalized = getApiError(props.approvalsQ.error)
    return <QueryErrorState message={normalized.status === 403 ? t('common.permissionDenied') : normalized.message} onRetry={() => { void props.approvalsQ.refetch() }} />
  }
  return (
    <div className="space-y-3">
    {props.canWrite && capabilityQ.isError && (
      <Alert variant={"warning"}><AlertDescription>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>{t('quarantine.approvals.capabilityUnavailable')}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => { void capabilityQ.refetch() }}>
            {t('common.retry')}
          </Button>
        </div>
      </AlertDescription></Alert>
    )}
    {props.canWrite && !capabilityQ.isPending && !capabilityQ.isError && activeEcosystems.length === 0 && (
      <Alert variant={"info"}><AlertDescription>{t('quarantine.approvals.noActiveGate')}</AlertDescription></Alert>
    )}
    {props.canWrite && activeEcosystems.length > 0 && !capabilityQ.isError && (
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={() => {
          createM.reset()
          setForm({ ecosystem: activeEcosystems[0], package: '', version: '', reason: '' })
          setCreateOpen(true)
        }}>
          <Icon name="add" size="sm" />{t('quarantine.approvals.create')}
        </Button>
      </div>
    )}
    {Boolean(data) && props.approvalsQ.isRefetchError && <Alert variant={"warning"}><AlertDescription><div className="flex flex-wrap items-center justify-between gap-3"><span>{t('now.staleData')}</span><Button type="button" variant="outline" size="sm" onClick={() => { void props.approvalsQ.refetch() }}>{t('now.refresh')}</Button></div></AlertDescription></Alert>}
    {items.length === 0 ? (
      <Empty style={{ minHeight: 160 }}><EmptyHeader><EmptyMedia variant="icon"><Icon name={"verified"} size="sm" /></EmptyMedia><EmptyTitle>{t('quarantine.approvals.empty_title')}</EmptyTitle>{t('quarantine.approvals.empty_hint') && <EmptyDescription>{t('quarantine.approvals.empty_hint')}</EmptyDescription>}</EmptyHeader></Empty>
    ) : (
    <>
    <ul
      aria-label={t('quarantine.approvals.table')}
      data-quarantine-mobile-list="approvals"
      className="divide-y divide-[var(--border)] sm:hidden"
    >
      {items.map((row) => (
        <li key={row.id} className="space-y-3 py-4 first:pt-0">
          <div className="flex min-w-0 items-start justify-between gap-3">
            <MobilePackageIdentity
              ecosystem={row.ecosystem}
              packageName={row.package}
              version={row.version}
            />
            <div className="shrink-0">{actionBadge('approved', t)}</div>
          </div>
          <MobileMetadata
            entries={[
              { label: t('quarantine.col.reason'), value: row.reason },
              { label: t('quarantine.col.created_at'), value: formatTime(row.created_at), mono: true },
            ]}
          />
          {props.canWrite && (
            <Button
              className="min-h-[40px] w-full"
              variant="destructive"
              onClick={() => props.onRevoke(row)}
            >
              <Icon name="undo" size="sm" /> {t('quarantine.revoke.cta')}
            </Button>
          )}
        </li>
      ))}
    </ul>
    <div className="hidden sm:block">
    <TableContainer label={t('quarantine.approvals.table')} minWidth={820}>
      <div className="rounded-md border" style={{ borderColor: 'var(--border)' }}>
        <Table className="w-full" style={{ borderCollapse: 'collapse' }}>
        <TableHeader style={{ background: 'var(--muted)' }}>
          <TableRow>
            <Th>{t('quarantine.col.created_at')}</Th>
            <Th>{t('quarantine.col.ecosystem')}</Th>
            <Th>{t('quarantine.col.package')}</Th>
            <Th>{t('quarantine.col.version')}</Th>
            <Th>{t('quarantine.col.reason')}</Th>
            <Th>{' '}</Th>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((row) => (
            <TableRow key={row.id} style={{ borderTop: '1px solid var(--border)' }}>
              <Td>
                <span className="text-[12px] font-mono whitespace-nowrap" style={{ color: 'var(--muted-foreground)' }}>
                  {formatTime(row.created_at)}
                </span>
              </Td>
              <Td>
                <div className="flex items-center gap-1.5">
                  {isAdminEcosystem(row.ecosystem) && <EcosystemIcon type={row.ecosystem} size={14} />}
                  <span className="text-[12px]">{ecosystemLabel(row.ecosystem)}</span>
                </div>
              </Td>
              <Td rowHeader><span className="text-[13px] font-mono">{row.package}</span></Td>
              <Td><span className="text-[13px] font-mono" style={{ color: 'var(--muted-foreground)' }}>{row.version}</span></Td>
              <Td><span className="text-[12px]" style={{ color: 'var(--muted-foreground)' }}>{row.reason}</span></Td>
              <Td>
                {props.canWrite && <Button size="sm" variant="destructive" onClick={() => props.onRevoke(row)}>
                  <Icon name="undo" size="sm" /> {t('quarantine.revoke.cta')}
                </Button>}
              </Td>
            </TableRow>
          ))}
        </TableBody>
        </Table>
      </div>
    </TableContainer>
    </div>
    </>
    )}
    <AdminPagination ready={props.approvalsQ.isSuccess && !props.approvalsQ.isFetching} page={props.page} pageSize={PAGE_SIZE} total={data?.total ?? 0} onPageChange={props.setPage} />
      {createOpen && !capabilityQ.isPending && !capabilityQ.isError && !activeEcosystems.includes(form.ecosystem) && <Alert variant="warning"><AlertDescription>{t('quarantine.approvals.noActiveGate')}</AlertDescription></Alert>}
      <Dialog open={createOpen && props.canWrite && !capabilityQ.isError && activeEcosystems.includes(form.ecosystem)} onOpenChange={nextOpen => { if (!nextOpen && !createM.isPending) closeCreate() }} modal>
        <DialogContent style={{ maxWidth: 440 }} finalFocus={true} closeDisabled={createM.isPending}>
          <DialogTitle className="pr-10">{t('quarantine.approvals.createTitle')}</DialogTitle>
          <form className="space-y-4" onSubmit={event => {
            event.preventDefault()
            if (!props.canWrite || !activeEcosystems.includes(form.ecosystem) || !form.package.trim()
              || !form.version.trim() || form.reason.trim().length < 3) return
            createM.mutate()
          }}>
            <Alert><AlertDescription>{t('quarantine.approvals.scope')}</AlertDescription></Alert>
            <Field disabled={createM.isPending}>
              <FieldLabel>{t('quarantine.col.ecosystem')}</FieldLabel>
              <NativeSelect value={form.ecosystem} disabled={createM.isPending} onChange={event => setForm({ ...form, ecosystem: event.target.value })}>
                {activeEcosystems.map(ecosystem => <option key={ecosystem} value={ecosystem}>{ecosystemLabel(ecosystem)}</option>)}
              </NativeSelect>
            </Field>
            <Field disabled={createM.isPending}>
              <FieldLabel>{t('quarantine.col.package')}</FieldLabel>
              <Input value={form.package} required disabled={createM.isPending} onChange={event => setForm({ ...form, package: event.target.value })} />
            </Field>
            <Field disabled={createM.isPending}>
              <FieldLabel>{t('quarantine.col.version')}</FieldLabel>
              <Input value={form.version} required disabled={createM.isPending} onChange={event => setForm({ ...form, version: event.target.value })} />
            </Field>
            <Field disabled={createM.isPending}>
              <FieldLabel>{t('quarantine.col.reason')}</FieldLabel>
              <Input value={form.reason} required minLength={3} disabled={createM.isPending} onChange={event => setForm({ ...form, reason: event.target.value })} />
            </Field>
            {createM.isError && <Alert variant={"destructive"}><AlertDescription>{getApiError(createM.error).message}</AlertDescription></Alert>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={createM.isPending} onClick={closeCreate}>{t('cancel')}</Button>
              <Button type="submit" aria-busy={createM.isPending || undefined} disabled={createM.isPending || !form.package.trim() || !form.version.trim() || form.reason.trim().length < 3}>{t('quarantine.approvals.create')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// ── Blocklist tab ──────────────────────────────────────────────────
//
// The dataset's sync, per ecosystem (each downloads its data on first use
// and then checks for changes), Sync now and Full check, and the
// 24h-expiring false-positive overrides. Blocked-request events show up in
// the Events tab (action = malware_blocked) — this tab is about the dataset
// and the exemptions, not the traffic.

function BlocklistTab() {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  const { canWrite } = usePrincipal()

  const [params, setParams] = useSearchParams()
  const [createOpen, setCreateOpen] = useState(params.get('draft') === '1')
  const [allVersions, setAllVersions] = useState(false)
  const [form, setForm] = useState({ ecosystem: params.get('ecosystem') || 'npm', package: params.get('package') || '', version: params.get('version') || '', reason: '' })
  function closeCreate() { setCreateOpen(false); setParams(current => { const next = new URLSearchParams(current); next.delete('draft'); next.delete('version'); return next }, { replace: true }) }
  const [revokeTarget, setRevokeTarget] = useState<MalwareOverride | null>(null)
  const [revokeReason, setRevokeReason] = useState('')
  const [mountedAt] = useState(() => Date.now())

  const [fullCheckTarget, setFullCheckTarget] = useState<{ ecosystem?: BlocklistEcosystem } | null>(null)

  const statusQ = useQuery({
    queryKey: ['admin', 'blocklist', 'status'],
    queryFn: async ({ signal }) => (await adminApi.getBlocklistStatus({ signal })).data,
    // A download in flight reports its progress, so poll faster meanwhile.
    refetchInterval: query => query.state.data?.enabled && syncInFlight(query.state.data) ? 3_000 : 15_000,
    retry: false,
  })
  const overridesQ = useQuery({
    queryKey: ['admin', 'blocklist', 'overrides'],
    queryFn: async ({ signal }) => (await adminApi.listBlocklistOverrides({ signal })).data,
    refetchInterval: 30_000,
    retry: false,
  })

  const syncM = useMutation({
    mutationFn: (request: BlocklistSyncRequest) => adminApi.triggerBlocklistSync(request),
    onSuccess: () => {
      setFullCheckTarget(null)
      // The sync runs in the background; refresh the status shortly after so
      // its progress shows while the operator is still looking.
      setTimeout(() => qc.invalidateQueries({ queryKey: ['admin', 'blocklist'] }), 1500)
    },
  })
  const pendingSync: BlocklistSyncRequest | null = syncM.isPending ? syncM.variables ?? {} : null
  const requestSync = (request: BlocklistSyncRequest) => { syncM.reset(); syncM.mutate(request) }
  const createM = useMutation({
    mutationFn: async () => (await adminApi.createBlocklistOverride({ ...form, package: form.package.trim(), version: allVersions ? '' : form.version.trim(), reason: form.reason.trim() })).data,
    onSuccess: (created) => {
      qc.setQueryData<BlocklistOverrideListResponse>(['admin', 'blocklist', 'overrides'], (current) => current ? {
        ...current,
        items: [...current.items.filter((item) => item.id !== created.id), created],
      } : { items: [created], now: created.created_at })
      qc.invalidateQueries({ queryKey: ['admin', 'quarantine'] })
      closeCreate()
      setAllVersions(false)
      setForm({ ecosystem: 'npm', package: '', version: '', reason: '' })
    },
  })
  const revokeM = useMutation({
    mutationFn: () => adminApi.revokeBlocklistOverride(revokeTarget!.id, { reason: revokeReason.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'blocklist'] })
      qc.invalidateQueries({ queryKey: ['admin', 'quarantine'] })
      setRevokeTarget(null)
      setRevokeReason('')
    },
  })

  const st = statusQ.data
  // A disabled blocklist answers both reads with only {enabled: false}.
  const overrideList = overridesQ.data && 'items' in overridesQ.data ? overridesQ.data : undefined
  const overrides = overrideList?.items ?? []
  const now = overrideList?.now ? new Date(overrideList.now).getTime() : mountedAt
  const ecosystems = st?.enabled ? st.ecosystems : []
  const reportedEcosystems = new Set(ecosystems.map(ecosystem => ecosystem.ecosystem))
  const overrideEcosystems = maliciousBlocklistEcosystems.filter(ecosystem => reportedEcosystems.has(ecosystem.id))
  // The status lists every dataset ecosystem; a new override starts on the
  // first one this instance serves.
  const servedEcosystems = new Set(ecosystems.filter(ecosystem => ecosystem.state !== 'not_served').map(ecosystem => ecosystem.ecosystem))
  const defaultOverrideEcosystem = (overrideEcosystems.find(ecosystem => servedEcosystems.has(ecosystem.id)) ?? overrideEcosystems[0])?.id || ''
  // Isolated mode never downloads, and nothing downloads for an instance that
  // serves no dataset ecosystem; the sync buttons stay disabled then.
  const canSync = canWrite && !!st?.enabled && syncAvailable(st)
  const fullCheckLabel = fullCheckTarget?.ecosystem ? ecosystemLabel(fullCheckTarget.ecosystem.ecosystem) : ''

  return (
    <div className="space-y-5">
      {/* Status card */}
      {statusQ.isPending ? (
        <p aria-busy="true" className="text-[13px]" style={{ color: 'var(--muted-foreground)' }}><span aria-hidden="true">{t('loading')}</span></p>
      ) : statusQ.isError && !statusQ.data ? (
        <QueryErrorState message={getApiError(statusQ.error).status === 403 ? t('common.permissionDenied') : getApiError(statusQ.error).message} onRetry={() => { void statusQ.refetch() }} />
      ) : (
        <div className="space-y-3">
          {statusQ.data && statusQ.isRefetchError && <Alert variant={"warning"}><AlertDescription><div className="flex flex-wrap items-center justify-between gap-3"><span>{t('now.staleData')}</span><Button type="button" variant="outline" size="sm" onClick={() => { void statusQ.refetch() }}>{t('now.refresh')}</Button></div></AlertDescription></Alert>}
          {st && !st.enabled ? (
            <Empty style={{ minHeight: 160 }}><EmptyHeader><EmptyMedia variant="icon"><Icon name={"gpp_bad"} size="sm" /></EmptyMedia><EmptyTitle>{t('quarantine.blocklist.disabled_title')}</EmptyTitle>{t('quarantine.blocklist.disabled_hint') && <EmptyDescription>{t('quarantine.blocklist.disabled_hint')}</EmptyDescription>}</EmptyHeader></Empty>
          ) : st ? (
      <>
      {st.mode === 'warn' && (
        <Alert variant={"warning"}><AlertDescription>{t('quarantine.blocklist.observe_warning')}</AlertDescription></Alert>
      )}
      <div className="rounded-md border p-4 space-y-3" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
        <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
          <StatusItem label={t('quarantine.blocklist.mode')}>
            <Badge variant={st.mode === 'warn' ? 'warning' : 'success'}>
              {st.mode === 'warn' ? t('quarantine.blocklist.mode_observe') : t('quarantine.blocklist.mode_enforce')}
            </Badge>
          </StatusItem>
          <StatusItem label={t('quarantine.blocklist.entries')}>
            <span className="text-[22px] font-mono font-[600] tabular-nums">{st.entry_count.toLocaleString(i18n.language)}</span>
          </StatusItem>
          <StatusItem label={t('quarantine.blocklist.interval')}>
            <span className="text-[13px] font-mono">{t('quarantine.blocklist.interval_value', { interval: formatInterval(st.sync_interval_seconds) })}</span>
          </StatusItem>
          {st.running && (
            <StatusItem label={t('quarantine.blocklist.sync')}>
              <Badge variant="secondary">{t('quarantine.blocklist.running')}</Badge>
            </StatusItem>
          )}
          <StatusItem label={t('quarantine.blocklist.source')}>
            <span className="break-all text-[12px] font-mono">{st.source || '—'}</span>
          </StatusItem>
          <StatusItem label={t('quarantine.blocklist.proxy')}>
            <span className="break-all text-[12px] font-mono">
              {!st.proxy_source ? '—' : st.proxy_source === 'direct' ? t('quarantine.blocklist.proxy_none') : st.proxy || '—'}
            </span>
            {st.proxy_source && st.proxy_source !== 'direct' && (
              <span className="text-[12px]" style={{ color: 'var(--muted-foreground)' }}>{t(`quarantine.blocklist.proxy_via.${st.proxy_source}`)}</span>
            )}
          </StatusItem>
          {canWrite && <div className="grid w-full grid-cols-1 gap-2 min-[400px]:grid-cols-3 sm:ml-auto sm:flex sm:w-auto">
            <Button className="min-h-[40px] sm:min-h-9" variant="outline" onClick={() => { createM.reset(); setAllVersions(false); setForm({ ecosystem: defaultOverrideEcosystem, package: '', version: '', reason: '' }); setCreateOpen(true) }}>
              <Icon name="add" size="sm" /> {t('quarantine.blocklist.add_override')}
            </Button>
            <Button className="min-h-[40px] sm:min-h-9" variant="outline" disabled={!canSync || pendingSync !== null} onClick={() => { syncM.reset(); setFullCheckTarget({}) }}>
              <Icon name="rule" size="sm" /> {t('quarantine.blocklist.full_check')}
            </Button>
            <Button className="min-h-[40px] sm:min-h-9" onClick={() => requestSync({})} aria-busy={(pendingSync !== null && !pendingSync.ecosystem && !pendingSync.full) || undefined} disabled={!canSync || pendingSync !== null}>
              <Icon name="sync" size="sm" /> {pendingSync !== null && !pendingSync.ecosystem && !pendingSync.full ? t('quarantine.blocklist.syncing') : t('quarantine.blocklist.sync_now')}
            </Button>
          </div>}
        </div>
        {st.offline ? (
          <Alert variant="info"><AlertDescription>{t('quarantine.blocklist.offline_notice')}</AlertDescription></Alert>
        ) : syncAvailable(st) ? (
          <p className="text-[12px] leading-5" style={{ color: 'var(--muted-foreground)' }}>{t('quarantine.blocklist.first_use', { interval: formatInterval(st.sync_interval_seconds) })}</p>
        ) : (
          <p className="text-[12px] leading-5" style={{ color: 'var(--muted-foreground)' }}>{t('quarantine.blocklist.none_served')}</p>
        )}
        {syncM.isError && fullCheckTarget === null && <Alert variant={"destructive"}><AlertDescription>{getApiError(syncM.error).message}</AlertDescription></Alert>}
        {syncM.isSuccess && <p role="status" className="text-[12px]" style={{ color: 'var(--ok-text)' }}>{t('quarantine.blocklist.requested')}</p>}
      </div>
      <BlocklistEcosystems
        ecosystems={ecosystems}
        canSync={canSync}
        pending={pendingSync}
        onSync={ecosystem => requestSync({ ecosystem })}
        onApplyDeletions={ecosystem => { syncM.reset(); setFullCheckTarget({ ecosystem }) }}
      />
      </>
          ) : <Empty style={{ minHeight: 160 }}><EmptyHeader><EmptyMedia variant="icon"><Icon name={"gpp_bad"} size="sm" /></EmptyMedia><EmptyTitle>{t('noData')}</EmptyTitle></EmptyHeader></Empty>}
        </div>
      )}

      {/* Overrides */}
      <div>
        <h3 className="text-[14px] font-[600] mb-2">{t('quarantine.blocklist.overrides_title')}</h3>
        <p className="text-[12px] mb-3" style={{ color: 'var(--muted-foreground)' }}>
          {t('quarantine.blocklist.overrides_hint')}
        </p>
        {overridesQ.isPending ? (
          <p aria-busy="true" className="text-[13px] text-[var(--muted-foreground)]"><span aria-hidden="true">{t('loading')}</span></p>
        ) : overridesQ.isError && !overridesQ.data ? (
          <QueryErrorState message={getApiError(overridesQ.error).status === 403 ? t('common.permissionDenied') : getApiError(overridesQ.error).message} onRetry={() => { void overridesQ.refetch() }} />
        ) : (
          <div className="space-y-3">
          {overridesQ.data && overridesQ.isRefetchError && <Alert variant={"warning"}><AlertDescription><div className="flex flex-wrap items-center justify-between gap-3"><span>{t('now.staleData')}</span><Button type="button" variant="outline" size="sm" onClick={() => { void overridesQ.refetch() }}>{t('now.refresh')}</Button></div></AlertDescription></Alert>}
          {overrides.length === 0 ? (
          <Empty style={{ minHeight: 160 }}><EmptyHeader><EmptyMedia variant="icon"><Icon name={"verified_user"} size="sm" /></EmptyMedia><EmptyTitle>{t('quarantine.blocklist.no_overrides_title')}</EmptyTitle>{t('quarantine.blocklist.no_overrides_hint') && <EmptyDescription>{t('quarantine.blocklist.no_overrides_hint')}</EmptyDescription>}</EmptyHeader></Empty>
        ) : (
          <>
          <ul
            aria-label={t('quarantine.blocklist.overrides_table')}
            data-quarantine-mobile-list="overrides"
            className="divide-y divide-[var(--border)] sm:hidden"
          >
            {overrides.map((row) => {
              const msLeft = new Date(row.expires_at).getTime() - now
              const expired = msLeft <= 0
              return (
                <li key={row.id} className="space-y-3 py-4 first:pt-0" style={{ opacity: expired ? 0.55 : 1 }}>
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <MobilePackageIdentity
                      ecosystem={row.ecosystem}
                      packageName={row.package}
                      version={row.version || t('quarantine.blocklist.all_versions')}
                    />
                    <div className="shrink-0">
                      {expired ? (
                        <Badge>{t('quarantine.blocklist.expired')}</Badge>
                      ) : (
                        <Badge variant="warning">{formatRemaining(msLeft)}</Badge>
                      )}
                    </div>
                  </div>
                  <MobileMetadata
                    entries={[
                      { label: t('quarantine.col.reason'), value: row.reason },
                      {
                        label: t('quarantine.blocklist.col_expires'),
                        value: expired ? t('quarantine.blocklist.expired') : formatRemaining(msLeft),
                        mono: !expired,
                      },
                    ]}
                  />
                  {canWrite && !expired && (
                    <Button
                      className="min-h-[40px] w-full"
                      variant="destructive"
                      onClick={() => { revokeM.reset(); setRevokeTarget(row); setRevokeReason('') }}
                    >
                      <Icon name="undo" size="sm" /> {t('quarantine.revoke.cta')}
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>
          <div className="hidden sm:block">
          <TableContainer label={t('quarantine.blocklist.overrides_table')} minWidth={760}>
            <div className="rounded-md border" style={{ borderColor: 'var(--border)' }}>
              <Table className="w-full" style={{ borderCollapse: 'collapse' }}>
              <TableHeader style={{ background: 'var(--muted)' }}>
                <TableRow>
                  <Th>{t('quarantine.col.ecosystem')}</Th>
                  <Th>{t('quarantine.col.package')}</Th>
                  <Th>{t('quarantine.col.version')}</Th>
                  <Th>{t('quarantine.col.reason')}</Th>
                  <Th>{t('quarantine.blocklist.col_expires')}</Th>
                  <Th>{' '}</Th>
                </TableRow>
              </TableHeader>
              <TableBody>
                {overrides.map((row) => {
                  const msLeft = new Date(row.expires_at).getTime() - now
                  const expired = msLeft <= 0
                  return (
                    <TableRow key={row.id} style={{ borderTop: '1px solid var(--border)', opacity: expired ? 0.55 : 1 }}>
                      <Td>
                        <div className="flex items-center gap-1.5">
                          {isAdminEcosystem(row.ecosystem) && <EcosystemIcon type={row.ecosystem} size={14} />}
                          <span className="text-[12px]">{ecosystemLabel(row.ecosystem)}</span>
                        </div>
                      </Td>
                      <Td rowHeader><span className="text-[13px] font-mono">{row.package}</span></Td>
                      <Td>
                        <span className="text-[13px] font-mono" style={{ color: 'var(--muted-foreground)' }}>
                          {row.version || t('quarantine.blocklist.all_versions')}
                        </span>
                      </Td>
                      <Td><span className="text-[12px]" style={{ color: 'var(--muted-foreground)' }}>{row.reason}</span></Td>
                      <Td>
                        {expired ? (
                          <Badge>{t('quarantine.blocklist.expired')}</Badge>
                        ) : (
                          <span className="text-[12px] font-mono tabular-nums" style={{ color: 'var(--warn-text)' }}>
                            {formatRemaining(msLeft)}
                          </span>
                        )}
                      </Td>
                      <Td>
                        {canWrite && !expired && (
                          <Button size="sm" variant="destructive" onClick={() => { revokeM.reset(); setRevokeTarget(row); setRevokeReason('') }}>
                            <Icon name="undo" size="sm" /> {t('quarantine.revoke.cta')}
                          </Button>
                        )}
                      </Td>
                    </TableRow>
                  )
                })}
              </TableBody>
              </Table>
            </div>
          </TableContainer>
          </div>
          </>
          )}
          </div>
        )}
      </div>

      {/* Create override dialog */}
      <Dialog open={createOpen && canWrite} onOpenChange={(nextOpen) => { if (!nextOpen && !createM.isPending) closeCreate() }} modal>
        <DialogContent style={{ maxWidth: 440 }} finalFocus={true} closeDisabled={createM.isPending}>
          <DialogTitle className="pr-10">{t('quarantine.blocklist.create_title')}</DialogTitle>
          <div className="space-y-4">
            <p className="text-[13px]" style={{ color: 'var(--muted-foreground)' }}>
              {t('quarantine.blocklist.create_body')}
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[auto_minmax(0,1fr)]">
              <NativeSelect className="min-h-10 sm:min-h-9 sm:w-auto" aria-label={t('quarantine.col.ecosystem')} value={form.ecosystem} onChange={(event) => ((v) => setForm({ ...form, ecosystem: v }))(event.target.value)} disabled={createM.isPending}>
                {(overrideEcosystems.map((ecosystem) => ({ value: ecosystem.id, label: ecosystem.label }))).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </NativeSelect>
              <Field disabled={createM.isPending}>
                <FieldLabel>{t('quarantine.col.package')}</FieldLabel>
                <Input
                  placeholder={t('quarantine.blocklist.package_placeholder')}
                  value={form.package}
                  onChange={(e) => setForm({ ...form, package: e.target.value })}
                  disabled={createM.isPending}
                />
              </Field>
            </div>
            <Field disabled={createM.isPending}>
              <FieldLabel>{t('quarantine.blocklist.versionScope')}</FieldLabel>
              <NativeSelect value={allVersions ? 'all' : 'exact'} disabled={createM.isPending} onChange={event => setAllVersions(event.target.value === 'all')}><option value="exact">{t('quarantine.blocklist.exactVersion')}</option><option value="all">{t('quarantine.blocklist.all_versions')}</option></NativeSelect>
            </Field>
            {allVersions && <Alert variant="warning"><AlertDescription>{t('quarantine.blocklist.allVersionImpact')}</AlertDescription></Alert>}
            <Field disabled={createM.isPending || allVersions}>
              <FieldLabel>{t('quarantine.col.version')}</FieldLabel>
              <Input className="font-mono"
                placeholder={t('quarantine.blocklist.exactVersion')}
                value={form.version}
                onChange={(e) => setForm({ ...form, version: e.target.value })}
                disabled={createM.isPending || allVersions}
              />
            </Field>
            <Field disabled={createM.isPending}>
              <FieldLabel>{t('quarantine.col.reason')}</FieldLabel>
              <Input
                placeholder={t('quarantine.reason_placeholder')}
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
                disabled={createM.isPending}
              />
            </Field>
            {createM.isError && <Alert variant={"destructive"}><AlertDescription>{getApiError(createM.error).message}</AlertDescription></Alert>}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={closeCreate} disabled={createM.isPending}>{t('cancel')}</Button>
              <Button
                onClick={() => createM.mutate()}
                aria-busy={createM.isPending || undefined}
                disabled={!form.package.trim() || (!allVersions && !form.version.trim()) || !overrideEcosystems.some(eco => eco.id === form.ecosystem) || statusQ.isError || form.reason.trim().length < 3 || createM.isPending || !canWrite}
              >
                {createM.isPending ? t('quarantine.blocklist.creating') : t('quarantine.blocklist.create_submit')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Revoke override dialog */}
      <Dialog open={!!revokeTarget} onOpenChange={(nextOpen) => { if (!nextOpen && !revokeM.isPending) setRevokeTarget(null) }} modal>
        <DialogContent style={{ maxWidth: 440 }} finalFocus={true} closeDisabled={revokeM.isPending}>
          <DialogTitle className="pr-10">{t('quarantine.revoke.title')}</DialogTitle>
          {revokeTarget && (
            <div className="space-y-4">
              <p className="text-[13px]" style={{ color: 'var(--muted-foreground)' }}>
                {t('quarantine.blocklist.revokeImpact', { eco: revokeTarget.ecosystem, pkg: revokeTarget.package, ver: revokeTarget.version || t('quarantine.blocklist.all_versions') })}
              </p>
              <Field disabled={revokeM.isPending}>
                <FieldLabel>{t('quarantine.col.reason')}</FieldLabel>
                <Input
                  placeholder={t('quarantine.reason_placeholder')}
                  value={revokeReason}
                  onChange={(e) => setRevokeReason(e.target.value)}
                  disabled={revokeM.isPending}
                  autoFocus
                />
              </Field>
              {revokeM.isError && <Alert variant={"destructive"}><AlertDescription>{getApiError(revokeM.error).message}</AlertDescription></Alert>}
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setRevokeTarget(null)} disabled={revokeM.isPending}>{t('cancel')}</Button>
                <Button
                  variant="destructive"
                  onClick={() => revokeM.mutate()}
                  aria-busy={revokeM.isPending || undefined}
                  disabled={revokeReason.trim().length < 3 || revokeM.isPending || !canWrite}
                >
                  {revokeM.isPending ? t('quarantine.revoke.submitting') : t('quarantine.revoke.submit')}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Full check confirmation */}
      <ConfirmActionDialog
        open={fullCheckTarget !== null && canWrite}
        title={fullCheckTarget?.ecosystem ? t('quarantine.blocklist.full_check_title_one', { ecosystem: fullCheckLabel }) : t('quarantine.blocklist.full_check_title')}
        description={fullCheckTarget?.ecosystem
          ? t('quarantine.blocklist.full_check_body_one', { ecosystem: fullCheckLabel, count: fullCheckTarget.ecosystem.held_deletions })
          : t('quarantine.blocklist.full_check_body')}
        cancelLabel={t('cancel')}
        confirmLabel={t('quarantine.blocklist.full_check_confirm')}
        pendingLabel={t('quarantine.blocklist.requesting')}
        confirmVariant="primary"
        pending={syncM.isPending}
        errorMessage={syncM.isError ? getApiError(syncM.error).message : null}
        onClose={() => { setFullCheckTarget(null); syncM.reset() }}
        onConfirm={() => requestSync(fullCheckTarget?.ecosystem ? { ecosystem: fullCheckTarget.ecosystem.ecosystem, full: true } : { full: true })}
      />
    </div>
  )
}

function StatusItem({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[12px] font-[500]" style={{ color: 'var(--muted-foreground)' }}>
        {label}
      </span>
      {children}
    </div>
  )
}

// formatRemaining renders "23h 59m" style countdowns for override TTL.
function formatRemaining(ms: number): string {
  const totalMin = Math.max(0, Math.floor(ms / 60_000))
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}

// ── Tiny shared helpers ────────────────────────────────────────────

function Th({ children }: { children: React.ReactNode }) {
  return (
    <TableHead className="text-left px-3 py-2.5">{children}</TableHead>
  )
}

function Td({ children, rowHeader }: { children: React.ReactNode; rowHeader?: boolean }) {
  return <TableCell rowHeader={rowHeader} className="px-3 py-2 align-middle">{children}</TableCell>
}

function MobilePackageIdentity(props: { ecosystem: string; packageName: string; version: string }) {
  return (
    <div className="flex min-w-0 items-start gap-2">
      {isAdminEcosystem(props.ecosystem) && (
        <span className="mt-0.5 shrink-0">
          <EcosystemIcon type={props.ecosystem} size={16} />
        </span>
      )}
      <div className="min-w-0">
        <p className="break-words font-mono text-[14px] font-[500]" style={{ color: 'var(--foreground)' }}>
          {props.packageName}
        </p>
        <p className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[12px]" style={{ color: 'var(--muted-foreground)' }}>
          <span>{props.ecosystem}</span>
          <span aria-hidden="true">·</span>
          <span className="break-all">{props.version}</span>
        </p>
      </div>
    </div>
  )
}

function MobileMetadata({ entries }: {
  entries: { label: string; value: React.ReactNode; mono?: boolean }[]
}) {
  return (
    <dl className="grid grid-cols-1 gap-2.5">
      {entries.map((entry) => (
        <div key={entry.label} className="min-w-0">
          <dt className="text-[12px] font-[600]" style={{ color: 'var(--muted-foreground)' }}>
            {entry.label}
          </dt>
          <dd
            className={`mt-0.5 break-words text-[13px] leading-[1.5] ${entry.mono ? 'font-mono tabular-nums' : ''}`}
            style={{ color: 'var(--muted-foreground)' }}
          >
            {entry.value || '—'}
          </dd>
        </div>
      ))}
    </dl>
  )
}
