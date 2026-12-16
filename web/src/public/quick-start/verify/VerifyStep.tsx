import './verify.css'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import DockerBootstrap from '@/admin/components/DockerBootstrap'
import SegmentedFilter from '@/admin/components/SegmentedFilter'
import { getAdminRouteHref } from '@/admin/routes'
import CodeBlock from '@/components/CodeBlock'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import type { OnboardingStatusResponse, OnboardingTerminalStatus } from '@/lib/adminApi.types'
import { adminApi } from '@/lib/api'
import { CLIENT_CONNECTION_LANGUAGES, getClientConnection, type ConnectionShell, type PipScope } from '@/lib/clientConnection'
import { ONBOARDING_SESSION_KEY, type OnboardingSession } from '@/lib/onboarding'
import { resolveServiceOrigin } from '@/lib/packageManagerConfig'
import { useSession } from '@/lib/session'
import { removeSessionStorage } from '@/lib/storage'

import type { VerifyClient } from '../verifyTarget'
import ConnectionHealth from './ConnectionHealth'
import { useConnectionVerification } from './useConnectionVerification'
import VerificationResult from './VerificationResult'
import { verifyOutcome } from './verifyOutcome'

/** A segmented choice of the check with its visible word; the group carries the same accessible name. */
function Choice<V extends string>({ label, value, options, onChange, hook }: {
  label: string; value: V; options: { value: V; label: string }[]; onChange: (value: V) => void; hook: `data-${string}`
}) {
  return (
    <div className="qs-verify-choice">
      <span aria-hidden="true">{label}</span>
      <SegmentedFilter label={label} value={value} options={options} onChange={onChange} itemHook={hook} />
    </div>
  )
}

/**
 * The first-client check for signed-in users (Quick Start's last step): the
 * test command for the tab's client, what could stop the request, and the
 * live result. A reload continues the observation it was on; a change of
 * scope or shell starts a new one. Writers mark onboarding done or skipped;
 * a verified download marks it done by itself.
 */
export default function VerifyStep({ client, restored }: { client: VerifyClient; restored: OnboardingSession | null }) {
  const { t } = useTranslation()
  const { canWrite } = useSession()
  const queryClient = useQueryClient()
  const endpoint = resolveServiceOrigin()
  const own = restored?.languageId === client.languageId && restored.managerId === client.managerId ? restored : null
  const [pipScope, setPipScope] = useState<PipScope>(client.pipScope ?? (own?.configurationScope === 'temporary' ? 'temporary' : 'user'))
  const [shell, setShell] = useState<ConnectionShell>(own?.shell === 'powershell' ? 'powershell' : 'posix')
  const [attempt, setAttempt] = useState(0)
  const connection = useMemo(
    () => getClientConnection(client.languageId, client.managerId, endpoint, { pipScope, shell })!,
    [client.languageId, client.managerId, endpoint, pipScope, shell],
  )
  const { test } = connection
  const managerName = CLIENT_CONNECTION_LANGUAGES.find(language => language.id === client.languageId)
    ?.managers.find(manager => manager.id === client.managerId)?.name ?? client.managerId
  const observationId = [client.languageId, client.managerId, connection.scope.id, connection.shell, attempt].join(':')
  const resumes = own !== null && attempt === 0 && own.configurationScope === connection.scope.id && own.shell === connection.shell &&
    own.targetPackage === test.targetPackage && own.targetVersion === test.targetVersion
  const verification = useConnectionVerification({
    ...connection.selection, configurationScope: connection.scope.id, shell: connection.shell,
    targetPackage: test.targetPackage, targetVersion: test.targetVersion,
  }, resumes ? own : null, observationId)
  const { session } = verification
  const outcome = verifyOutcome(session, verification.isError)
  const restart = (apply?: () => void) => {
    removeSessionStorage(ONBOARDING_SESSION_KEY)
    setAttempt(value => value + 1)
    apply?.()
  }

  const [saved, setSaved] = useState<OnboardingStatusResponse['status'] | null>(null)
  const save = useMutation({
    scope: { id: 'onboarding-preference' },
    mutationFn: (status: OnboardingTerminalStatus) => adminApi.updateOnboardingStatus(status),
    onSuccess: response => {
      setSaved(response.data.status)
      // The Overview's connection guide reads usage; let it refresh on the next visit.
      for (const area of ['overview', 'trends', 'now', 'dashboard']) {
        void queryClient.invalidateQueries({ queryKey: ['admin', area], refetchType: 'none' })
      }
    },
  })
  const durable = saved ?? verification.data?.status
  const { mutate: complete, reset: resetSave } = save
  useEffect(() => { resetSave() }, [observationId, resetSave])
  const completedRequest = useRef<string | null>(null)
  const request = session?.successfulDownload?.request_id
  useEffect(() => {
    const completion = request ? `${observationId}:${request}` : null
    if (canWrite && completion && completedRequest.current !== completion) {
      completedRequest.current = completion
      if (durable !== 'completed') complete('completed')
    }
  }, [observationId, request, durable, complete, canWrite])

  if (!test.command) return null
  const docker = connection.selection.ecosystem === 'docker'
  const observing = Boolean(session)
  const terminal = t(connection.shell === 'powershell' ? 'quickstart.verify.terminalPowerShell' : 'quickstart.verify.terminal')
  const { success } = outcome
  const event = outcome.event
  return (
    <div className="qs-verify" data-verify-client={`${client.languageId}/${client.managerId}`}>
      {(client.managerId === 'pip' && !client.pipScope) || connection.shellOptions.length > 1 ? (
        <div className="qs-verify-choices">
          {client.managerId === 'pip' && !client.pipScope && (
            <Choice<PipScope> label={t('quickstart.verify.configurationScope')} value={pipScope} hook="data-verify-scope"
              options={[{ value: 'user', label: t('quickstart.verify.scopeUser') }, { value: 'temporary', label: t('quickstart.verify.scopeTemporary') }]}
              onChange={value => restart(() => setPipScope(value))} />
          )}
          {connection.shellOptions.length > 1 && (
            <Choice<ConnectionShell> label={t('quickstart.verify.shell')} value={shell} hook="data-verify-shell"
              options={[{ value: 'posix', label: t('quickstart.verify.shellPosix') }, { value: 'powershell', label: 'PowerShell' }]}
              onChange={value => restart(() => setShell(value))} />
          )}
        </div>
      ) : null}
      <ConnectionHealth ecosystem={connection.selection.ecosystem} />
      {docker && <DockerBootstrap />}
      <div className="qs-verify-command" data-verify-command>
        <p className="qs-verify-lead">
          <strong>{t(test.purpose === 'metadata' ? 'quickstart.verify.testMetadata' : 'quickstart.verify.testDownload')}</strong>
          {' '}{t(test.hintKey)}
        </p>
        {connection.scope.id === 'temporary' && <p className="qs-verify-note" data-verify-scope-hint>{t(connection.scope.hintKey)}</p>}
        <CodeBlock key={test.command.body} filename={terminal} code={test.command.body} language={test.command.lang}
          copyLabel={t('quickstart.verify.copyTest')} copyDisabled={!observing || verification.isError} flat />
        {!observing && <p role="status" className="qs-verify-note">{t(verification.isError ? 'quickstart.verify.verificationUnavailable' : 'quickstart.verify.preparing')}</p>}
        {docker && <p className="qs-verify-note">{t('quickstart.verify.docker.clientNotes')}</p>}
        <p data-open-package-routes className="qs-verify-note">{t('quickstart.verify.openPackageRoutes')}</p>
      </div>
      <VerificationResult
        outcome={outcome}
        session={session}
        notes={<>
          {event?.status_code === 206 && <p className="qs-verify-note">{t('quickstart.verify.partialDelivery')}</p>}
          <p className="qs-verify-note">{t('quickstart.verify.observationScope', { package: test.targetPackage ?? managerName })}</p>
          {test.hintKey === 'quickstart.verify.testIsolatedArtifactHint' && <p className="qs-verify-note">{t('quickstart.verify.isolatedCacheRepeat')}</p>}
          {docker && <p className="qs-verify-note">{t('quickstart.verify.testDockerHint')}</p>}
          {success && !session?.firstCacheHit && <p className="qs-verify-note">{t('quickstart.verify.cacheNext')}</p>}
          {save.isError && <p role="alert" className="qs-verify-note qs-verify-warning">{t('quickstart.verify.saveError')}</p>}
        </>}
        actions={<>
          <Button variant="ghost" size="sm" onClick={() => restart()}>{t('quickstart.verify.restartCheck')}</Button>
          {(session?.firstRequest || success) && (
            <Button role="link" nativeButton={false} variant="ghost" size="sm" render={<Link to={getAdminRouteHref('accessLogs')} />}>{t('quickstart.verify.viewAccessLogs')}</Button>
          )}
          {verification.isError && (
            <Button size="sm" onClick={() => { void verification.refetch() }} disabled={verification.isFetching}>{t('quickstart.verify.retryVerification')}</Button>
          )}
          {canWrite && durable === 'not_started' && (
            <Button variant="outline" size="sm" disabled={save.isPending} onClick={() => complete(success ? 'completed' : 'skipped')}>
              {t(success ? 'quickstart.verify.markDone' : 'quickstart.verify.skip')}
            </Button>
          )}
          {success && (
            <Button role="link" nativeButton={false} size="sm" render={<Link to={getAdminRouteHref('dashboard')} />}>
              {t('quickstart.verify.viewOverview')}<Icon name="arrow_forward" size="sm" />
            </Button>
          )}
        </>}
      />
    </div>
  )
}
