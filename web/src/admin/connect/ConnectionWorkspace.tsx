import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import { AdminGrid } from '@/admin/components/AdminGrid'
import AdminPage from '@/admin/components/AdminPage'
import DockerBootstrap from '@/admin/components/DockerBootstrap'
import { getAdminRouteHref } from '@/admin/routes'
import { useConnectionVerification } from '@/admin/useConnectionVerification'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { adminApi } from '@/lib/api'
import type { OnboardingStatusResponse } from '@/lib/adminApi.types'
import type { ClientConnection } from '@/lib/clientConnection'
import { ONBOARDING_GATE_QUERY_KEY, ONBOARDING_SESSION_KEY, onboardingOutcomeKind, type OnboardingSession } from '@/lib/onboarding'
import { removeSessionStorage } from '@/lib/storage'

import ConnectionHealth from './ConnectionHealth'
import ConnectionSteps from './ConnectionSteps'
import VerificationPanel from './VerificationPanel'

type Destination = 'dashboard' | 'upstreams' | 'accessLogs'

/**
 * The connect flow's page: selectors and health on top, the steps (main)
 * beside the live verification result (side, sticky). It owns the
 * observation, the durable onboarding preference and every way out.
 */
export default function ConnectionWorkspace({ connection, restored, managerName, selectors, onRestart, observationId }: {
  connection: ClientConnection; restored: OnboardingSession | null; managerName: string
  /** The selector panel, given whether the page is leaving and the health notices to show in it. */
  selectors: (disabled: boolean, health: ReactNode) => ReactNode
  onRestart: () => void; observationId: string
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [leaving, setLeaving] = useState(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const verification = useConnectionVerification({
    ...connection.selection, configurationScope: connection.scope.id, shell: connection.shell,
    targetPackage: connection.test.targetPackage, targetVersion: connection.test.targetVersion,
  }, restored, observationId, leaving)
  const { session } = verification
  const completedRequest = useRef<string | null>(null)
  const save = useMutation({
    scope: { id: 'onboarding-preference' },
    mutationFn: (status: 'completed' | 'skipped') => adminApi.updateOnboardingStatus(status),
    onSuccess: response => queryClient.setQueryData<OnboardingStatusResponse>(ONBOARDING_GATE_QUERY_KEY,
      previous => previous ? { ...previous, status: response.data.status } : previous),
  })
  const complete = save.mutate
  const resetSave = save.reset
  useEffect(() => { resetSave() }, [observationId, resetSave])
  useEffect(() => {
    const request = session?.successfulDownload?.request_id
    const completion = request ? `${observationId}:${request}` : null
    if (!leaving && completion && completedRequest.current !== completion) {
      completedRequest.current = completion
      if (verification.data?.status !== 'completed') complete('completed')
    }
  }, [observationId, session?.successfulDownload?.request_id, verification.data?.status, complete, leaving])

  const leave = async (destination: Destination = 'dashboard') => {
    if (leaving) return
    setLeaving(true)
    await verification.stop()
    const durable = queryClient.getQueryData<OnboardingStatusResponse>(ONBOARDING_GATE_QUERY_KEY)?.status ?? verification.data?.status
    let status = durable === 'completed' || session?.successfulDownload ? 'completed' as const : 'skipped' as const
    try {
      if (durable !== status) status = (await save.mutateAsync(status)).data.status
    } catch { /* Optional onboarding preferences never trap an operator. */ }
    if (!mounted.current) return
    queryClient.setQueryData<OnboardingStatusResponse>(ONBOARDING_GATE_QUERY_KEY, previous => previous
      ? { ...previous, status }
      : { status, started_at: new Date().toISOString(), next_after_id: 0, events: [], has_more: false, delivery_events: [], next_delivery_after_id: '', deliveries_has_more: false })
    for (const area of ['overview', 'trends', 'now', 'dashboard']) {
      void queryClient.invalidateQueries({ queryKey: ['admin', area], refetchType: 'none' })
    }
    removeSessionStorage(ONBOARDING_SESSION_KEY)
    navigate(getAdminRouteHref(destination), { replace: true })
  }
  const latestRequest = session?.latestRequest
  const latestDelivery = session?.latestDelivery
  const latest = latestDelivery && (!latestRequest || Date.parse(latestDelivery.created_at) >= Date.parse(latestRequest.created_at))
    ? latestDelivery : latestRequest
  const outcome = latest ? onboardingOutcomeKind(latest) : null
  const deliveryFailed = latest === latestDelivery && latestDelivery && latestDelivery.dependency_kind === 'artifact' &&
    (latestDelivery.delivery_result === 'failed' || latestDelivery.delivery_result === 'cancelled' || latestDelivery.status_code >= 400)
  const failed = outcome === 'error' || deliveryFailed
  const blocked = outcome === 'blocked'
  const result = verification.isError ? 'verificationUnavailable'
    : !session ? 'preparing'
    : blocked ? 'requestBlocked'
    : failed ? 'requestFailed'
    : session.firstCacheHit ? 'cacheConfirmed'
    : session.successfulDownload ? 'artifactDelivered'
    : session.firstRequest ? 'relatedRequest'
    : 'waitingTitle'
  const success = Boolean(session?.successfulDownload)
  const resultEvent = blocked || failed ? latest : session?.firstCacheHit ?? session?.successfulDownload ?? latest
  const tone = verification.isError || blocked ? 'warning' : failed ? 'danger' : success ? 'success' : 'neutral'
  const hint = verification.isError ? 'pollError' : blocked ? 'blockedHint' : failed ? 'errorHint'
    : session?.firstCacheHit ? 'servedFromCache' : success ? 'downloadConfirmedHint' : session?.firstRequest ? 'requestOnlyHint' : 'waitingHint'
  const icon = verification.isError || blocked || failed ? 'warning' : success ? 'check_circle' : !session ? 'progress_activity' : 'radar'

  return (
    <AdminPage title={t('onboarding.title')} description={t('onboarding.subtitle')} actions={
      <Button variant="ghost" size="sm" onClick={() => { void leave() }} disabled={leaving}><Icon name="arrow_back" size="sm" />{t('onboarding.backOverview')}</Button>
    }>
      <div className="connection-page">
        <fieldset disabled={leaving} className="connection-fieldset">
          {selectors(leaving, <ConnectionHealth ecosystem={connection.selection.ecosystem} onNavigate={destination => { void leave(destination) }} />)}
        </fieldset>
        {connection.selection.ecosystem === 'docker' && <DockerBootstrap />}
        <AdminGrid layout="main-side" className="connection-workspace">
          <ConnectionSteps connection={connection} managerName={managerName} observing={Boolean(session)} verificationFailed={verification.isError} />
          <VerificationPanel
            result={result}
            hint={hint}
            tone={tone}
            icon={icon}
            session={session}
            success={success}
            event={resultEvent}
            notes={<>
              {resultEvent?.status_code === 206 && <p className="connection-note">{t('onboarding.partialDelivery')}</p>}
              <p className="connection-note">{t('onboarding.observationScope', { package: connection.test.targetPackage ?? managerName })}</p>
              {connection.selection.ecosystem === 'docker' && <p className="connection-note">{t('onboarding.testDockerHint')}</p>}
              {success && !session?.firstCacheHit && <p className="connection-note">{t('onboarding.cacheNext')}</p>}
              {save.isError && <p role="alert" className="connection-note connection-warning">{t('onboarding.saveError')}</p>}
            </>}
            actions={<>
              <Button variant="ghost" size="sm" disabled={leaving} onClick={onRestart}>{t('onboarding.restartCheck')}</Button>
              {(session?.firstRequest || success) && <Button variant="ghost" size="sm" disabled={leaving} onClick={() => { void leave('accessLogs') }}>{t('onboarding.viewAccessLogs')}</Button>}
              {save.isError && success && <Button variant="outline" size="sm" disabled={save.isPending || leaving} onClick={() => complete('completed')}>{t('common.retry')}</Button>}
              {verification.isError && <Button size="sm" onClick={() => { void verification.refetch() }} disabled={verification.isFetching}>{t('onboarding.retryVerification')}</Button>}
              <Button variant={success ? 'default' : 'ghost'} size="sm" className={success ? undefined : 'connection-return-unverified'} disabled={leaving} onClick={() => { void leave() }}>{t(success ? 'onboarding.viewOverview' : 'onboarding.returnUnverified')}<Icon name="arrow_forward" size="sm" /></Button>
            </>}
          />
        </AdminGrid>
      </div>
    </AdminPage>
  )
}
