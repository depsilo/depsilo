import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import ConnectionWorkspace from '@/admin/connect/ConnectionWorkspace'
import SelectorPanel, { ConnectionSelect } from '@/admin/connect/ConnectionSelectors'
import { getAdminRouteHref } from '@/admin/routes'
import {
  CLIENT_CONNECTION_LANGUAGES, getClientConnection,
  type ConnectionShell, type PipScope,
} from '@/lib/clientConnection'
import { ONBOARDING_SESSION_KEY, parseOnboardingSession, type OnboardingSession } from '@/lib/onboarding'
import { resolveServiceOrigin } from '@/lib/packageManagerConfig'
import { readSessionStorage, removeSessionStorage } from '@/lib/storage'

import './ConnectProject.css'

function restoreSession(): OnboardingSession | null {
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  try {
    if (navigation?.type === 'reload' && new URL(navigation.name).pathname === getAdminRouteHref('connect')) {
      return parseOnboardingSession(readSessionStorage(ONBOARDING_SESSION_KEY))
    }
  } catch { /* Invalid navigation metadata starts a fresh observation. */ }
  removeSessionStorage(ONBOARDING_SESSION_KEY)
  return null
}

/**
 * 接入客户端: choose the client, configure it, run one download and watch
 * Depsilo confirm the request. A reload restores the observation it was on;
 * any other change of selection starts a new one.
 */
export default function ConnectProject() {
  const { t } = useTranslation()
  const [restored] = useState(restoreSession)
  const [selection, setSelection] = useState(() => ({
    languageId: restored?.languageId ?? 'python', managerId: restored?.managerId ?? 'pip',
    pipScope: (restored?.configurationScope === 'temporary' ? 'temporary' : restored?.configurationScope === 'venv' ? 'venv' : 'user') as PipScope,
    shell: (restored?.shell === 'powershell' ? 'powershell' : 'posix') as ConnectionShell,
  }))
  const [attempt, setAttempt] = useState(0)
  const endpoint = resolveServiceOrigin()
  const language = CLIENT_CONNECTION_LANGUAGES.find(language => language.id === selection.languageId)!
  const manager = language.managers.find(manager => manager.id === selection.managerId)!
  const connection = useMemo(() => getClientConnection(selection.languageId, selection.managerId, endpoint, selection)!, [selection, endpoint])
  const key = [selection.languageId, selection.managerId, connection.scope.id, connection.shell, attempt].join(':')
  const restoredMatches = restored?.languageId === selection.languageId && restored.managerId === selection.managerId &&
    restored.configurationScope === connection.scope.id && restored.shell === connection.shell &&
    restored.targetPackage === connection.test.targetPackage && restored.targetVersion === connection.test.targetVersion && attempt === 0
  const select = (next: typeof selection) => {
    removeSessionStorage(ONBOARDING_SESSION_KEY)
    setAttempt(value => value + 1)
    setSelection(next)
  }
  return (
    <ConnectionWorkspace observationId={key} connection={connection} restored={restoredMatches ? restored : null}
      managerName={manager.name} onRestart={() => { removeSessionStorage(ONBOARDING_SESSION_KEY); setAttempt(value => value + 1) }}
      selectors={(disabled, health) => <SelectorPanel endpoint={endpoint}
        health={health}
        fields={<>
          <ConnectionSelect label={t('onboarding.ecosystem')} value={selection.languageId} disabled={disabled}
            options={CLIENT_CONNECTION_LANGUAGES.map(language => ({ value: language.id, label: language.name }))} onValueChange={value => {
            const language = CLIENT_CONNECTION_LANGUAGES.find(language => language.id === value)!
            select({ ...selection, languageId: language.id, managerId: language.managers[0].id })
          }} />
          <ConnectionSelect label={t('onboarding.managerLabel')} value={selection.managerId} disabled={disabled}
            options={language.managers.map(manager => ({ value: manager.id, label: manager.name }))}
            onValueChange={value => select({ ...selection, managerId: value })} />
          {selection.managerId === 'pip' && <ConnectionSelect<PipScope> label={t('onboarding.configurationScope')} value={selection.pipScope} disabled={disabled}
            options={[{ value: 'temporary', label: t('onboarding.scopeTemporary') }, { value: 'user', label: t('onboarding.scopeUser') }, { value: 'venv', label: t('onboarding.scopeVenv') }]}
            onValueChange={value => select({ ...selection, pipScope: value })} />}
          {connection.shellOptions.length > 1 && <ConnectionSelect<ConnectionShell> label={t('onboarding.shell')} value={connection.shell} disabled={disabled}
            options={[{ value: 'posix', label: t('onboarding.shellPosix') }, { value: 'powershell', label: 'PowerShell' }]}
            onValueChange={value => select({ ...selection, shell: value })} />}
        </>} />} />
  )
}
