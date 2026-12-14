import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { AdminPanel } from '@/admin/components/AdminPanel'
import Icon from '@/components/Icon'
import type { ClientConnection } from '@/lib/clientConnection'

import StepCode from './StepCode'

/** A numbered step as a panel: the number disc is decoration; the title alone names the region. */
function StepPanel({ step, title, lead, children }: { step?: number; title: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <AdminPanel
      title={<span className="connection-step-title">{step !== undefined && <span className="connection-number" aria-hidden="true">{step}</span>}{title}</span>}
      bodyClassName="connection-step-body"
    >
      {lead && <p className="connection-step-lead">{lead}</p>}
      {children}
    </AdminPanel>
  )
}

function DocsLink() {
  const { t } = useTranslation()
  return <Link to="/" target="_blank" rel="noreferrer" className="admin-link">{t('onboarding.connectionDocs')}<Icon name="arrow_forward" size="sm" /></Link>
}

interface ConnectionStepsProps {
  connection: ClientConnection
  managerName: string
  /** The observation is ready: the test command may be copied. */
  observing: boolean
  verificationFailed: boolean
}

/** 1 configure, 2 run a download, then notes: every command the flow has, in panels. */
export default function ConnectionSteps({ connection, managerName, observing, verificationFailed }: ConnectionStepsProps) {
  const { t } = useTranslation()
  const configuration = connection.configuration?.command ?? connection.configuration
  const temporary = connection.scope.id === 'temporary'
  const terminal = t(connection.shell === 'powershell' ? 'onboarding.terminalPowerShell' : 'onboarding.terminal')
  return (
    <div className="connection-instructions">
      <StepPanel
        step={1}
        title={t(temporary ? 'onboarding.temporarySource' : 'onboarding.configureManager', { manager: managerName })}
        lead={`${t('onboarding.runOnClient')} · ${t(connection.scope.labelKey)}`}
      >
        {configuration && <StepCode key={configuration.body} caption={connection.configuration?.command ? terminal : connection.configuration?.file}
          captionIsFile={!connection.configuration?.command}
          code={configuration.body} copyLabel={t('onboarding.copyConfiguration')} />}
        <p className="connection-note">{temporary || connection.configuration?.command ? t(connection.scope.hintKey) : t('onboarding.saveConfigFile', { file: connection.configuration?.file })}</p>
        <details className="connection-details">
          <summary>{t('onboarding.inspectConfig')}</summary>
          <p>{t(temporary ? 'onboarding.temporarySourcePrecedence' : 'onboarding.configPrecedence')}</p>
          {connection.verifyConfig && <StepCode key={connection.verifyConfig.body} caption={t('onboarding.terminal')} code={connection.verifyConfig.body} copyName={t('onboarding.inspectConfig')} />}
          {!connection.verifyConfig && connection.configuration && <p>{t('onboarding.inspectFile', { file: connection.configuration.file })}</p>}
          <p>{t('onboarding.nothingYet')}</p>
          <DocsLink />
        </details>
      </StepPanel>
      <StepPanel step={2} title={t(connection.test.purpose === 'metadata' ? 'onboarding.testMetadata' : 'onboarding.testDownload')} lead={t(connection.test.hintKey)}>
        {connection.test.command && <StepCode key={connection.test.command.body} caption={terminal}
          code={connection.test.command.body} copyLabel={t('onboarding.copyTest')}
          copyDisabled={!observing || verificationFailed} />}
        {!observing && <p role="status" className="connection-note">{t(verificationFailed ? 'onboarding.verificationUnavailable' : 'onboarding.preparing')}</p>}
        {connection.selection.ecosystem === 'docker' && <p className="connection-note">{t('onboarding.docker.clientNotes')}</p>}
        <details className="connection-details">
          <summary>{t('onboarding.cacheOptional')}</summary>
          {connection.test.hintKey === 'onboarding.testIsolatedArtifactHint' && <p>{t('onboarding.isolatedCacheRepeat')}</p>}
          <p>{t('onboarding.cacheConditions')}</p>
          {connection.test.purpose === 'metadata' && <p>{t('onboarding.metadataNext')}</p>}
          <DocsLink />
        </details>
      </StepPanel>
      {connection.notes.length > 0 && (
        <StepPanel title={t('quickstart.notesTitle')}>
          {connection.notes.map(note => (
            <div key={note.text} className="connection-notes-item">
              <p className="connection-note">{t(note.text)}</p>
              {note.body && <StepCode key={note.body} caption={note.file ?? t('onboarding.terminal')} captionIsFile={Boolean(note.file)} code={note.body}
                copyName={note.file ?? t('quickstart.notesTitle')} />}
            </div>
          ))}
        </StepPanel>
      )}
    </div>
  )
}
