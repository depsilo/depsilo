import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'

import AdminPagination from '@/admin/components/AdminPagination'
import { ListPanel } from '@/admin/components/ListPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { failureMessage } from '@/admin/security/queryFailure'
import Icon from '@/components/Icon'
import { useAppToast } from '@/components/Toast'
import { Button } from '@/components/ui/button'
import { adminApi } from '@/lib/api'
import type { QuarantineApproval, QuarantineApprovalListResponse } from '@/lib/adminApi.types'

import ApprovalDialog, { type ApprovalForm } from './ApprovalDialog'
import ApprovalsTable from './ApprovalsTable'
import { QUARANTINE_PAGE_SIZE } from './quarantineView'

interface ApprovalsViewProps {
  approvalsQ: UseQueryResult<QuarantineApprovalListResponse>
  page: number; setPage: (page: number) => void
  canWrite: boolean
  onRevoke: (row: QuarantineApproval) => void
}

/** 年龄放行: recipe A; 新建放行 is offered only while some age gate is confirmed on. */
export default function ApprovalsView(props: ApprovalsViewProps) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const toast = useAppToast()
  const [params, setParams] = useSearchParams()
  const [createOpen, setCreateOpen] = useState(params.get('draft') === '1')
  const [form, setForm] = useState<ApprovalForm>({ ecosystem: params.get('ecosystem') || '', package: params.get('package') || '', version: params.get('version') || '', reason: '' })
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
    mutationFn: () => adminApi.approveQuarantine({ ecosystem: form.ecosystem, package: form.package.trim(), version: form.version.trim(), reason: form.reason.trim() }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'quarantine'] })
      props.setPage(1)
      closeCreate()
      setForm({ ecosystem: '', package: '', version: '', reason: '' })
      toast.show({ tone: 'success', message: t('quarantine.approvals.createSuccess') })
    },
  })
  const { approvalsQ } = props
  const data = approvalsQ.data
  const items = data?.items ?? []
  const gateKnown = props.canWrite && !capabilityQ.isPending && !capabilityQ.isError
  const canCreate = props.canWrite && activeEcosystems.length > 0 && !capabilityQ.isError

  let body
  if (approvalsQ.isPending) body = <PanelLoading rows={6} head />
  else if (approvalsQ.isError && !data) body = <PanelError message={failureMessage(approvalsQ.error, t)} onRetry={() => { void approvalsQ.refetch() }} />
  else if (items.length === 0) body = <PanelEmpty icon="verified" title={t('quarantine.approvals.empty_title')} hint={t('quarantine.approvals.empty_hint') || undefined} />
  else body = <ApprovalsTable items={items} canWrite={props.canWrite} onRevoke={props.onRevoke} />

  const loaded = !approvalsQ.isPending && !(approvalsQ.isError && !data)
  const notices = loaded ? [
    Boolean(data) && approvalsQ.isRefetchError && <StaleDataNotice key="stale" refreshing={approvalsQ.isFetching} onRefresh={() => approvalsQ.refetch()} />,
    props.canWrite && capabilityQ.isError && (
      <Notice key="gate-error" tone="warning" action={<Button type="button" variant="outline" size="sm" onClick={() => { void capabilityQ.refetch() }}>{t('common.retry')}</Button>}>
        {t('quarantine.approvals.capabilityUnavailable')}
      </Notice>
    ),
    gateKnown && activeEcosystems.length === 0 && <Notice key="no-gate" tone="info">{t('quarantine.approvals.noActiveGate')}</Notice>,
    createOpen && gateKnown && activeEcosystems.length > 0 && !activeEcosystems.includes(form.ecosystem) && <Notice key="draft-gate" tone="warning">{t('quarantine.approvals.noActiveGate')}</Notice>,
  ].filter(Boolean) : []

  return (
    <ListPanel
      label={t('quarantine.tab.approvals')}
      title={t('quarantine.tab.approvals')}
      toolbar={loaded && canCreate && (
        <Button type="button" size="sm" onClick={() => {
          createM.reset()
          setForm({ ecosystem: activeEcosystems[0], package: '', version: '', reason: '' })
          setCreateOpen(true)
        }}>
          <Icon name="add" size="sm" />{t('quarantine.approvals.create')}
        </Button>
      )}
      count={data ? t('quarantine.approvalCount', { count: data.total ?? 0 }) : undefined}
      notice={notices.length > 0 && <div className="space-y-2">{notices}</div>}
      footer={data && <AdminPagination ready={approvalsQ.isSuccess && !approvalsQ.isFetching} page={props.page} pageSize={QUARANTINE_PAGE_SIZE} total={data.total ?? 0} onPageChange={props.setPage} />}
    >
      {body}
      <ApprovalDialog
        open={createOpen && props.canWrite && !capabilityQ.isError && activeEcosystems.includes(form.ecosystem)}
        form={form}
        setForm={setForm}
        activeEcosystems={activeEcosystems}
        canWrite={props.canWrite}
        mutation={createM}
        onClose={closeCreate}
      />
    </ListPanel>
  )
}
