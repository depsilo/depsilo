import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'

import AdminPage from '@/admin/components/AdminPage'
import RefreshControl from '@/admin/components/RefreshControl'
import { parseEcosystemList, serializeEcosystemList } from '@/admin/listFilters'
import { isKnownEcosystemId } from '@/admin/operatorEcosystems'
import ApprovalsView from '@/admin/quarantine/ApprovalsView'
import BlocklistView from '@/admin/quarantine/BlocklistView'
import EventsView from '@/admin/quarantine/EventsView'
import { pageNumber, QUARANTINE_PAGE_SIZE, quarantineView, type QuarantineView } from '@/admin/quarantine/quarantineView'
import RevokeDialog from '@/admin/quarantine/RevokeDialog'
import SegmentedFilter from '@/admin/components/SegmentedFilter'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import type { QuarantineApproval } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'

/**
 * 隔离与拦截: the header band holds the security tabs, the refresh control
 * (events and approvals) and the view switcher (拦截事件 / 年龄放行 / 恶意包名单).
 * Filters and pages live in the search parameters, so every view survives a
 * reload and a shared link.
 */
export default function Quarantine() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { canWrite } = usePrincipal()
  const [params, setParams] = useSearchParams()
  const tab = quarantineView(params.get('tab'))
  const eventsPage = pageNumber(params.get('page'))
  const approvalsPage = pageNumber(params.get('approvals_page'))
  const ecoFilter = parseEcosystemList(params.get('ecosystem'), id => isKnownEcosystemId(id))
  const actionFilter = params.get('action') || 'all'
  const pkgSearch = params.get('package') || ''
  function updateParams(patch: Record<string, string>) {
    setParams(current => { const next = new URLSearchParams(current); for (const [key, value] of Object.entries(patch)) { if (value && value !== 'all' && !(key.endsWith('page') && value === '1')) next.set(key, value); else next.delete(key) } return next })
  }
  const setTab = (value: QuarantineView) => updateParams({ tab: value === 'events' ? '' : value, draft: '', version: '' })
  const setEventsPage = (page: number) => updateParams({ page: String(page) })
  const setApprovalsPage = (page: number) => updateParams({ approvals_page: String(page) })

  const [revokeTarget, setRevokeTarget] = useState<QuarantineApproval | null>(null)
  const [revokeReason, setRevokeReason] = useState('')

  const eventsParams: Record<string, string | number> = { limit: QUARANTINE_PAGE_SIZE, offset: (eventsPage - 1) * QUARANTINE_PAGE_SIZE }
  const ecosystemParam = serializeEcosystemList(ecoFilter)
  if (ecosystemParam) eventsParams.ecosystem = ecosystemParam
  if (actionFilter !== 'all') eventsParams.action = actionFilter
  if (pkgSearch.trim()) eventsParams.package = pkgSearch.trim()

  const eventsQ = useQuery({
    queryKey: ['admin', 'quarantine', 'events', eventsParams],
    queryFn: async ({ signal }) => (await adminApi.listQuarantineEvents(eventsParams, { signal })).data,
    enabled: tab === 'events',
    refetchInterval: 30_000,
    retry: false,
  })
  const approvalsQ = useQuery({
    queryKey: ['admin', 'quarantine', 'approvals', approvalsPage],
    queryFn: async ({ signal }) => (await adminApi.listQuarantineApprovals({ limit: QUARANTINE_PAGE_SIZE, offset: (approvalsPage - 1) * QUARANTINE_PAGE_SIZE }, { signal })).data,
    enabled: tab === 'approvals',
    refetchInterval: 30_000,
    retry: false,
  })
  const revokeM = useMutation({
    mutationFn: () => adminApi.revokeQuarantineApproval(revokeTarget!.id, { reason: revokeReason.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'quarantine'] })
      if (approvalsPage > 1 && approvalsQ.data?.items.length === 1) setApprovalsPage(approvalsPage - 1)
      setRevokeTarget(null)
      setRevokeReason('')
    },
  })

  const listQ = tab === 'events' ? eventsQ : approvalsQ
  return (
    <AdminPage
      description={t('quarantine.subtitle')}
      actions={(
        <>
          {tab !== 'blocklist' && (
            <RefreshControl updatedAt={listQ.dataUpdatedAt} fetching={listQ.isFetching} onRefresh={() => { void listQ.refetch() }} />
          )}
          <SegmentedFilter
            size="md"
            itemHook="data-view"
            data-view-switch
            label={t('quarantine.view')}
            value={tab}
            options={(['events', 'approvals', 'blocklist'] as const).map(value => ({ value, label: t(`quarantine.tab.${value}`) }))}
            onChange={setTab}
          />
        </>
      )}
    >
      <div className="space-y-3">
        {tab === 'events' && (
          <EventsView
            key={pkgSearch}
            eventsQ={eventsQ}
            page={eventsPage}
            setPage={setEventsPage}
            ecoFilter={ecoFilter}
            setEcoFilter={ids => updateParams({ ecosystem: serializeEcosystemList(ids) ?? '', page: '1' })}
            actionFilter={actionFilter}
            setActionFilter={value => updateParams({ action: value, page: '1' })}
            pkgSearch={pkgSearch}
            setPkgSearch={value => updateParams({ package: value, page: '1' })}
          />
        )}
        {tab === 'approvals' && (
          <ApprovalsView approvalsQ={approvalsQ} page={approvalsPage} setPage={setApprovalsPage} canWrite={canWrite} onRevoke={row => { revokeM.reset(); setRevokeTarget(row); setRevokeReason('') }} />
        )}
        {tab === 'blocklist' && <BlocklistView />}
        <RevokeDialog
          open={revokeTarget !== null}
          impact={revokeTarget ? t('quarantine.revoke.body', { eco: revokeTarget.ecosystem, pkg: revokeTarget.package, ver: revokeTarget.version }) : ''}
          reason={revokeReason}
          onReasonChange={setRevokeReason}
          pending={revokeM.isPending}
          errorMessage={revokeM.isError ? getApiError(revokeM.error).message : null}
          canWrite={canWrite}
          onClose={() => setRevokeTarget(null)}
          onConfirm={() => revokeM.mutate()}
        />
      </div>
    </AdminPage>
  )
}
