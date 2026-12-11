import { Toggle } from '@/components/ui/toggle'
import { Field, FieldLabel, FieldError, FieldDescription } from '@/components/ui/field'
import axios from 'axios'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import EcosystemIcon, { type EcosystemType } from '../components/EcosystemIcon'
import Icon from '../components/Icon'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import LangToggle from '../components/LangToggle'
import Logo from '../components/Logo'
import ThemeToggle from '../components/ThemeToggle'
import { adminApi, authApi, setupApi, type SetupRequired } from '../lib/api'
import type { SetupRequest } from '../lib/adminApi.types'
import { defaultForwardCredentials, forwardsCredentialsToThirdParty, parseRepos, validRepos, validUpstreamURL } from '../lib/upstreamGroups'
import { adminLoginURL } from '../lib/adminLoginDestination'
import { ldapBrowserCredentialsAllowed } from '../lib/ldapBrowserOrigin'
import { passwordIssue, passwordLimits } from '../lib/passwordPolicy'
import { writeLocalStorage } from '../lib/storage'
import CodeBlock from '../portal/components/CodeBlock'
import { BUILTIN_PRIORITY, ecosystemDefaults, setupEcosystemPayload, upstreamHost, type UpstreamDefault } from './defaults'

interface SetupWizardProps {
  /** What GET /api/v1/setup/status reported for this instance. */
  status: SetupRequired
}

type SetupPhase = 'editing' | 'saving' | 'restarting' | 'restart_required' | 'failed' | 'ready'

const reconnectTimeoutMs = 30_000
const reconnectInitialDelayMs = 1_500
const reconnectIntervalMs = 1_000
const reconnectAttemptTimeoutMs = 2_500

function abortableDelay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const handleAbort = () => {
      window.clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', handleAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', handleAbort, { once: true })
  })
}

async function probeHealth(target: URL, signal: AbortSignal) {
  const attempt = new AbortController()
  const cancelAttempt = () => attempt.abort()
  signal.addEventListener('abort', cancelAttempt, { once: true })
  const timeout = window.setTimeout(cancelAttempt, reconnectAttemptTimeoutMs)
  try {
    const response = await fetch(target, {
      cache: 'no-store',
      mode: 'cors',
      signal: attempt.signal,
    })
    return response.ok
  } catch {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
    return false
  } finally {
    window.clearTimeout(timeout)
    signal.removeEventListener('abort', cancelAttempt)
  }
}

async function waitForReconnect(reconnectURL: string, signal: AbortSignal) {
  const deadline = Date.now() + reconnectTimeoutMs
  const healthURL = new URL('/health', reconnectURL)
  await abortableDelay(reconnectInitialDelayMs, signal)
  while (Date.now() < deadline) {
    if (await probeHealth(healthURL, signal)) return
    const remaining = deadline - Date.now()
    if (remaining > 0) {
      await abortableDelay(Math.min(reconnectIntervalMs, remaining), signal)
    }
  }
  throw new Error('SETUP_RECONNECT_TIMEOUT')
}

const onboardingPath = '/admin/connect?new=1'

// Moves focus to the bootstrap token field. A plain focus() scrolls only the
// input into view and can leave its label above the top.
function revealTokenField(input: HTMLInputElement | null) {
  input?.focus({ preventScroll: true })
  input?.closest('[data-slot="field"]')?.scrollIntoView({ block: 'center' })
}

function usernameValid(username: string) {
  return /^[\p{L}\p{N}][\p{L}\p{N}._-]{2,63}$/u.test(username)
}

// A fixed cache size the server accepts, in whole GB.
function validCacheSize(value: string) {
  const size = Number(value)
  return Number.isInteger(size) && size >= 1 && size <= 100000
}

// The outbound proxy's rule. An Upstream URL has its own, validUpstreamURL.
function validHTTPURL(value: string) {
  try {
    const parsed = new URL(value)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.host)
  } catch {
    return false
  }
}

export default function SetupWizard({ status }: SetupWizardProps) {
  const { listenPort, tokenCommand, configExists } = status
  const { t } = useTranslation()
  // The status answer says whether this browser's requests need the token,
  // but the server decides again for the request that completes setup, for
  // example behind a proxy on the server that sends a loopback Host. When it
  // asks for the token after all, the field appears instead of an error that
  // the page offers no way past.
  const [tokenAsked, setTokenAsked] = useState(false)
  const tokenRequired = status.tokenRequired || tokenAsked
  // Start from the port in use: the value is written to config.toml, so a
  // fixed default would move a server started with another port.
  const [port, setPort] = useState(listenPort)
  const [storagePath, setStoragePath] = useState('./data/cache')
  const [adminUsername, setAdminUsername] = useState('admin')
  const [adminPassword, setAdminPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [bootstrapToken, setBootstrapToken] = useState('')
  // Every ecosystem with built-in Upstreams starts enabled; Helm ships none,
  // so it starts off until the operator adds a chart repository.
  const [selectedEcosystems, setSelectedEcosystems] = useState<Set<string>>(
    () => new Set(ecosystemDefaults.filter((ecosystem) => ecosystem.upstreams.length > 0).map((ecosystem) => ecosystem.key)),
  )
  const [upstreams, setUpstreams] = useState<Record<string, UpstreamDefault[]>>(() => {
    const defaults: Record<string, UpstreamDefault[]> = {}
    for (const ecosystem of ecosystemDefaults) {
      defaults[ecosystem.key] = ecosystem.upstreams.map((upstream) => ({
        ...upstream,
        repos: upstream.repos ? [...upstream.repos] : undefined,
      }))
    }
    return defaults
  })
  // 0 sizes the cache automatically at every start; a fixed size is typed.
  const [cacheMode, setCacheMode] = useState<'automatic' | 'fixed'>('automatic')
  const [cacheSizeGB, setCacheSizeGB] = useState(() => String(status.cacheAutomaticSizeGB || 20))
  const [egressProxy, setEgressProxy] = useState('')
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
  const selectedList = ecosystemDefaults.filter((ecosystem) => selectedEcosystems.has(ecosystem.key))

  const usernameError = attemptedSubmit && !usernameValid(adminUsername)
    ? t('setup.admin_username_error')
    : undefined
  // An empty field asks for a password instead of calling it too short.
  const currentPasswordIssue = adminPassword ? passwordIssue(adminUsername, adminPassword) : 'required'
  const passwordError = (attemptedSubmit || adminPassword.length > 0) && currentPasswordIssue
    ? t(`setup.password_${currentPasswordIssue}`, passwordLimits)
    : undefined
  const confirmPasswordError = attemptedSubmit || confirmPassword.length > 0
    ? !confirmPassword
      ? t('setup.confirm_password_required')
      : adminPassword !== confirmPassword
        ? t('setup.password_mismatch')
        : undefined
    : undefined
  const bootstrapTokenError = !tokenRequired
    ? undefined
    : attemptedSubmit && !bootstrapToken.trim()
      ? t('setup.bootstrap_token_required')
      : tokenRejected
        ? t('setup.bootstrap_token_rejected')
        : undefined
  const portError = attemptedSubmit && (port < 1 || port > 65535)
    ? t('setup.port_error')
    : undefined
  const storageError = attemptedSubmit && !storagePath.trim()
    ? t('setup.storage_path_error')
    : undefined
  const cacheSizeError = attemptedSubmit && cacheMode === 'fixed' && !validCacheSize(cacheSizeGB)
    ? t('setup.cache_size_error')
    : undefined
  const egressProxyError = attemptedSubmit && egressProxy.trim() && !validHTTPURL(egressProxy.trim())
    ? t('setup.egress_proxy_error')
    : undefined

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

  const toggleEcosystem = useCallback((key: string) => {
    setSelectedEcosystems((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const updateUpstream = useCallback(
    (ecosystemKey: string, index: number, change: Partial<UpstreamDefault>) => {
      setUpstreams((previous) => {
        const list = [...(previous[ecosystemKey] || [])]
        // An edited row is the operator's: it is no longer marked official.
        list[index] = { ...list[index], ...change, official: undefined }
        return { ...previous, [ecosystemKey]: list }
      })
    },
    [],
  )

  // A row added beside the built-ins joins their group at the same priority.
  const addUpstream = useCallback((ecosystemKey: string) => {
    setUpstreams((previous) => {
      const list = [...(previous[ecosystemKey] || [])]
      list.push({ name: '', url: '', priority: BUILTIN_PRIORITY })
      return { ...previous, [ecosystemKey]: list }
    })
  }, [])

  const removeUpstream = useCallback((ecosystemKey: string, index: number) => {
    setUpstreams((previous) => {
      const list = [...(previous[ecosystemKey] || [])]
      list.splice(index, 1)
      return { ...previous, [ecosystemKey]: list }
    })
  }, [])

  function firstConfigurationIssue() {
    if (port < 1 || port > 65535) return { message: t('setup.port_error') }
    if (!storagePath.trim()) return { message: t('setup.storage_path_error') }
    if (cacheMode === 'fixed' && !validCacheSize(cacheSizeGB)) return { message: t('setup.cache_size_error') }
    if (egressProxy.trim() && !validHTTPURL(egressProxy.trim())) return { message: t('setup.egress_proxy_error') }
    if (selectedEcosystems.size === 0) return { message: t('setup.ecosystem_required') }

    for (const ecosystem of selectedList) {
      const sources = upstreams[ecosystem.key] || []
      const payload = setupEcosystemPayload(ecosystem.upstreams, sources)
      if (!payload.builtin_upstreams && payload.upstreams.length === 0) {
        return {
          message: ecosystem.upstreams.length === 0
            ? t('setup.repository_required', { name: ecosystem.label })
            : t('setup.upstream_required', { name: ecosystem.label }),
          ecosystemKey: ecosystem.key,
        }
      }
      for (const source of sources) {
        if (!source.name.trim() || source.priority < 1 || !validRepos(source.repos ?? [])) {
          return {
            message: t('setup.upstream_invalid', { name: ecosystem.label }),
            ecosystemKey: ecosystem.key,
          }
        }
        // The server refuses such a URL (INVALID_UPSTREAM), as the start
        // after setup would; name the rule before sending anything.
        if (!validUpstreamURL(source.url.trim())) {
          return {
            message: t('setup.upstream_url_invalid', { name: ecosystem.label }),
            ecosystemKey: ecosystem.key,
          }
        }
      }
    }
    return null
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
            { username: adminUsername.trim(), password: adminPassword },
            { signal: controller.signal },
          )
          if (writeLocalStorage('token', response.data.token)) {
            let nextPath = onboardingPath
            try {
              const onboarding = await adminApi.getOnboardingStatus({}, { signal: controller.signal })
              if (onboarding.data.status !== 'not_started') nextPath = '/admin'
            } catch {
              // If the optional status lookup is unavailable, keep the safe
              // first-project destination; Admin itself remains fail-open.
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

    const configurationIssue = firstConfigurationIssue()
    const accountInvalid = !usernameValid(adminUsername) || currentPasswordIssue !== null ||
      adminPassword !== confirmPassword || !confirmPassword ||
      (tokenRequired && !bootstrapToken.trim())
    if (accountInvalid || configurationIssue) {
      if (configurationIssue) {
        setAdvancedOpen(true)
        if (configurationIssue.ecosystemKey) setExpandedEcosystem(configurationIssue.ecosystemKey)
      }
      setSubmitError(configurationIssue?.message || '')
      focusFirstInvalidField()
      return
    }

    reconnectAbortRef.current?.abort()
    setPhase('saving')
    setReconnectURL('')
    try {
      const ecosystems: NonNullable<SetupRequest['ecosystems']> = {}
      for (const ecosystem of ecosystemDefaults) {
        const enabled = selectedEcosystems.has(ecosystem.key)
        ecosystems[ecosystem.key] = enabled
          ? { enabled, ...setupEcosystemPayload(ecosystem.upstreams, upstreams[ecosystem.key] || []) }
          : { enabled, builtin_upstreams: false, upstreams: [] }
      }

      const response = await setupApi.complete(
        {
          server: { port },
          storage: { path: storagePath.trim() },
          admin: { username: adminUsername, password: adminPassword },
          ecosystems,
          cache: { max_size_gb: cacheMode === 'fixed' ? Number(cacheSizeGB) : 0 },
          egress: { upstream_proxy: egressProxy.trim() },
        },
        bootstrapToken.trim() || undefined,
      )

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
          className="flex min-h-[300px] flex-col items-center justify-center px-5 py-12 text-center"
        >
          <span className="mb-5 grid h-11 w-11 place-items-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand-text)]">
            <Icon name={phase === 'ready' ? 'check_circle' : 'sync'} className={phase === 'ready' ? '' : 'animate-spin'} />
          </span>
          <h1 className="text-[24px] font-[650] text-[var(--foreground)]">
            {phase === 'ready' ? t('setup.ready') : t('setup.restarting')}
          </h1>
          <p className="mt-2 max-w-[52ch] text-[13px] leading-6 text-[var(--muted-foreground)]">
            {phase === 'ready' ? t('setup.ready_hint') : t('setup.restarting_hint', { url: reconnectURL })}
          </p>
        </section>
      )
    }

    const restartRequired = phase === 'restart_required'
    return (
      <section
        data-setup-state={restartRequired ? 'restart-required' : 'failed'}
        className="flex min-h-[300px] flex-col items-center justify-center px-5 py-12 text-center"
      >
        {restartRequired ? (
          <span className="mb-5 grid h-11 w-11 place-items-center rounded-lg bg-[var(--brand-soft)] text-[var(--brand-text)]">
            <Icon name="save" />
          </span>
        ) : (
          <span className="mb-5 grid h-11 w-11 place-items-center rounded-lg bg-[var(--danger-fill)] text-[var(--danger-text)]">
            <Icon name="warning" />
          </span>
        )}
        <h1 className="text-[24px] font-[650] text-[var(--foreground)]">
          {restartRequired ? t('setup.restart_required_title') : t('setup.restart_failed_title')}
        </h1>
        <p
          role={restartRequired ? 'status' : 'alert'}
          className="mt-2 max-w-[52ch] text-[13px] leading-6 text-[var(--muted-foreground)]"
        >
          {restartRequired ? t('setup.supervisor_required') : submitError}
        </p>
        {reconnectURL && (
          <p className="mt-3 max-w-full break-all font-mono text-[12px] text-[var(--muted-foreground)]">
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

  function renderAdvancedSettings() {
    return (
      <details
        open={advancedOpen}
        onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
        className="border-t border-[var(--border)]"
      >
        <summary className="stripe-focus-ring flex min-h-[52px] cursor-pointer list-none items-center gap-3 rounded-md px-1 text-left [&::-webkit-details-marker]:hidden">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-[var(--muted)] text-[var(--muted-foreground)]">
            <Icon name="tune" size="sm" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-[600] text-[var(--foreground)]">{t('setup.advanced_settings')}</span>
            <span className="mt-0.5 block text-[12px] text-[var(--muted-foreground)]">
              {t('setup.advanced_summary', { port, count: selectedEcosystems.size })}
            </span>
          </span>
          <Icon
            name="expand_more"
            size="sm"
            className={`shrink-0 transition-transform duration-150 ${advancedOpen ? 'rotate-180' : ''}`}
          />
        </summary>

        <div className="pb-2 pt-5">
          <p className="mb-5 max-w-[68ch] text-[13px] leading-6 text-[var(--muted-foreground)]">
            {t('setup.advanced_hint')}
          </p>

          <section aria-labelledby="setup-runtime-heading">
            <h2 id="setup-runtime-heading" className="mb-3 text-[14px] font-[600] text-[var(--foreground)]">
              {t('setup.runtime_settings')}
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field invalid={Boolean(portError)} disabled={submitting}>
                <FieldLabel>{t('setup.port')}</FieldLabel>
                <Input aria-invalid={Boolean(portError) || undefined}
                  type="number"
                  value={port}
                  min={1}
                  max={65535}
                  disabled={submitting}
                  onChange={(event) => setPort(Number(event.target.value))}
                />
                {(portError) && <FieldError match>{portError}</FieldError>}
              </Field>
              <Field invalid={Boolean(storageError)} disabled={submitting}>
                <FieldLabel>{t('setup.storage_path')}</FieldLabel>
                <Input aria-invalid={Boolean(storageError) || undefined} className="font-mono"
                  value={storagePath}
                  disabled={submitting}
                  onChange={(event) => setStoragePath(event.target.value)}
                />
                {(storageError) && <FieldError match>{storageError}</FieldError>}
              </Field>
              <Field invalid={Boolean(cacheSizeError)} disabled={submitting}>
                <FieldLabel>{t('setup.cache_size')}</FieldLabel>
                <NativeSelect
                  value={cacheMode}
                  disabled={submitting}
                  onChange={(event) => setCacheMode(event.target.value === 'fixed' ? 'fixed' : 'automatic')}
                >
                  <option value="automatic">
                    {status.cacheAutomaticSizeGB !== null
                      ? t('setup.cache_size_automatic_now', { size: status.cacheAutomaticSizeGB })
                      : t('setup.cache_size_automatic')}
                  </option>
                  <option value="fixed">{t('setup.cache_size_fixed')}</option>
                </NativeSelect>
                <FieldDescription>{t('setup.cache_size_hint')}</FieldDescription>
              </Field>
              {cacheMode === 'fixed' && (
                <Field invalid={Boolean(cacheSizeError)} disabled={submitting}>
                  <FieldLabel>{t('setup.cache_size_gb')}</FieldLabel>
                  <Input aria-invalid={Boolean(cacheSizeError) || undefined}
                    type="number"
                    min={1}
                    max={100000}
                    value={cacheSizeGB}
                    disabled={submitting}
                    onChange={(event) => setCacheSizeGB(event.target.value)}
                  />
                  {(cacheSizeError) && <FieldError match>{cacheSizeError}</FieldError>}
                </Field>
              )}
            </div>
            <details className="mt-4" data-setup-egress-proxy open={Boolean(egressProxyError) || undefined}>
              <summary className="stripe-focus-ring w-fit cursor-pointer rounded-sm text-[13px] font-[500] text-[var(--foreground)]">
                {t('setup.egress_proxy')}
              </summary>
              <Field className="mt-3" invalid={Boolean(egressProxyError)} disabled={submitting}>
                <FieldLabel>{t('setup.egress_proxy_url')}</FieldLabel>
                <Input aria-invalid={Boolean(egressProxyError) || undefined} className="font-mono"
                  value={egressProxy}
                  placeholder="http://127.0.0.1:7890"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={submitting}
                  onChange={(event) => setEgressProxy(event.target.value)}
                />
                {(egressProxyError) ? <FieldError match>{egressProxyError}</FieldError> : <FieldDescription>{t('setup.egress_proxy_hint')}</FieldDescription>}
              </Field>
            </details>
          </section>

          <section aria-labelledby="setup-ecosystems-heading" className="mt-7">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 id="setup-ecosystems-heading" className="text-[14px] font-[600] text-[var(--foreground)]">
                  {t('setup.select_ecosystems')}
                </h2>
                <p className="mt-1 text-[12px] text-[var(--muted-foreground)]">{t('setup.select_ecosystems_hint')}</p>
              </div>
              <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                {t('setup.enabled_count', { count: selectedEcosystems.size })}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 min-[380px]:grid-cols-2">
              {ecosystemDefaults.map((ecosystem) => {
                const selected = selectedEcosystems.has(ecosystem.key)
                return (
                  <Toggle
                    key={ecosystem.key}
                    type="button"
                    pressed={selected}
                    disabled={submitting}
                    className="stripe-focus-ring flex min-h-[48px] items-center gap-2 rounded-md border px-2.5 text-left transition-[background,border-color,color,transform] duration-150 active:scale-[0.98]"
                    style={{
                      borderColor: selected ? 'var(--brand)' : 'var(--border)',
                      background: selected ? 'var(--brand-soft)' : 'var(--card)',
                      color: selected ? 'var(--brand-text)' : 'var(--foreground)',
                    }}
                    onPressedChange={() => toggleEcosystem(ecosystem.key)}
                  >
                    <EcosystemIcon type={ecosystem.key as EcosystemType} size={17} decorative />
                    <span className="min-w-0 flex-1 text-[12px] font-[500] leading-4">{ecosystem.label}</span>
                    <Icon name={selected ? 'check' : 'add'} size="sm" />
                  </Toggle>
                )
              })}
            </div>
            {attemptedSubmit && selectedEcosystems.size === 0 && (
              <p role="alert" className="mt-2 text-[12px] text-[var(--danger-text)]">
                {t('setup.ecosystem_required')}
              </p>
            )}
          </section>

          <section aria-labelledby="setup-upstreams-heading" className="mt-7">
            <div className="mb-3">
              <h2 id="setup-upstreams-heading" className="text-[14px] font-[600] text-[var(--foreground)]">
                {t('setup.configure_upstreams')}
              </h2>
              <p className="mt-1 text-[12px] text-[var(--muted-foreground)]">{t('setup.configure_upstreams_hint')}</p>
            </div>
            <div className="space-y-2">
              {selectedList.map((ecosystem) => {
                const expanded = expandedEcosystem === ecosystem.key
                const ecosystemUpstreams = upstreams[ecosystem.key] || []
                const panelId = `setup-${ecosystem.key}-upstreams`
                const payload = setupEcosystemPayload(ecosystem.upstreams, ecosystemUpstreams)
                const automaticHosts = ecosystem.upstreams
                  .map((upstream) => upstream.official
                    ? t('setup.official_host', { host: upstreamHost(upstream.url) })
                    : upstreamHost(upstream.url))
                  .join(', ')
                return (
                  <div key={ecosystem.key} data-setup-ecosystem={ecosystem.key} className="overflow-hidden rounded-md border border-[var(--border)]">
                    <Button
                      variant="ghost"
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={panelId}
                      aria-label={t('setup.customize_named', { name: ecosystem.label })}
                      disabled={submitting}
                      className="stripe-focus-ring flex min-h-[44px] w-full items-center gap-2.5 px-3 text-left text-[var(--foreground)] transition-colors duration-150 hover:bg-[var(--accent)]"
                      onClick={() => setExpandedEcosystem(expanded ? null : ecosystem.key)}
                    >
                      <EcosystemIcon type={ecosystem.key as EcosystemType} size={16} decorative />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-[500]">{ecosystem.label}</span>
                      <span data-setup-upstream-summary className="min-w-0 max-w-[60%] truncate text-[11px] text-[var(--muted-foreground)]">
                        {payload.builtin_upstreams
                          ? payload.upstreams.length > 0
                            ? t('setup.automatic_summary_with_rows', { hosts: automaticHosts, count: payload.upstreams.length })
                            : t('setup.automatic_summary', { hosts: automaticHosts })
                          : t('setup.upstreams_count_value', { count: ecosystemUpstreams.length })}
                      </span>
                      <span className="shrink-0 text-[11px] font-[500] text-[var(--brand-text)]">{t('setup.customize')}</span>
                      <Icon name="expand_more" size="sm" className={`transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`} />
                    </Button>
                    {expanded && (
                      <div id={panelId} className="space-y-4 border-t border-[var(--border)] bg-[var(--muted)] p-3 sm:p-4">
                        <p className="text-[12px] leading-5 text-[var(--muted-foreground)]">
                          {ecosystem.upstreams.length === 0
                            ? t('setup.no_builtins_hint', { name: ecosystem.label })
                            : payload.builtin_upstreams
                              ? t('setup.builtins_kept_hint')
                              : t('setup.builtins_replaced_hint')}
                        </p>
                        {ecosystem.key === 'huggingface' && (
                          <p data-setup-hf-token-note className="text-[12px] leading-5 text-[var(--muted-foreground)]">
                            {t('setup.hf_token_note')}
                          </p>
                        )}
                        {ecosystemUpstreams.map((upstream, index) => {
                          const trusted = upstream.forward_credentials ?? defaultForwardCredentials(upstream.url)
                          const urlInvalid = attemptedSubmit && !validUpstreamURL(upstream.url.trim())
                          return (
                          <div key={`${ecosystem.key}-${index}`} className="space-y-3">
                          <div
                            className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.5fr)_80px_40px] sm:items-end"
                          >
                            <Field disabled={submitting}>
                              <FieldLabel>{t('setup.upstream_name')}</FieldLabel>
                              <Input
                                value={upstream.name}
                                disabled={submitting}
                                onChange={(event) => updateUpstream(ecosystem.key, index, { name: event.target.value })}
                              />
                            </Field>
                            <Field invalid={urlInvalid} disabled={submitting}>
                              <FieldLabel>{t('setup.upstream_url')}</FieldLabel>
                              <Input aria-invalid={urlInvalid || undefined} className="font-mono"
                                value={upstream.url}
                                disabled={submitting}
                                onChange={(event) => updateUpstream(ecosystem.key, index, { url: event.target.value })}
                              />
                            </Field>
                            <Field disabled={submitting}>
                              <FieldLabel>{t('setup.priority')}</FieldLabel>
                              <Input
                                type="number"
                                value={upstream.priority}
                                min={1}
                                disabled={submitting}
                                onChange={(event) => updateUpstream(ecosystem.key, index, { priority: Number(event.target.value) })}
                              />
                            </Field>
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              className="min-h-[40px] min-w-[40px] px-2"
                              disabled={submitting}
                              aria-label={t('setup.remove_upstream', {
                                name: upstream.name || `${ecosystem.label} ${index + 1}`,
                              })}
                              onClick={() => removeUpstream(ecosystem.key, index)}
                            >
                              <Icon name="delete" size="sm" />
                            </Button>
                          </div>
                          {ecosystem.key === 'apt' && (
                            <Field disabled={submitting}>
                              <FieldLabel>{t('setup.repos')}</FieldLabel>
                              <Input className="font-mono"
                                value={(upstream.repos ?? []).join(', ')}
                                placeholder="debian, debian-security"
                                disabled={submitting}
                                onChange={(event) => updateUpstream(ecosystem.key, index, { repos: parseRepos(event.target.value) })}
                              />
                              <FieldDescription>{t('setup.repos_hint')}</FieldDescription>
                            </Field>
                          )}
                          {ecosystem.key === 'huggingface' && (
                            <div className="space-y-1">
                              <label className="flex min-h-[40px] items-center gap-2 text-[12px] text-[var(--foreground)]">
                                <input
                                  type="checkbox"
                                  className="size-4"
                                  checked={trusted}
                                  disabled={submitting}
                                  onChange={(event) => updateUpstream(ecosystem.key, index, { forward_credentials: event.target.checked })}
                                />
                                {t('setup.forward_credentials')}
                              </label>
                              {forwardsCredentialsToThirdParty(upstream.url, trusted) && (
                                <p role="note" data-setup-trust-warning className="text-[12px] leading-5 text-[var(--warn-text)]">
                                  {t('upstreams.forwardCredentialsWarning')}
                                </p>
                              )}
                            </div>
                          )}
                          </div>
                          )
                        })}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={submitting}
                          onClick={() => addUpstream(ecosystem.key)}
                        >
                          <Icon name="add" size="sm" />
                          {t('setup.add_upstream')}
                        </Button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        </div>
      </details>
    )
  }

  const reconnectFailure = phase === 'failed' && Boolean(reconnectURL)

  return (
    <main className="min-h-[100dvh] bg-[var(--background)] px-4 py-5 sm:px-6 sm:py-8">
      <div className="mx-auto w-full max-w-[720px]">
        <header className="mb-5 flex min-h-[40px] items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-[var(--foreground)]">
            <span className="text-[var(--brand-text)]"><Logo size={29} /></span>
            <span className="text-[16px] font-[650]">Depsilo</span>
          </div>
          <div className="flex items-center gap-1">
            <LangToggle />
            <ThemeToggle />
          </div>
        </header>

        <div
          data-setup-surface="single-page"
          className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-[var(--shadow-card)]"
        >
          {reconnecting || reconnectFailure || phase === 'restart_required' ? renderReconnectState() : (
            <form ref={formRef} noValidate onSubmit={handleSubmit}>
              <div className="px-5 pb-6 pt-6 sm:px-8 sm:pb-8 sm:pt-8">
                <header className="mb-7">
                  <h1 className="text-balance text-[26px] font-[680] leading-tight text-[var(--foreground)] sm:text-[30px]">
                    {t('setup.title')}
                  </h1>
                  <p className="mt-2 max-w-[62ch] text-[13px] leading-6 text-[var(--muted-foreground)]">
                    {t('setup.description')}
                  </p>
                </header>

                {configExists && (
                  <p
                    role="note"
                    className="mb-7 rounded-md border border-[var(--warn-border)] bg-[var(--warn-fill)] px-3 py-2.5 text-[12px] leading-5 text-[var(--warn-text)]"
                  >
                    {t('setup.config_exists_notice')}
                  </p>
                )}

                <section aria-labelledby="setup-admin-heading" className="mb-7">
                  <h2 id="setup-admin-heading" className="text-[15px] font-[600] text-[var(--foreground)]">
                    {t('setup.admin_account')}
                  </h2>
                  <p className="mb-4 mt-1 text-[12px] leading-5 text-[var(--muted-foreground)]">
                    {t('setup.admin_account_hint')}
                  </p>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field invalid={Boolean(usernameError)} disabled={submitting}>
                      <FieldLabel>{t('setup.admin_username')}</FieldLabel>
                      <Input aria-invalid={Boolean(usernameError) || undefined}
                        autoComplete="username"
                        value={adminUsername}
                        disabled={submitting}
                        onChange={(event) => setAdminUsername(event.target.value)}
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
                          value={bootstrapToken}
                          disabled={submitting}
                          onChange={(event) => {
                            setBootstrapToken(event.target.value)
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
                        value={adminPassword}
                        disabled={submitting}
                        onChange={(event) => setAdminPassword(event.target.value)}
                      />
                      {(passwordError) ? <FieldError match>{passwordError}</FieldError> : <FieldDescription>{t('setup.admin_password_hint', passwordLimits)}</FieldDescription>}
                    </Field>
                    <Field invalid={Boolean(confirmPasswordError)} disabled={submitting}>
                      <FieldLabel>{t('setup.confirm_password')}</FieldLabel>
                      <Input aria-invalid={Boolean(confirmPasswordError) || undefined}
                        type="password"
                        autoComplete="new-password"
                        value={confirmPassword}
                        disabled={submitting}
                        onChange={(event) => setConfirmPassword(event.target.value)}
                      />
                      {(confirmPasswordError) && <FieldError match>{confirmPasswordError}</FieldError>}
                    </Field>
                  </div>
                  {unencrypted && (
                    <p
                      data-setup-notice="unencrypted"
                      className="mt-4 text-[12px] leading-5 text-[var(--muted-foreground)]"
                    >
                      {t('setup.unencrypted_notice')}
                    </p>
                  )}
                  {tokenRequired && (
                    <section aria-labelledby="setup-token-help-heading" className="mt-5 min-w-0">
                      <h3 id="setup-token-help-heading" className="text-[13px] font-[600] text-[var(--foreground)]">
                        {t('setup.bootstrap_token_help')}
                      </h3>
                      <p className="mb-3 mt-1 text-[12px] leading-5 text-[var(--muted-foreground)]">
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
                      <p className="mt-3 text-[12px] leading-5 text-[var(--muted-foreground)]">
                        {t('setup.bootstrap_token_help_output')}
                      </p>
                    </section>
                  )}
                </section>

                {renderAdvancedSettings()}

                {submitError && !reconnectURL && (
                  <p role="alert" className="mt-5 rounded-md bg-[var(--danger-fill)] px-3 py-2.5 text-[12px] leading-5 text-[var(--danger-text)]">
                    {submitError}
                  </p>
                )}

                <div className="mt-6 flex flex-col gap-3 border-t border-[var(--border)] pt-5 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-[12px] leading-5 text-[var(--muted-foreground)]">
                    {t('setup.submit_hint')}
                  </p>
                  <Button
                    type="submit"
                    disabled={submitting}
                    aria-busy={submitting || undefined}
                    className="min-h-[40px] w-full shrink-0 sm:w-auto"
                  >
                    {submitting ? (
                      <Icon name="sync" size="sm" className="animate-spin" />
                    ) : (
                      <Icon name="arrow_forward" size="sm" />
                    )}
                    {submitting ? t('setup.saving') : t('setup.save_and_start')}
                  </Button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </main>
  )
}
