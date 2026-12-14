import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import BlocklistEcosystems from '@/admin/blocklist/BlocklistEcosystems'
import { syncAvailable, syncInFlight } from '@/admin/blocklist/syncStatus'
import { AdminPanel } from '@/admin/components/AdminPanel'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { ecosystemLabel, maliciousBlocklistEcosystems } from '@/admin/operatorEcosystems'
import { failureMessage } from '@/admin/security/queryFailure'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import type { BlocklistEcosystem, BlocklistSyncRequest } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'

import BlocklistActions from './BlocklistActions'
import BlocklistStatusPanel from './BlocklistStatusPanel'
import OverridesPanel from './OverridesPanel'
import { useOverrideEditor } from './useOverrideEditor'

// The dataset's sync per ecosystem (each downloads its data on first use and
// then checks for changes), Sync now and Full check, and the 24h-expiring
// false-positive overrides. Blocked requests show up in the events view
// (action = malware_blocked); this view is about the dataset and exemptions.
export default function BlocklistView() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { canWrite } = usePrincipal()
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
      // The sync runs in the background; refresh shortly after so its progress shows.
      setTimeout(() => qc.invalidateQueries({ queryKey: ['admin', 'blocklist'] }), 1500)
    },
  })
  const pendingSync: BlocklistSyncRequest | null = syncM.isPending ? syncM.variables ?? {} : null
  const requestSync = (request: BlocklistSyncRequest) => { syncM.reset(); syncM.mutate(request) }
  const st = statusQ.data
  // A disabled blocklist answers both reads with only {enabled: false}.
  const overrideList = overridesQ.data && 'items' in overridesQ.data ? overridesQ.data : undefined
  const overrides = overrideList?.items ?? []
  const now = overrideList?.now ? new Date(overrideList.now).getTime() : mountedAt
  const ecosystems = st?.enabled ? st.ecosystems : []
  const reported = new Set(ecosystems.map(ecosystem => ecosystem.ecosystem))
  const overrideEcosystems = maliciousBlocklistEcosystems.filter(ecosystem => reported.has(ecosystem.id))
  // A new override starts on the first dataset ecosystem this instance serves.
  const served = new Set(ecosystems.filter(ecosystem => ecosystem.state !== 'not_served').map(ecosystem => ecosystem.ecosystem))
  const defaultOverrideEcosystem = (overrideEcosystems.find(ecosystem => served.has(ecosystem.id)) ?? overrideEcosystems[0])?.id || ''
  // Isolated mode never downloads, nor does an instance serving no dataset ecosystem.
  const canSync = canWrite && !!st?.enabled && syncAvailable(st)
  const fullCheckLabel = fullCheckTarget?.ecosystem ? ecosystemLabel(fullCheckTarget.ecosystem.ecosystem) : ''
  const editor = useOverrideEditor({ ecosystems: overrideEcosystems, statusFailed: statusQ.isError })
  const stale = Boolean(statusQ.data) && statusQ.isRefetchError && <StaleDataNotice refreshing={statusQ.isFetching} onRefresh={() => statusQ.refetch()} />

  let dataset
  if (statusQ.isPending) dataset = <AdminPanel title={t('security.capability_malicious_blocklist')} flush><PanelLoading rows={6} head /></AdminPanel>
  else if (statusQ.isError && !st) dataset = <AdminPanel title={t('security.capability_malicious_blocklist')} flush><PanelError message={failureMessage(statusQ.error, t)} onRetry={() => { void statusQ.refetch() }} /></AdminPanel>
  else if (!st?.enabled) {
    dataset = (
      <AdminPanel title={t('security.capability_malicious_blocklist')} flush>
        {stale}
        {st ? <PanelEmpty icon="gpp_bad" title={t('quarantine.blocklist.disabled_title')} hint={t('quarantine.blocklist.disabled_hint') || undefined} /> : <PanelEmpty icon="gpp_bad" title={t('noData')} />}
      </AdminPanel>
    )
  } else {
    dataset = (
      <BlocklistStatusPanel
        status={st}
        syncError={syncM.isError && fullCheckTarget === null ? getApiError(syncM.error).message : null}
        requested={syncM.isSuccess}
        actions={canWrite && (
          <BlocklistActions
            canSync={canSync}
            pending={pendingSync}
            onAddOverride={() => editor.openCreate(defaultOverrideEcosystem)}
            onFullCheck={() => { syncM.reset(); setFullCheckTarget({}) }}
            onSync={() => requestSync({})}
          />
        )}
      >
        <BlocklistEcosystems ecosystems={ecosystems} canSync={canSync} pending={pendingSync} onSync={ecosystem => requestSync({ ecosystem })} onApplyDeletions={ecosystem => { syncM.reset(); setFullCheckTarget({ ecosystem }) }} />
      </BlocklistStatusPanel>
    )
  }

  return (
    <div className="space-y-3">
      {st?.enabled && stale}
      {st?.enabled && st.mode === 'warn' && <Notice tone="warning">{t('quarantine.blocklist.observe_warning')}</Notice>}
      {dataset}
      <OverridesPanel query={overridesQ} overrides={overrides} now={now} canWrite={canWrite} onRevoke={editor.openRevoke} />
      {editor.dialogs}
      <ConfirmActionDialog
        open={fullCheckTarget !== null && canWrite}
        title={fullCheckTarget?.ecosystem ? t('quarantine.blocklist.full_check_title_one', { ecosystem: fullCheckLabel }) : t('quarantine.blocklist.full_check_title')}
        description={fullCheckTarget?.ecosystem ? t('quarantine.blocklist.full_check_body_one', { ecosystem: fullCheckLabel, count: fullCheckTarget.ecosystem.held_deletions }) : t('quarantine.blocklist.full_check_body')}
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
