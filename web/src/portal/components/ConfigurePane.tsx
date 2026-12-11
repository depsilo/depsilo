import { Toggle } from '@/components/ui/toggle'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import CodeBlock from '@/portal/components/CodeBlock'
import EcosystemIcon from '@/components/EcosystemIcon'
import Icon from '@/components/Icon'
import { LANGUAGES, managerAdapter, managerHintKey, type ManagerConfig } from '@/lib/ecosystemData'
import { renderManagerNotes, renderManagerTemplate, resolveServiceOrigin } from '@/lib/packageManagerConfig'
import { languageNotServedReason, notServedReason, type NotServedReason } from '@/lib/servedEcosystems'
import { AIIntegrationSteps } from '@/portal/components/AIIntegration'
import PyTorchIndexNotice from '@/portal/components/PyTorchIndexNotice'
import StepHeading from '@/portal/components/StepHeading'

/** The picker's first tab: hand this ecosystem to a coding agent. */
const AI_TAB = 'ai'
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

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
  /**
   * When true, the parent surface owns the border and radius.
   */
  flush?: boolean
}

/** Says that this instance does not serve the ecosystem, and why or how to enable it. */
function NotServedNotice({ name, reason }: { name: string; reason: NotServedReason }) {
  const { t } = useTranslation()
  return (
    <section
      data-quickstart-not-served={reason}
      aria-labelledby="quickstart-not-served-title"
      className="rounded-md px-4 py-3"
      style={{ border: '1px solid var(--border)', background: 'var(--muted)' }}
    >
      <h4
        id="quickstart-not-served-title"
        className="m-0 flex items-center gap-2 text-[14px] font-[600] leading-[1.35] text-[var(--foreground)]"
      >
        <Icon name="info" size="sm" className="shrink-0 text-[var(--muted-foreground)]" />
        {t('quickstart.notServed.title', { name })}
      </h4>
      <p className="m-0 mt-1.5 max-w-[72ch] text-[13px] leading-[1.5] text-[var(--muted-foreground)]">
        {t(`quickstart.notServed.${reason}`)}
      </p>
    </section>
  )
}

function ManagerChoice({
  manager,
  active,
  onChange,
}: {
  manager: ManagerConfig
  active: boolean
  onChange: (id: string) => void
}) {
  return (
    <Toggle
      type="button"
      pressed={active}
      data-active={active ? 'true' : undefined}
      onPressedChange={() => onChange(manager.id)}
      className="manager-choice stripe-focus-ring active:scale-[0.97] min-h-[40px]"
      style={{
        display: 'flex',
        minWidth: 82,
        minHeight: 40,
        alignItems: 'center',
        justifyContent: 'center',
        padding: '6px 11px',
        background: active ? 'var(--card)' : 'transparent',
        border: '1px solid transparent',
        borderRadius: 6,
        boxShadow: active ? 'var(--shadow-surface)' : 'none',
        textAlign: 'center',
        cursor: 'pointer',
        transition: `background-color 140ms ${EASE}, box-shadow 140ms ${EASE}, color 140ms ${EASE}, transform 140ms ${EASE}`,
      }}
    >
      <span
        style={{
          color: active ? 'var(--brand-text)' : 'var(--foreground)',
          fontSize: 13,
          fontWeight: active ? 600 : 500,
          lineHeight: 1.25,
          whiteSpace: 'nowrap',
        }}
      >
        {manager.id === AI_TAB && <Icon name="lightbulb" size="sm" className="mr-1 inline-block align-[-3px]" />}
        {manager.name}
      </span>
    </Toggle>
  )
}

function ManagerPicker({
  managers,
  active,
  onChange,
}: {
  managers: ManagerConfig[]
  active: string
  onChange: (id: string) => void
}) {
  const { t } = useTranslation()
  const titleId = useId()
  const activeManager = managers.find(manager => manager.id === active) ?? managers[0]
  const activeHint = activeManager
    ? t(managerHintKey(activeManager.id), {
        defaultValue: activeManager.hint,
      })
    : ''

  return (
    <div role="group" aria-labelledby={titleId}>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <span
          id={titleId}
          className="text-[12px] font-[600] leading-[1.3] text-[var(--muted-foreground)]"
        >
          {t('quickstart.managerPickerLabel')}
        </span>
        <span className="text-[12px] tabular-nums text-[var(--muted-foreground)]">
          {t('quickstart.managerCount', { count: managers.filter(item => item.id !== AI_TAB).length })}
        </span>
      </div>
      <div
        className="manager-picker-viewport overflow-x-auto rounded-md p-1"
        style={{ background: 'var(--muted)' }}
      >
        <div
          className="grid gap-1"
          style={{
            gridTemplateColumns: `repeat(${managers.length}, minmax(82px, 1fr))`,
            minWidth: `max(100%, ${managers.length * 86}px)`,
          }}
        >
          {managers.map(manager => (
            <ManagerChoice
              key={manager.id}
              manager={manager}
              active={manager.id === active}
              onChange={onChange}
            />
          ))}
        </div>
      </div>
      <p
        data-manager-description
        className="mb-0 mt-2 text-[12px] leading-[1.5] text-[var(--muted-foreground)]"
      >
        {activeHint}
      </p>
    </div>
  )
}

function PathsCollapsible({ paths }: { paths: { os: string; path: string }[] }) {
  const { t } = useTranslation()

  return (
    <details
      className="config-disclosure overflow-hidden rounded-md"
      style={{
        border: '1px solid var(--border)',
        background: 'var(--card)',
      }}
    >
      <summary className="stripe-focus-ring flex min-h-10 cursor-pointer list-none items-center justify-between gap-2 rounded-md px-3 text-[13px] font-[500] text-[var(--muted-foreground)]">
        {t('quickstart.whereReadsFrom')}
        <span className="disclosure-chevron inline-flex">
          <Icon name="expand_more" size="sm" />
        </span>
      </summary>
      <div style={{ borderTop: '1px solid var(--border)', overflow: 'hidden' }}>
        {paths.map((path, index) => (
          <div
            key={`${path.os}-${path.path}`}
            className="grid grid-cols-1 gap-1 px-3 py-2 sm:grid-cols-[120px_minmax(0,1fr)] sm:items-center sm:gap-3"
            style={{
              borderBottom:
                index < paths.length - 1 ? '1px solid var(--border)' : 'none',
            }}
          >
            <span
              style={{
                color: 'var(--muted-foreground)',
                fontSize: 12,
                fontWeight: 600,
                whiteSpace: 'nowrap',
              }}
            >
              {path.os}
            </span>
            <span
              style={{
                overflow: 'hidden',
                color: 'var(--foreground)',
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={path.path}
            >
              {path.path}
            </span>
          </div>
        ))}
      </div>
    </details>
  )
}

export default function ConfigurePane({
  languageId,
  endpoint,
  pytorchIndexPath,
  served,
  isolated = false,
  flush = false,
}: Props) {
  const { t } = useTranslation()
  const language = LANGUAGES.find(item => item.id === languageId)
  const [managerId, setManagerId] = useState<string>(AI_TAB)

  if (!language) return null

  const resolvedEndpoint = resolveServiceOrigin(endpoint)

  const manager =
    language.managers.find(item => item.id === managerId) ?? language.managers[0]
  if (!manager) return null
  const showAI = managerId === AI_TAB
  const aiTab: ManagerConfig = {
    ...manager,
    id: AI_TAB,
    name: t('quickstart.ai.tab'),
    hint: t('quickstart.ai.tabHint', { name: language.name }),
  }

  const pytorchClient =
    manager.id === 'uv'
      ? 'uv'
      : manager.id === 'pip' || manager.id === 'venv'
        ? 'pip'
        : null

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

  return (
    <div
      data-quickstart-pane={language.id}
      className={flush ? '' : 'card'}
      style={{ display: 'flex', minWidth: 0, flex: 1, flexDirection: 'column' }}
    >
      <div
        className="flex min-h-[72px] items-center gap-3 px-4 py-3.5 sm:px-6"
        style={{ borderBottom: '1px solid var(--border)' }}
      >
        <span
          aria-hidden="true"
          style={{
            display: 'inline-flex',
            width: 38,
            height: 38,
            flex: '0 0 38px',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--brand-soft)',
            border: '1px solid var(--brand-border)',
            borderRadius: 8,
          }}
        >
          <EcosystemIcon type={language.iconAdapter} size={20} useColor />
        </span>
        <div style={{ minWidth: 0 }}>
          <h3
            className="m-0 font-display text-[clamp(20px,2vw,24px)] font-[600] leading-[1.15] text-[var(--foreground)]"
          >
            {t('quickstart.configureTitle', { name: language.name })}
          </h3>
        </div>
        <div
          className="ml-auto hidden min-w-0 max-w-[48%] items-center gap-2 rounded-md px-2.5 py-1.5 min-[640px]:flex"
          style={{ background: 'var(--muted)' }}
          title={resolvedEndpoint}
        >
          <Icon name="link" size="sm" className="shrink-0 text-[var(--muted-foreground)]" />
          <span className="sr-only">{t('quickstart.endpointLabel')}</span>
          <span className="truncate font-mono text-[12px] text-[var(--muted-foreground)]">
            {resolvedEndpoint}
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-7 p-4 sm:p-6 lg:p-7">
        <ManagerPicker
          managers={[aiTab, ...language.managers]}
          active={showAI ? AI_TAB : manager.id}
          onChange={setManagerId}
        />

        {unservedReason ? (
          <div key={showAI ? AI_TAB : manager.id} className="manager-config-swap flex flex-col gap-7">
            <NotServedNotice name={unservedName} reason={unservedReason} />
          </div>
        ) : showAI ? (
          <div key={AI_TAB} className="manager-config-swap flex flex-col gap-7">
            <AIIntegrationSteps scope={{ id: language.id, name: language.name }} />
          </div>
        ) : (
        <div key={manager.id} className="manager-config-swap flex flex-col gap-7">
          <section aria-labelledby="quickstart-config-step">
            <StepHeading
              id="quickstart-config-step"
              number={1}
              title={t('quickstart.configStep')}
              description={t('quickstart.configStepSubtitle', {
                file: manager.persistent.file,
              })}
            />
            <div className="flex flex-col gap-3">
              <CodeBlock
                filename={manager.persistent.file}
                code={fill(manager.persistent.body)}
                language={manager.persistent.lang}
                copyName={manager.persistent.file}
                flat
              />
              <PathsCollapsible paths={manager.paths} />
            </div>
          </section>

          {manager.methods && manager.methods.length > 0 && (
            <details className="config-disclosure border-y border-[var(--border)] py-2">
              {/* -mx-1 offsets the focus-ring padding so the step number
                  stays in the column of steps 01 and 03. */}
              <summary className="stripe-focus-ring -mx-1 flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-md px-1">
                <StepHeading
                  inline
                  number={2}
                  title={t('quickstart.quickMethods')}
                  description={t('quickstart.quickMethodsDescription')}
                />
                <span className="disclosure-chevron inline-flex">
                  <Icon name="expand_more" size="sm" />
                </span>
              </summary>
              <div className="flex flex-col gap-3 pb-2 pt-3">
                {manager.methods.map(method => (
                  <div key={`${method.label}-${method.body}`} className="flex flex-col gap-1">
                    <span className="px-0.5 text-[12px] font-[500] text-[var(--muted-foreground)]">
                      {t(method.label)}
                    </span>
                    <CodeBlock
                      code={fill(method.body)}
                      language={method.lang}
                      copyName={t(method.label)}
                      flat
                    />
                  </div>
                ))}
              </div>
            </details>
          )}

          <section aria-labelledby="quickstart-verify-step">
            <StepHeading
              id="quickstart-verify-step"
              number={manager.methods && manager.methods.length > 0 ? 3 : 2}
              title={t('quickstart.verifyStep')}
              description={t('quickstart.verifyStepSubtitle')}
            />
            <CodeBlock
              code={fill(manager.verify.body)}
              language={manager.verify.lang}
              copyName={t('quickstart.verifyStep')}
              flat
            />
          </section>

          {notes.length > 0 && (
            <section data-quickstart-notes aria-labelledby="quickstart-notes-title">
              <h4
                id="quickstart-notes-title"
                className="m-0 mb-2 text-[13px] font-[600] leading-[1.35] text-[var(--foreground)]"
              >
                {t('quickstart.notesTitle')}
              </h4>
              <ul className="m-0 flex list-none flex-col gap-3 p-0">
                {notes.map(note => (
                  <li key={note.text} className="flex flex-col gap-2">
                    <p className="m-0 max-w-[72ch] text-[13px] leading-[1.5] text-[var(--muted-foreground)]">
                      {t(note.text)}
                    </p>
                    {note.body && (
                      <CodeBlock
                        filename={note.file}
                        code={note.body}
                        language={note.lang}
                        copyName={note.file ?? t('quickstart.notesTitle')}
                        flat
                      />
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* An isolated instance answers the PyTorch index with 503
              OFFLINE_NO_UPSTREAM; its stats report no extra index, and this
              guard covers a server that still does. */}
          {language.id === 'python' && pytorchClient && pytorchIndexPath && !isolated && (
            <PyTorchIndexNotice
              endpoint={resolvedEndpoint}
              path={pytorchIndexPath}
              client={pytorchClient}
            />
          )}
        </div>
        )}
      </div>
    </div>
  )
}
