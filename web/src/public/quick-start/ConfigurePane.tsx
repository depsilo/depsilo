import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AdminPanel } from '@/admin/components/AdminPanel'
import CodeBlock from '@/components/CodeBlock'
import EcosystemIcon from '@/components/EcosystemIcon'
import Icon from '@/components/Icon'
import { LANGUAGES, managerAdapter, type ManagerConfig } from '@/lib/ecosystemData'
import { renderManagerNotes, renderManagerTemplate, resolveServiceOrigin } from '@/lib/packageManagerConfig'
import type { OnboardingSession } from '@/lib/onboarding'
import { languageNotServedReason, notServedReason, type NotServedReason } from '@/lib/servedEcosystems'

import { AIIntegrationSteps } from './AIIntegration'
import { ManagerNotes, NotServedNotice, PathsDisclosure } from './ConfigureParts'
import ManagerPicker, { AI_TAB } from './ManagerPicker'
import PyTorchIndexNotice from './PyTorchIndexNotice'
import StepHeading from './StepHeading'
import VerifyDisclosure from './VerifyDisclosure'
import { verifyClient } from './verifyTarget'

interface Props {
  languageId: string
  endpoint: string
  pytorchIndexPath?: string
  /**
   * The ecosystems this instance serves, by adapter name. A manager whose
   * adapter is missing, and the AI setup of a language none of whose
   * adapters is served, get how to enable it instead of commands or an agent
   * prompt that would fail; undefined shows every guide.
   */
  served?: ReadonlySet<string>
  /** The instance runs in isolated mode and serves PyPI alone. */
  isolated?: boolean
  /** The manager tab to open first (`/?verify=1`, a reload during a check); AI setup otherwise. */
  initialManagerId?: string
  /**
   * The first-client check that ends the guide when `enabled` (signed in):
   * open at first when asked, continuing a restored observation. It may be
   * enabled only after the session check, so `open` is read at mount.
   */
  verify?: { enabled: boolean; open: boolean; restored: OnboardingSession | null }
}

/** An ecosystem's pane: the manager picker, then numbered steps with copy-ready code. */
export default function ConfigurePane({ languageId, endpoint, pytorchIndexPath, served, isolated = false, initialManagerId, verify }: Props) {
  const { t } = useTranslation()
  const language = LANGUAGES.find(item => item.id === languageId)
  const [managerId, setManagerId] = useState<string>(initialManagerId ?? AI_TAB)
  // The check resumes (and scrolls into view) only on the tab it opened with,
  // until the visitor picks another tab; it stays open across tabs.
  const [verifyTab, setVerifyTab] = useState(initialManagerId)
  const [verifyOpen, setVerifyOpen] = useState(verify?.open ?? false)
  const selectManager = (id: string) => {
    setManagerId(id)
    setVerifyTab(undefined)
  }
  if (!language) return null
  const manager = language.managers.find(item => item.id === managerId) ?? language.managers[0]
  if (!manager) return null

  const resolvedEndpoint = resolveServiceOrigin(endpoint)
  const showAI = managerId === AI_TAB
  const aiTab: ManagerConfig = { ...manager, id: AI_TAB, name: t('quickstart.ai.tab'), hint: t('quickstart.ai.tabHint', { name: language.name }) }
  const pytorchClient = manager.id === 'uv' ? 'uv' : manager.id === 'pip' || manager.id === 'venv' ? 'pip' : null
  const fill = (source: string) => renderManagerTemplate(source, resolvedEndpoint)
  const notes = renderManagerNotes(manager.notes, resolvedEndpoint)
  // A manager tab needs its own route; AI setup, which hands every manager
  // of the language to the agent, needs one of them. Without it the tab says
  // how to enable the ecosystem instead of commands or an agent prompt for
  // routes that answer 404 ECOSYSTEM_NOT_SERVED (503 in isolated mode).
  const unservedReason: NotServedReason | null = showAI
    ? languageNotServedReason(language, served, isolated)
    : notServedReason(managerAdapter(language, manager), served, isolated)
  const unservedName = showAI || !manager.adapter ? language.name : manager.name
  const hasMethods = Boolean(manager.methods && manager.methods.length > 0)
  const client = verify?.enabled && !showAI ? verifyClient(language.id, manager.id) : null

  return (
    <AdminPanel
      title={<><EcosystemIcon type={language.iconAdapter} size={16} decorative />{t('quickstart.configureTitle', { name: language.name })}</>}
      data-quickstart-pane={language.id}
      className="qs-pane"
      bodyClassName="qs-pane-body"
    >
      <ManagerPicker managers={[aiTab, ...language.managers]} active={showAI ? AI_TAB : manager.id} onChange={selectManager} />

      {unservedReason ? (
        <div key={showAI ? AI_TAB : manager.id} className="manager-config-swap qs-steps">
          <NotServedNotice name={unservedName} reason={unservedReason} />
        </div>
      ) : showAI ? (
        <div key={AI_TAB} className="manager-config-swap qs-steps">
          <AIIntegrationSteps scope={{ id: language.id, name: language.name }} />
        </div>
      ) : (
        <div key={manager.id} className="manager-config-swap qs-steps">
          <section aria-labelledby="quickstart-config-step" className="qs-step">
            <StepHeading
              id="quickstart-config-step"
              number={1}
              title={t('quickstart.configStep')}
              description={t('quickstart.configStepSubtitle', { file: manager.persistent.file })}
            />
            <div className="qs-step-body">
              <CodeBlock
                filename={manager.persistent.file}
                code={fill(manager.persistent.body)}
                language={manager.persistent.lang}
                copyName={manager.persistent.file}
                flat
              />
              <PathsDisclosure paths={manager.paths} />
            </div>
          </section>

          {hasMethods && (
            <details className="config-disclosure qs-step qs-step-disclosure">
              <summary className="qs-step-summary list-none">
                <StepHeading inline number={2} title={t('quickstart.quickMethods')} description={t('quickstart.quickMethodsDescription')} />
                <span className="disclosure-chevron inline-flex"><Icon name="expand_more" size="sm" /></span>
              </summary>
              <div className="qs-step-body">
                {manager.methods?.map(method => (
                  <div key={`${method.label}-${method.body}`} className="qs-method">
                    <span className="qs-method-label">{t(method.label)}</span>
                    <CodeBlock code={fill(method.body)} language={method.lang} copyName={t(method.label)} flat />
                  </div>
                ))}
              </div>
            </details>
          )}

          <section aria-labelledby="quickstart-verify-step" className="qs-step">
            <StepHeading
              id="quickstart-verify-step"
              number={hasMethods ? 3 : 2}
              title={t('quickstart.verifyStep')}
              description={t('quickstart.verifyStepSubtitle')}
            />
            <div className="qs-step-body">
              <CodeBlock code={fill(manager.verify.body)} language={manager.verify.lang} copyName={t('quickstart.verifyStep')} flat />
            </div>
          </section>

          <ManagerNotes notes={notes} />

          {/* An isolated instance answers the PyTorch index with 503
              OFFLINE_NO_UPSTREAM; its stats report no extra index, and this
              guard covers a server that still does. */}
          {language.id === 'python' && pytorchClient && pytorchIndexPath && !isolated && (
            <PyTorchIndexNotice endpoint={resolvedEndpoint} path={pytorchIndexPath} client={pytorchClient} />
          )}

          {/* Signed in, the guide ends on the check Depsilo confirms itself,
              after every note, so verification stays the last step. */}
          {verify && client && (
            <VerifyDisclosure
              key={manager.id}
              number={hasMethods ? 4 : 3}
              client={client}
              open={verifyOpen}
              onOpenChange={setVerifyOpen}
              reveal={verify.open && verifyTab === manager.id}
              restored={verifyTab === manager.id ? verify.restored : null}
            />
          )}
        </div>
      )}
    </AdminPanel>
  )
}
