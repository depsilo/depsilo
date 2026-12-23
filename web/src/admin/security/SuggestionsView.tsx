import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'

import { PanelLink } from '@/admin/components/AdminPanel'
import AdminPagination from '@/admin/components/AdminPagination'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import { ListPanel } from '@/admin/components/ListPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { getAdminRouteHref } from '@/admin/routes'
import EcosystemIcon from '@/components/EcosystemIcon'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import type { SecurityVulnerability } from '@/lib/adminApi.types'
import { isEcosystemType } from '@/lib/ecosystemTypes'
import { getApiError } from '@/lib/apiError'

import { failureMessage } from './queryFailure'
import { SeverityWord } from './Severity'
import VulnerabilityDetails from './VulnerabilityDetails'

/**
 * 修复建议: a queue in one list panel. Each row leads with the package and
 * its severity, then the advisory id and summary; Dismiss sits at the right.
 * Blocking goes through a manual Package Rule (the notice says why).
 */
export default function SuggestionsView() {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()
  const [pageParams, setPageParams] = useSearchParams()
  const page = Math.max(1, Number.isSafeInteger(Number(pageParams.get('spage'))) ? Number(pageParams.get('spage')) : 1)
  const setPage = (next: number) => setPageParams(current => { const params = new URLSearchParams(current); if (next > 1) params.set('spage', String(next)); else params.delete('spage'); return params })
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
  function closeDismiss() {
    if (dismissMutation.isPending) return
    setDismissTarget(null)
    dismissMutation.reset()
  }

  let body
  if (query.isPending) body = <PanelLoading rows={3} />
  else if (query.isError && !data) body = <PanelError message={failureMessage(query.error, t)} onRetry={() => { void query.refetch() }} />
  else if (items.length === 0) body = <PanelEmpty icon="verified" title={t('security.noSuggestions')} />
  else body = (
    <ul className="admin-rows" aria-label={t('security.suggestions')}>
      {items.map(item => (
        <li key={item.id} data-suggestion={item.id} className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] leading-5 font-medium text-foreground">
                {isEcosystemType(item.ecosystem) && <EcosystemIcon type={item.ecosystem} size={14} />}
                <span className="min-w-0 [overflow-wrap:anywhere]">{item.package_name}</span>
              </span>
              <SeverityWord severity={item.severity} className="text-[12px] leading-[18px] text-foreground-2" />
              {item.cvss_score > 0 && <span className="text-[12px] leading-[18px] text-muted-foreground tabular-nums">CVSS {item.cvss_score.toFixed(1)}</span>}
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-[12px] leading-[18px] text-muted-foreground">
              <Button variant="link" className="h-auto min-h-0 p-0 font-mono text-[12px] leading-[18px] break-all whitespace-normal" onClick={() => setSelected(item)}>{item.osv_id}</Button>
              <span aria-hidden="true">·</span>
              <span>{ecosystemLabel(item.ecosystem)}</span>
            </div>
            <p className="sec-row-meta break-words">{item.summary}</p>
          </div>
          {canWrite && (
            <Button variant="ghost" size="sm" className="self-end sm:self-start" disabled={dismissMutation.isPending && dismissMutation.variables === item.id} onClick={() => { dismissMutation.reset(); setDismissTarget(item) }}>
              <Icon name="close" size="sm" />
              {t('security.dismiss')}
            </Button>
          )}
        </li>
      ))}
    </ul>
  )

  return (
    <ListPanel
      label={t('security.suggestions')}
      title={t('security.suggestions')}
      count={data ? total.toLocaleString(i18n.language) : undefined}
      notice={(
        <>
          {data && query.isRefetchError && <StaleDataNotice refreshing={query.isFetching} onRefresh={() => query.refetch()} />}
          {items.length > 0 && (
            <Notice tone="warning" className={data && query.isRefetchError ? 'mt-2' : undefined} action={<PanelLink to={getAdminRouteHref('rules')}>{t('security.openPackageRules')}</PanelLink>}>
              {t('security.manualRuleRequired')}
            </Notice>
          )}
        </>
      )}
      footer={<AdminPagination ready={query.isSuccess && !query.isFetching} page={page} pageSize={20} total={total} onPageChange={setPage} />}
    >
      {body}
      <VulnerabilityDetails item={selected} onClose={() => setSelected(null)} />
      <ConfirmActionDialog
        open={dismissTarget !== null}
        title={t('security.dismissTitle')}
        description={t('security.dismissImpact', { name: dismissTarget?.package_name ?? '' })}
        details={dismissTarget ? [
          { label: t('security.package'), value: dismissTarget.package_name },
          { label: t('security.ecosystem'), value: ecosystemLabel(dismissTarget.ecosystem) },
          { label: t('security.osvId'), value: dismissTarget.osv_id, mono: true },
          { label: t('security.cvssScore'), value: Number(dismissTarget.cvss_score).toFixed(1) },
        ] : []}
        cancelLabel={t('cancel')}
        confirmLabel={t('security.confirmDismiss')}
        pendingLabel={t('security.dismissing')}
        pending={dismissMutation.isPending}
        errorMessage={dismissMutation.isError ? getApiError(dismissMutation.error).message : null}
        onClose={closeDismiss}
        onConfirm={() => { if (dismissTarget && canWrite) dismissMutation.mutate(dismissTarget.id) }}
      />
    </ListPanel>
  )
}
