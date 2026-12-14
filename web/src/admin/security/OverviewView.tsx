import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { AdminGrid } from '@/admin/components/AdminGrid'
import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { KeyValueList } from '@/admin/components/KeyValueList'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { getAdminRouteHref } from '@/admin/routes'
import Icon from '@/components/Icon'
import Metric from '@/components/Metric'
import { Button } from '@/components/ui/button'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'
import { formatTime } from '@/lib/utils'

import { SnapshotValue } from './CapabilityCell'
import CapabilityPanels from './CapabilityPanels'
import { failureMessage } from './queryFailure'
import { SeverityReadout } from './Severity'
import { capabilityMatrix, severityRows } from './securityView'
import { useCapabilitySummary } from './useCapabilitySummary'

/**
 * The Security overview: 扫描状态 (three figures divided by rules, the scan
 * action in the header) beside 严重性分布 (bar + rows), then 运行时能力状态.
 */
export default function OverviewView() {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()
  const query = useQuery({
    queryKey: ['admin', 'security', 'dashboard'],
    queryFn: ({ signal }) => adminApi.getSecurityDashboard({ signal }),
    refetchInterval: 60000,
    retry: false,
  })
  const scanMutation = useMutation({
    mutationFn: () => adminApi.triggerSecurityScan(),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['admin', 'security'] }) },
  })

  const dashboard = query.data?.data
  // The policy snapshot is one overall fact: a readout row here, not a panel of its own.
  const snapshot = capabilityMatrix(useCapabilitySummary().data?.data.capabilities ?? []).snapshot
  const scanInProgress = scanMutation.isPending || dashboard?.scan_in_progress === true
  const rows = severityRows(dashboard?.by_severity)
  const number = (value: number | undefined) => (value ?? 0).toLocaleString(i18n.language)
  const failed = query.isError && !query.data
  const vulnerabilitiesHref = `${getAdminRouteHref('security')}?tab=vulnerabilities`

  const scanButton = canWrite && dashboard && (
    <Button variant="outline" size="xs" onClick={() => scanMutation.mutate()} aria-busy={scanInProgress || undefined} disabled={scanInProgress}>
      <Icon name="radar" size="sm" />
      {scanInProgress ? t('security.scanning') : t('security.scanNow')}
    </Button>
  )
  const lastScan = dashboard && (
    <span className="min-w-0 truncate text-[12px] leading-[18px] text-muted-foreground tabular-nums" title={dashboard.last_scan_at ? formatTime(dashboard.last_scan_at) : undefined}>
      {t('security.lastScan')}: {dashboard.last_scan_at ? formatTime(dashboard.last_scan_at, 'relative') : t('security.never')}
    </span>
  )

  if (failed) {
    return (
      <AdminPanel title={t('security.scanStatus')} flush data-security-summary>
        <PanelError message={failureMessage(query.error, t)} onRetry={() => { void query.refetch() }} />
      </AdminPanel>
    )
  }

  return (
    <div className="space-y-3">
      {query.data && query.isRefetchError && <StaleDataNotice refreshing={query.isFetching} onRefresh={() => query.refetch()} />}
      <AdminGrid layout="main-side">
        <AdminPanel title={t('security.scanStatus')} extra={lastScan} action={scanButton} flush data-security-summary bodyClassName="flex flex-col">
          {query.isPending ? <PanelLoading rows={3} /> : (
            <>
              {(scanMutation.isSuccess || scanMutation.isError) && (
                <div className="px-3 pt-2">
                  {scanMutation.isSuccess && <Notice tone="ok" role="status">{t('security.scanStarted')}</Notice>}
                  {scanMutation.isError && (
                    <Notice tone="danger">{getApiError(scanMutation.error).status === 409 ? t('security.scanConflict') : getApiError(scanMutation.error).message}</Notice>
                  )}
                </div>
              )}
              <div className="sec-metrics">
                <Link className="sec-metric" to={vulnerabilitiesHref}>
                  <Metric align="start" label={t('security.totalVulnerabilities')} value={number(dashboard?.total_vulnerabilities)} />
                </Link>
                <div><Metric align="start" label={t('security.affectedPackages')} value={number(dashboard?.affected_packages)} /></div>
                <Link className="sec-metric" to={`${vulnerabilitiesHref}&severity=critical`}>
                  <Metric align="start" label={t('security.criticalCount')} value={number(dashboard?.by_severity.critical)} valueTone={(dashboard?.by_severity.critical ?? 0) > 0 ? 'warn' : 'default'} />
                </Link>
              </div>
              {snapshot && (
                <div className="px-3 pb-1 shadow-[inset_0_1px_0_var(--divider)]">
                  <KeyValueList items={[{ id: 'snapshot', label: t('security.capability_policy_snapshot'), value: <SnapshotValue fact={snapshot} />, rowProps: { 'data-capability-fact': 'policy_snapshot' } }]} />
                </div>
              )}
              <p className="sec-panel-note mt-auto">{t('security.advisoryScope')}</p>
            </>
          )}
        </AdminPanel>
        <AdminPanel
          title={t('security.severityDistribution')}
          chip={rows.length > 0 ? <PanelChip>{number(dashboard?.total_vulnerabilities)}</PanelChip> : undefined}
          data-security-severity
          flush={!dashboard || rows.length === 0}
        >
          {query.isPending ? <PanelLoading rows={4} density="compact" /> : rows.length > 0 ? <SeverityReadout rows={rows} /> : (
            <PanelEmpty
              icon={dashboard?.last_scan_at ? 'verified' : 'radar'}
              title={dashboard?.last_scan_at ? t('security.noVulnerabilities') : t('overview.securityNotScanned')}
            />
          )}
        </AdminPanel>
      </AdminGrid>
      <CapabilityPanels />
    </div>
  )
}
