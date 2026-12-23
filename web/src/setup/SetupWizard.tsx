import { Field, FieldLabel, FieldError, FieldDescription } from '@/components/ui/field'
import axios from 'axios'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import Icon from '../components/Icon'
import { Input } from '@/components/ui/input'
import { adminApi, authApi, setupApi, type SetupRequired } from '../lib/api'
import { adminLoginURL } from '../lib/adminLoginDestination'
import { ldapBrowserCredentialsAllowed } from '../lib/ldapBrowserOrigin'
import { passwordLimits } from '../lib/passwordPolicy'
import { announceSessionChange } from '@/lib/session'
import { writeLocalStorage } from '../lib/storage'
import CodeBlock from '@/components/CodeBlock'
import { Card } from '@/components/ui/card'
import AdminPage from '@/admin/components/AdminPage'
import { AdminPanel } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { VERIFY_CLIENT_HREF } from '@/admin/routes'
import AdvancedSettings from './AdvancedSettings'
import EcosystemUpstreams from './EcosystemUpstreams'
import { waitForReconnect } from './reconnect'
import {
  buildSetupRequest, initialSetupDraft, validateSetupDraft,
  type SetupDraftChange, type SetupField, type SetupMessage,
} from './setupDraft'
import './setup.css'

interface SetupWizardProps {
  /** What GET /api/v1/setup/status reported for this instance. */
  status: SetupRequired
}

type SetupPhase = 'editing' | 'saving' | 'restarting' | 'restart_required' | 'failed' | 'ready'

// Moves focus to the bootstrap token field. A plain focus() scrolls only the
// input into view and can leave its label above the top.
function revealTokenField(input: HTMLInputElement | null) {
  input?.focus({ preventScroll: true })
  input?.closest('[data-slot="field"]')?.scrollIntoView({ block: 'center' })
}

export default function SetupWizard({ status }: SetupWizardProps) {
  const { tokenCommand, configExists } = status
  const { t } = useTranslation()
  // The status answer says whether this browser's requests need the token,
  // but the server decides again for the request that completes setup, for
  // example behind a proxy on the server that sends a loopback Host. When it
  // asks for the token after all, the field appears instead of an error that
  // the page offers no way past.
  const [tokenAsked, setTokenAsked] = useState(false)
  const tokenRequired = status.tokenRequired || tokenAsked
  const [draft, setDraft] = useState(() => initialSetupDraft(status))
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [expandedEcosystem, setExpandedEcosystem] = useState<string | null>(null)
  const [attemptedSubmit, setAttemptedSubmit] = useState(false)
  const [phase, setPhase] = useState<SetupPhase>('editing')
  const [submitError, setSubmitError] = useState('')
  const [tokenRejected, setTokenRejected] = useState(false)
  const [reconnectURL, setReconnectURL] = useState('')
  const formRef = useRef<HTMLFormElement>(null)
  const tokenInputRef = useRef<HTMLInputElement>(null)
  const reconnectAbortRef = useRef<AbortController | null>(null)
  const redirectTimerRef = useRef<number | null>(null)

  // The same test as for a directory password: HTTPS, or HTTP that stays on
  // this machine. Anything else sends the token and the password in the clear.
  const unencrypted = !ldapBrowserCredentialsAllowed(window.location.origin)
  // The bare command asks 127.0.0.1 on the default port, so a server
  // listening elsewhere has to be named or the token comes from a different
  // instance. The server sends the command with the flags it needs, built by
  // the same rule as its startup summary. Inside a container the port is the
  // default whatever the host publishes.
  const localTokenCommand = tokenCommand
  const submitting = phase === 'saving'
  const reconnecting = phase === 'restarting' || phase === 'ready'

  const validation = validateSetupDraft(draft, { tokenRequired })
  const messageText = (message: SetupMessage | undefined) => message && t(message.key, message.params)
  // The model says what is wrong; the page shows it after the first submit,
  // and the two password fields already while the operator types.
  const errorText = (field: SetupField) => {
    const typed = (field === 'adminPassword' || field === 'confirmPassword') && draft[field].length > 0
    return attemptedSubmit || typed ? messageText(validation.errors[field]) : undefined
  }
  const usernameError = errorText('adminUsername')
  const passwordError = errorText('adminPassword')
  const confirmPasswordError = errorText('confirmPassword')
  const bootstrapTokenError = errorText('bootstrapToken')
    ?? (tokenRequired && tokenRejected ? t('setup.bootstrap_token_rejected') : undefined)

  // The server refused the token: the field is enabled again in the same
  // render that marks it invalid, so move focus to it here.
  useEffect(() => {
    if (tokenRejected) revealTokenField(tokenInputRef.current)
  }, [tokenRejected])
  // The server asked for a token the page did not show: the field appears
  // in this render, already marked as missing.
  useEffect(() => {
    if (tokenAsked) revealTokenField(tokenInputRef.current)
  }, [tokenAsked])

  useEffect(() => () => {
    reconnectAbortRef.current?.abort()
    if (redirectTimerRef.current !== null) window.clearTimeout(redirectTimerRef.current)
  }, [])

  const changeDraft = (change: SetupDraftChange) => {
    setDraft((latest) => ({ ...latest, ...(typeof change === 'function' ? change(latest) : change) }))
  }

  // Codes of POST /api/v1/setup/complete that the operator can act on. Any
  // other code keeps the server's own message. BOOTSTRAP_TOKEN_REQUIRED is
  // shown on the token field instead.
  function localizedSetupError(code: unknown) {
    switch (code) {
      case 'ALREADY_CONFIGURED': return t('setup.error_already_configured')
      case 'ADMIN_CREDENTIALS_MISMATCH': return t('setup.error_admin_credentials_mismatch')
      case 'WRITE_FAILED': return t('setup.error_write_failed')
      default: return undefined
    }
  }

  function focusFirstInvalidField() {
    window.requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
    })
  }

  const monitorReconnect = async (target: string) => {
    reconnectAbortRef.current?.abort()
    const controller = new AbortController()
    reconnectAbortRef.current = controller
    setPhase('restarting')
    setSubmitError('')
    try {
      await waitForReconnect(target, controller.signal)
      if (controller.signal.aborted) return
      setPhase('ready')
      let destination = adminLoginURL(target)
      if (new URL(target).origin === window.location.origin) {
        try {
          const response = await authApi.login(
            { username: draft.adminUsername.trim(), password: draft.adminPassword },
            { signal: controller.signal },
          )
          if (writeLocalStorage('token', response.data.token)) {
            announceSessionChange()
            // A new deployment continues to Quick Start with the first-client
            // check open; one whose onboarding already ended goes to Overview.
            let nextPath = VERIFY_CLIENT_HREF
            try {
              const onboarding = await adminApi.getOnboardingStatus({}, { signal: controller.signal })
              if (onboarding.data.status !== 'not_started') nextPath = '/admin'
            } catch {
              // If the optional status lookup is unavailable, keep the
              // first-client check; nothing else depends on it.
            }
            destination = new URL(nextPath, target).toString()
          }
        } catch {
          // Setup succeeded. A failed convenience sign-in must not strand the
          // operator; the login page re-enters through the durable Admin gate.
        }
      }
      if (controller.signal.aborted) return
      redirectTimerRef.current = window.setTimeout(() => window.location.replace(destination), 300)
    } catch (error) {
      if (controller.signal.aborted) return
      setPhase('failed')
      setSubmitError(error instanceof Error && error.message === 'SETUP_RECONNECT_TIMEOUT'
        ? t('setup.restart_timeout')
        : t('setup.restart_failed'))
    } finally {
      if (reconnectAbortRef.current === controller) reconnectAbortRef.current = null
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setAttemptedSubmit(true)
    setSubmitError('')
    setTokenRejected(false)

    if (!validation.valid) {
      const { configurationIssue } = validation
      if (configurationIssue) {
        setAdvancedOpen(true)
        if (configurationIssue.ecosystemKey) setExpandedEcosystem(configurationIssue.ecosystemKey)
      }
      setSubmitError(messageText(configurationIssue) || '')
      focusFirstInvalidField()
      return
    }

    reconnectAbortRef.current?.abort()
    setPhase('saving')
    setReconnectURL('')
    try {
      const response = await setupApi.complete(buildSetupRequest(draft), draft.bootstrapToken.trim() || undefined)

      // The listener's internal port does not describe the browser's route
      // through a reverse proxy or a container port mapping.
      const target = new URL('/', window.location.origin).toString()
      setReconnectURL(target)
      if (response.data.restart_strategy === 'supervisor_required') {
        // Setup succeeded; this platform cannot restart in place. That is a
        // step for the operator, not a failure.
        setPhase('restart_required')
        return
      }
      void monitorReconnect(target)
    } catch (error) {
      setPhase('failed')
      const body = axios.isAxiosError(error) ? error.response?.data : undefined
      if (body?.code === 'BOOTSTRAP_TOKEN_REQUIRED') {
        // Shown on the token field itself instead of the form alert.
        if (tokenRequired) setTokenRejected(true)
        else setTokenAsked(true)
        return
      }
      setSubmitError(localizedSetupError(body?.code) || body?.message || t('setup.save_failed'))
    }
  }

  function renderReconnectState() {
    if (reconnecting) {
      return (
        <section
          role="status"
          aria-live="polite"
          aria-busy={phase === 'restarting'}
          className="flex min-h-[240px] flex-col items-center justify-center px-4 py-10 text-center"
        >
          <span className="mb-4 grid h-10 w-10 place-items-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand-text)]">
            <Icon name={phase === 'ready' ? 'check_circle' : 'sync'} className={phase === 'ready' ? '' : 'animate-spin'} />
          </span>
          <h2 className="text-[14px] font-semibold leading-5 text-[var(--foreground)]">
            {phase === 'ready' ? t('setup.ready') : t('setup.restarting')}
          </h2>
          <p className="mt-1 max-w-[52ch] text-[13px] leading-5 text-[var(--muted-foreground)]">
            {phase === 'ready' ? t('setup.ready_hint') : t('setup.restarting_hint', { url: reconnectURL })}
          </p>
        </section>
      )
    }

    const restartRequired = phase === 'restart_required'
    return (
      <section
        data-setup-state={restartRequired ? 'restart-required' : 'failed'}
        className="flex min-h-[240px] flex-col items-center justify-center px-4 py-10 text-center"
      >
        {restartRequired ? (
          <span className="mb-4 grid h-10 w-10 place-items-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand-text)]">
            <Icon name="save" />
          </span>
        ) : (
          <span className="mb-4 grid h-10 w-10 place-items-center rounded-lg bg-[var(--danger-fill)] text-[var(--danger-text)]">
            <Icon name="warning" />
          </span>
        )}
        <h2 className="text-[14px] font-semibold leading-5 text-[var(--foreground)]">
          {restartRequired ? t('setup.restart_required_title') : t('setup.restart_failed_title')}
        </h2>
        <p
          role={restartRequired ? 'status' : 'alert'}
          className="mt-1 max-w-[52ch] text-[13px] leading-5 text-[var(--muted-foreground)]"
        >
          {restartRequired ? t('setup.supervisor_required') : submitError}
        </p>
        {reconnectURL && (
          <p className="mt-3 max-w-full break-all font-mono text-[12px] leading-[18px] text-[var(--muted-foreground)]">
            {t('setup.reconnect_target', { url: reconnectURL })}
          </p>
        )}
        <Button className="mt-6" type="button" onClick={() => { void monitorReconnect(reconnectURL) }}>
          <Icon name="refresh" size="sm" />
          {t('setup.retry_connection')}
        </Button>
      </section>
    )
  }

  const reconnectFailure = phase === 'failed' && Boolean(reconnectURL)

  return (
    // Inside the shell, under the shared top bar (brand, language, theme):
    // one centred column, as Sign in is, holding the band title and then the
    // form's panels in the console language.
    <AdminPage
      title={t('setup.title')}
      description={<p className="max-w-[62ch]">{t('setup.description')}</p>}
      width="setup"
      workspaceTabs={false}
      policyNotice={false}
    >
      <div data-setup-surface="single-page" className="setup-wizard w-full pb-8">
        {reconnecting || reconnectFailure || phase === 'restart_required' ? (
          <Card data-setup-panel className="setup-panel">{renderReconnectState()}</Card>
        ) : (
          <form ref={formRef} noValidate onSubmit={handleSubmit} className="flex flex-col gap-3">
            {configExists && (
              <Notice tone="warning" role="note">
                {t('setup.config_exists_notice')}
              </Notice>
            )}

            <AdminPanel title={t('setup.admin_account')} data-setup-panel className="setup-panel">
                <p className="mb-3 text-[12px] leading-[18px] text-[var(--muted-foreground)]">
                  {t('setup.admin_account_hint')}
                </p>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field invalid={Boolean(usernameError)} disabled={submitting}>
                    <FieldLabel>{t('setup.admin_username')}</FieldLabel>
                    <Input aria-invalid={Boolean(usernameError) || undefined}
                      autoComplete="username"
                      value={draft.adminUsername}
                      disabled={submitting}
                      onChange={(event) => changeDraft({ adminUsername: event.target.value })}
                    />
                    {(usernameError) && <FieldError match>{usernameError}</FieldError>}
                  </Field>
                  {tokenRequired && (
                    <Field invalid={Boolean(bootstrapTokenError)} disabled={submitting}>
                      <FieldLabel>{t('setup.bootstrap_token')}</FieldLabel>
                      {/* A pasted one-time value that the terminal already printed:
                          keep it readable so a bad paste is visible. */}
                      <Input aria-invalid={Boolean(bootstrapTokenError) || undefined} className="font-mono"
                        type="text"
                        autoComplete="off"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        ref={tokenInputRef}
                        value={draft.bootstrapToken}
                        disabled={submitting}
                        onChange={(event) => {
                          changeDraft({ bootstrapToken: event.target.value })
                          setTokenRejected(false)
                        }}
                      />
                      {(bootstrapTokenError) ? <FieldError match>{bootstrapTokenError}</FieldError> : <FieldDescription>{t('setup.bootstrap_token_hint')}</FieldDescription>}
                    </Field>
                  )}
                  <Field invalid={Boolean(passwordError)} disabled={submitting}>
                    <FieldLabel>{t('setup.admin_password')}</FieldLabel>
                    <Input aria-invalid={Boolean(passwordError) || undefined}
                      type="password"
                      autoComplete="new-password"
                      value={draft.adminPassword}
                      disabled={submitting}
                      onChange={(event) => changeDraft({ adminPassword: event.target.value })}
                    />
                    {(passwordError) ? <FieldError match>{passwordError}</FieldError> : <FieldDescription>{t('setup.admin_password_hint', passwordLimits)}</FieldDescription>}
                  </Field>
                  <Field invalid={Boolean(confirmPasswordError)} disabled={submitting}>
                    <FieldLabel>{t('setup.confirm_password')}</FieldLabel>
                    <Input aria-invalid={Boolean(confirmPasswordError) || undefined}
                      type="password"
                      autoComplete="new-password"
                      value={draft.confirmPassword}
                      disabled={submitting}
                      onChange={(event) => changeDraft({ confirmPassword: event.target.value })}
                    />
                    {(confirmPasswordError) && <FieldError match>{confirmPasswordError}</FieldError>}
                  </Field>
                </div>
                {unencrypted && (
                  <p
                    data-setup-notice="unencrypted"
                    className="mt-3 text-[12px] leading-[18px] text-[var(--muted-foreground)]"
                  >
                    {t('setup.unencrypted_notice')}
                  </p>
                )}
            </AdminPanel>

            {tokenRequired && (
              <AdminPanel title={t('setup.bootstrap_token_help')} data-setup-panel className="setup-panel">
                <p className="mb-3 text-[12px] leading-[18px] text-[var(--muted-foreground)]">
                  {t('setup.bootstrap_token_help_hint')}
                </p>
                <div className="space-y-3">
                  <CodeBlock
                    filename="Docker"
                    copyName="Docker"
                    code="docker exec depsilo depsilo setup token"
                  />
                  <CodeBlock
                    filename="Docker Compose"
                    copyName="Docker Compose"
                    code="docker compose exec depsilo depsilo setup token"
                  />
                  <CodeBlock
                    filename={t('setup.bootstrap_token_local')}
                    copyName={t('setup.bootstrap_token_local')}
                    code={localTokenCommand}
                  />
                </div>
                <p className="mt-3 text-[12px] leading-[18px] text-[var(--muted-foreground)]">
                  {t('setup.bootstrap_token_help_output')}
                </p>
              </AdminPanel>
            )}

            <AdvancedSettings
              open={advancedOpen}
              onOpenChange={setAdvancedOpen}
              draft={draft}
              onChange={changeDraft}
              errorText={errorText}
              disabled={submitting}
              cacheAutomaticSizeGB={status.cacheAutomaticSizeGB}
            >
              <EcosystemUpstreams
                draft={draft}
                onChange={changeDraft}
                invalidURLs={attemptedSubmit ? validation.invalidUpstreamURLs : undefined}
                expandedKey={expandedEcosystem}
                onExpandedKeyChange={setExpandedEcosystem}
                disabled={submitting}
              />
            </AdvancedSettings>

            {submitError && !reconnectURL && (
              <Notice tone="danger">{submitError}</Notice>
            )}

            <div className="flex flex-col gap-3 pt-1 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[12px] leading-[18px] text-[var(--muted-foreground)]">
                {t('setup.submit_hint')}
              </p>
              <Button
                type="submit"
                disabled={submitting}
                aria-busy={submitting || undefined}
                size="lg"
                className="w-full shrink-0 sm:w-auto"
              >
                {submitting ? (
                  <Icon name="sync" size="sm" className="animate-spin" />
                ) : (
                  <Icon name="arrow_forward" size="sm" />
                )}
                {submitting ? t('setup.saving') : t('setup.save_and_start')}
              </Button>
            </div>
          </form>
        )}
      </div>
    </AdminPage>
  )
}
