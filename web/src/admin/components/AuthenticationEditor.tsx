import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useBeforeUnload, useBlocker } from 'react-router'
import { getAdminRouteHref } from '@/admin/routes'
import { endsSession } from '@/lib/session'
import AuthenticationImpact from './AuthenticationImpact'
import { AdminGrid } from './AdminGrid'
import { AdminPanel, PanelLink } from './AdminPanel'
import { Notice } from './Notice'
import { EditorNotices, EditorSaveBar, EditorStatusPanel, RemovePanel, ReviewChanges } from '@/admin/authentication/EditorParts'
import { LeaveDialog } from '@/admin/authentication/SourceDialogs'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { usePrincipal } from '@/hooks/usePrincipal'
import { authenticationApi } from '@/lib/authenticationApi'
import { copyText } from '@/lib/clipboard'
import { getApiError } from '@/lib/apiError'
import { identityAuthorizationURL } from '@/lib/identityAuth'
import { rememberOIDCTrial } from '@/lib/oidcTrialContext'
import type { AuthenticationCheck, AuthenticationField, AuthenticationSettingsResponse, OIDCAuthenticationSourceState } from '@/lib/adminApi.types'
import { authenticationCreateSettings, authenticationDraft, authenticationMayResetSessions, authenticationPatch, authenticationRuntimeStatus, authenticationValidationKey, rebaseAuthenticationDraft, type AuthenticationDraft } from '@/lib/authenticationSettings'

interface EditorProps {
  source: OIDCAuthenticationSourceState
  creating: boolean
  configWritable: boolean
  stale: boolean
  fetching: boolean
  refresh: () => void
  onBack: () => void
  onSaved: (source: OIDCAuthenticationSourceState) => void
  onDeleted: () => void
}

export default function AuthenticationEditor({ source, creating, configWritable, stale, fetching, refresh, onBack, onSaved, onDeleted }: EditorProps) {
  const { t, i18n } = useTranslation()
  const { canManageCredentials, principal } = usePrincipal()
  const state = useMemo<AuthenticationSettingsResponse>(() => ({ ...source, configured: source.configured!, effective: source.effective ?? { ...source.configured!, enabled: false } }), [source])
  const [id, setID] = useState(source.id)
  const [draft, setDraft] = useState(() => authenticationDraft(state))
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [checked, setChecked] = useState<AuthenticationCheck | null>(null)
  const [checking, setChecking] = useState(false)
  const [copyStatus, setCopyStatus] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const previousState = useRef(state)
  const allowNavigation = useRef(false)
  useEffect(() => () => { controller.current?.abort() }, [])
  useEffect(() => {
    if (previousState.current === state) return
    const before = previousState.current
    previousState.current = state
    setDraft(current => rebaseAuthenticationDraft(current, before, state))
    setChecked(null)
  }, [state])
  const canTrial = principal?.auth_method === 'jwt' && principal.login_method === 'password'
  const callback = `${window.location.origin}/api/v1/auth/oidc/${id}/callback`
  const patch = authenticationPatch(draft, state)
  const changed = Object.keys(patch) as AuthenticationField[]
  const dirty = changed.length > 0 || id !== source.id
  const readOnly = !canManageCredentials || !configWritable || !state.config_writable || stale || fetching || busy || checking
  const disabled = (field: AuthenticationField) => readOnly || Boolean(state.overrides[field])
  const blocker = useBlocker(({ currentLocation, nextLocation }) => !allowNavigation.current && (dirty || busy) && !endsSession(nextLocation) && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search))
  useBeforeUnload(useCallback(event => { if ((dirty || busy) && !allowNavigation.current) { event.preventDefault(); event.returnValue = '' } }, [dirty, busy]))
  useEffect(() => {
    if (blocker.state === 'blocked' && !dirty && !busy && !error) blocker.proceed()
  }, [blocker, dirty, busy, error])
  const mayResetSessions = authenticationMayResetSessions(source, patch)
  const impactNeeded = !creating && (deleting || review && mayResetSessions)
  const impact = useQuery({ queryKey: ['admin', 'authentication', 'impact', source.id], queryFn: async ({ signal }) => (await authenticationApi.sourceImpact(source.id, { signal })).data, enabled: impactNeeded, staleTime: 0, retry: false })
  const impactReady = !impactNeeded || Boolean(impact.data && !impact.isFetching && !impact.isError)
  const change = <K extends keyof AuthenticationDraft>(field: K, value: AuthenticationDraft[K]) => {
    setDraft(current => ({ ...current, [field]: value }))
    setSaved(false); setError(''); setChecked(null)
    setFieldErrors(current => { const next = { ...current }; delete next[field]; return next })
  }
  const showFieldError = (field: string) => fieldErrors[field] && <p id={`error-${field}`} role="alert" className="text-[12px] leading-[18px] text-danger-text">{t(authenticationValidationKey(fieldErrors[field]))}</p>
  const overrideHint = (field: AuthenticationField) => state.overrides[field] ? <FieldDescription className="break-all">{t(field === 'client_secret' ? 'authentication.secretEnvOwned' : 'authentication.envOwned', { variable: state.overrides[field] })}</FieldDescription> : null
  const textField = (field: 'display_name' | 'issuer' | 'client_id' | 'redirect_url' | 'groups_claim' | 'session_ttl', hint?: string) => <Field key={field}>
    <FieldLabel htmlFor={`oidc-${field}`}>{t(`authentication.fields.${field}`)}</FieldLabel>
    <Input id={`oidc-${field}`} className={field === 'issuer' || field === 'client_id' || field === 'redirect_url' ? 'font-mono' : undefined} value={draft[field]} onChange={event => change(field, event.target.value)} disabled={disabled(field)} required={field === 'display_name' || draft.enabled} aria-invalid={Boolean(fieldErrors[field])} aria-describedby={fieldErrors[field] ? `error-${field}` : undefined} maxLength={field === 'issuer' || field === 'redirect_url' ? 1024 : field === 'display_name' ? 80 : 255} autoComplete="off" spellCheck={false} placeholder={field === 'display_name' ? t('authentication.nameExample') : undefined} />
    {showFieldError(field)}{overrideHint(field) ?? (hint && <FieldDescription>{hint}</FieldDescription>)}
  </Field>
  const envelope = () => ({ id, protocol: 'oidc' as const, create: creating, settings: creating ? authenticationCreateSettings(draft) : authenticationPatch(draft, state) })
  function failureDetails(failure: unknown, fallback: string) {
    const { code, fieldErrors: errors } = getApiError(failure)
    setFieldErrors(errors ?? {})
    if (errors?.id || errors?.allow_insecure_loopback) setAdvancedOpen(true)
    setError(code === 'INVALID_SETTING' ? (fallback === 'authentication.checkError' ? 'authentication.checkInvalid' : 'authentication.invalid') : code === 'AUTH_SOURCE_CONFLICT' ? 'authentication.createInvalid' : fallback)
  }
  async function copyCallback() {
    setCopyStatus(await copyText(draft.redirect_url) ? 'authentication.callbackCopied' : 'authentication.copyFailed')
  }
  async function save() {
    if ((!dirty && !creating) || readOnly || !impactReady) return
    setBusy(true); setError('')
    const abort = new AbortController(); controller.current = abort
    const payload = envelope()
    // Secrets stay in component memory/the request, never the query or mutation caches.
    setDraft(current => ({ ...current, client_secret: '' }))
    try {
      const { data } = creating
        ? await authenticationApi.createSource({ ...payload.settings, id, protocol: 'oidc', display_name: draft.display_name.trim() }, { signal: abort.signal })
        : await authenticationApi.updateSource(id, payload.settings, { signal: abort.signal })
      if (abort.signal.aborted) return
      if (data.protocol !== 'oidc') throw new Error('Unexpected authentication protocol')
      const next = { ...data, configured: data.configured!, effective: data.effective ?? { ...data.configured!, enabled: false } }
      previousState.current = next
      setDraft(authenticationDraft(next)); setReview(false); setSaved(true); setFieldErrors({}); setChecked(null)
      if (creating) allowNavigation.current = true
      onSaved(data)
    } catch (failure) {
      if (!abort.signal.aborted) { failureDetails(failure, 'authentication.saveError'); setReview(false) }
    } finally { if (!abort.signal.aborted) setBusy(false) }
  }
  async function check() {
    if (readOnly) return
    setChecking(true); setError(''); setFieldErrors({}); setChecked(null)
    const abort = new AbortController(); controller.current = abort
    try {
      const { data } = await authenticationApi.checkSource(envelope(), { signal: abort.signal })
      if (!abort.signal.aborted) setChecked(data)
    } catch (failure) { if (!abort.signal.aborted) failureDetails(failure, 'authentication.checkError') }
    finally { if (!abort.signal.aborted) setChecking(false) }
  }
  async function trial() {
    if (readOnly || dirty || creating || !canTrial) return
    setBusy(true); setError('')
    const abort = new AbortController(); controller.current = abort
    try {
      const { data } = await authenticationApi.trialSource({ id, protocol: 'oidc', create: false, settings: {} }, { signal: abort.signal })
      if (!abort.signal.aborted) { const destination = identityAuthorizationURL(data.authorization_url); rememberOIDCTrial(id); allowNavigation.current = true; window.location.assign(destination) }
    } catch (failure) { if (!abort.signal.aborted) { failureDetails(failure, 'authentication.trialError'); setBusy(false) } }
  }
  async function remove() {
    if (readOnly || !impactReady || Object.keys(source.overrides).length) return
    setBusy(true); setError('')
    const abort = new AbortController(); controller.current = abort
    try { await authenticationApi.deleteSource(source.id, { signal: abort.signal }); if (!abort.signal.aborted) { allowNavigation.current = true; onDeleted() } }
    catch { if (!abort.signal.aborted) setError('authentication.deleteError') }
    finally { if (!abort.signal.aborted) setBusy(false) }
  }
  function displayValue(field: AuthenticationField, value: unknown) {
    if (field === 'client_secret') return t('authentication.secretChanged')
    if (typeof value === 'boolean') return t(value ? 'authentication.enabled' : 'authentication.disabled')
    if (Array.isArray(value)) return value.join(', ') || '—'
    return typeof value === 'string' && value ? value : '—'
  }
  const impactPanel = <AuthenticationImpact data={impact.isError ? undefined : impact.data} pending={impact.isFetching} retry={() => { void impact.refetch() }} />

  const name = creating ? t('authentication.addSource') : source.effective?.display_name || source.configured?.display_name || source.id
  const discard = () => { setDraft(authenticationDraft(state)); setID(source.id); setError(''); setFieldErrors({}); setSaved(false); setChecked(null) }
  const envBlocked = Object.keys(source.overrides).length > 0

  return <div className="space-y-3">
    <Button variant="ghost" size="sm" disabled={busy} onClick={onBack}><Icon name="arrow_back" size="sm" />{t('authentication.backToSources')}</Button>
    <EditorStatusPanel
      name={name}
      protocol="OIDC"
      running={creating ? null : { on: Boolean(source.effective?.enabled), label: t(`authentication.${authenticationRuntimeStatus(source)}`) }}
      refresh={creating ? undefined : { disabled: fetching || busy || checking || dirty, onClick: refresh }}
    >
      <p>{creating ? t('authentication.createHint') : source.effective?.enabled ? t('authentication.activeProvider', { name: source.effective.display_name }) : t('authentication.disabledHint')}</p>
      {source.effective?.enabled && <p className="font-mono text-[12px] leading-[18px] break-all text-muted-foreground">{source.effective.issuer}</p>}
    </EditorStatusPanel>
    <EditorNotices
      pending={state.pending_restart}
      sessions={source.effective?.enabled ? t(source.sessions_will_reset ? 'authentication.sessionsReset' : 'authentication.sessionsPreserved') : undefined}
      saved={saved}
      stale={stale}
      staleDisabled={fetching || busy}
      onRefresh={refresh}
      viewOnly={!canManageCredentials}
      readOnlyConfig={!configWritable || !state.config_writable}
      extra={error && !deleting && <Notice tone="danger">{t(error)}</Notice>}
    />
    <AdminGrid layout="main-side">
      <form className="auth-stack min-w-0 space-y-3" onSubmit={event => { event.preventDefault(); if (!readOnly && (dirty || creating)) { setError(''); setReview(true) } }}>
        <AdminPanel title={t('authentication.oidcSettings')}>
          <p className="mb-3 text-[12px] leading-[18px] text-muted-foreground">{t('authentication.protocolHint')}</p>
          <div className="auth-form-grid" data-cols="2">
            {textField('display_name')}{textField('client_id')}
            <div data-span="full">{textField('issuer', t('authentication.issuerHint'))}</div>
            <div data-span="full"><Field><FieldLabel htmlFor="oidc-secret">{t('authentication.fields.client_secret')}</FieldLabel><Input id="oidc-secret" type="password" value={draft.client_secret} onChange={event => change('client_secret', event.target.value)} disabled={disabled('client_secret')} aria-invalid={Boolean(fieldErrors.client_secret)} aria-describedby={fieldErrors.client_secret ? 'error-client_secret' : undefined} autoComplete="new-password" maxLength={4096} required={draft.enabled && !draft.client_secret_set} placeholder={t(draft.client_secret_set ? 'authentication.secretSaved' : 'authentication.secretEmpty')} />{showFieldError('client_secret')}{overrideHint('client_secret') ?? <FieldDescription>{t('authentication.secretHint')}</FieldDescription>}</Field></div>
            <div data-span="full">
              {textField('redirect_url', t('authentication.callbackHint'))}
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-[12px] leading-[18px]">
                <Button type="button" variant="outline" size="xs" disabled={!draft.redirect_url} onClick={() => { void copyCallback() }}><Icon name="content_copy" size="sm" />{t('authentication.copyCallback')}</Button>
                <Button type="button" variant="link" size="xs" className="h-auto whitespace-normal p-0" disabled={disabled('redirect_url')} onClick={() => { change('redirect_url', callback); setCopyStatus('') }}>{t('authentication.useCurrentOrigin')}</Button>
                <span role="status" className="text-muted-foreground">{copyStatus && t(copyStatus)}</span>
              </div>
            </div>
          </div>
        </AdminPanel>
        <AdminPanel
          title={t('authentication.access')}
          footer={<EditorSaveBar dirty={dirty} discardDisabled={!dirty || busy || checking} submitDisabled={readOnly || (!dirty && !creating) || !draft.display_name.trim()} onDiscard={discard} />}
        >
          <p className="mb-3 text-[12px] leading-[18px] text-muted-foreground">{t('authentication.groupsHint')}</p>
          <div className="auth-form-grid" data-cols="2">
            {(['admin_groups', 'readonly_groups'] as const).map(field => <Field key={field}><FieldLabel htmlFor={`oidc-${field}`}>{t(`authentication.fields.${field}`)}</FieldLabel><Textarea id={`oidc-${field}`} value={draft[field]} disabled={disabled(field)} onChange={event => change(field, event.target.value)} aria-invalid={Boolean(fieldErrors[field])} aria-describedby={fieldErrors[field] ? `error-${field}` : undefined} rows={3} maxLength={8192} spellCheck={false} />{showFieldError(field)}{overrideHint(field)}</Field>)}
            {textField('groups_claim', t('authentication.claimHint'))}{textField('session_ttl', t('authentication.ttlHint'))}
          </div>
          <details open={advancedOpen} onToggle={event => setAdvancedOpen(event.currentTarget.open)} className="group/adv mt-4 pt-3 shadow-[inset_0_1px_0_var(--divider)]">
            <summary className="flex min-h-7 cursor-pointer list-none items-center gap-1 rounded-[var(--ui-radius-sm)] text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"><Icon name="chevron_right" size="sm" className="text-muted-foreground transition-transform group-open/adv:rotate-90 motion-reduce:transition-none" /><span>{t('authentication.advanced')}</span></summary>
            <div className="mt-3 space-y-3">
              <Field><FieldLabel htmlFor="source-id">{t('authentication.sourceID')}</FieldLabel><Input id="source-id" className="font-mono" value={id} onChange={event => { const next = event.target.value; if (draft.redirect_url === callback) change('redirect_url', `${window.location.origin}/api/v1/auth/oidc/${next}/callback`); setID(next); setChecked(null); setFieldErrors({}) }} required pattern="[a-z][a-z0-9-]{0,31}" maxLength={32} disabled={!creating || readOnly} autoComplete="off" spellCheck={false} aria-invalid={Boolean(fieldErrors.id)} />{showFieldError('id')}<FieldDescription>{t('authentication.idHint')}</FieldDescription></Field>
              <Field orientation="horizontal"><Switch id="oidc-loopback" checked={draft.allow_insecure_loopback} disabled={disabled('allow_insecure_loopback')} onCheckedChange={value => change('allow_insecure_loopback', value)} /><FieldLabel htmlFor="oidc-loopback">{t('authentication.fields.allow_insecure_loopback')}</FieldLabel></Field>
              <p className="text-[12px] leading-[18px] text-muted-foreground">{t('authentication.loopbackHint')}</p>{overrideHint('allow_insecure_loopback')}{showFieldError('allow_insecure_loopback')}
            </div>
          </details>
          <div className="mt-3 space-y-1 pt-3 shadow-[inset_0_1px_0_var(--divider)]">
            <Field orientation="horizontal"><Switch id="oidc-enabled" checked={draft.enabled} disabled={disabled('enabled')} onCheckedChange={value => change('enabled', value)} /><FieldLabel htmlFor="oidc-enabled">{t('authentication.fields.enabled')}</FieldLabel></Field>
            <p className="text-[12px] leading-[18px] text-muted-foreground">{t('authentication.enableHint')}</p>{overrideHint('enabled')}{showFieldError('enabled')}
          </div>
        </AdminPanel>
        {!creating && <RemovePanel disabled={readOnly || dirty || envBlocked} envBlocked={envBlocked} onRemove={() => { setError(''); setDeleting(true) }} />}
      </form>
      <aside className="auth-stack min-w-0 space-y-3" aria-label={t('authentication.guide')}>
        <AdminPanel title={t('authentication.verifyTitle')}>
          <div className="space-y-3 text-[13px] leading-5 text-foreground-2">
            <p>{t('authentication.checkHint')}</p>
            <Button variant="outline" size="sm" className="w-full" disabled={readOnly} aria-busy={checking} onClick={() => { void check() }}>{t(checking ? 'authentication.checking' : 'authentication.checkConfiguration')}</Button>
            {checked && <Notice tone="ok" role="status" title={t('authentication.checkPassed')}><p className="text-[12px] leading-[18px]">{t('authentication.checkTime', { time: new Date(checked.checked_at).toLocaleString(i18n.language) })}</p><p className="text-[12px] leading-[18px]">{t('authentication.checkLimited')}</p></Notice>}
            <div className="space-y-3 pt-3 shadow-[inset_0_1px_0_var(--divider)]">
              <p>{t('authentication.trialHint')}</p>
              <Button variant="outline" size="sm" className="w-full" disabled={readOnly || dirty || creating || !canTrial} onClick={() => { void trial() }}>{t('authentication.trialLogin')}</Button>
              {!canTrial ? <p className="text-[12px] leading-[18px] text-muted-foreground">{t('authentication.trialLocalSession')}</p> : (dirty || creating) && <p className="text-[12px] leading-[18px] text-muted-foreground">{t('authentication.saveBeforeTrial')}</p>}
            </div>
          </div>
        </AdminPanel>
        <AdminPanel title={t('authentication.guide')}>
          <ol className="list-decimal space-y-2 pl-5 text-[13px] leading-5 text-foreground-2 marker:text-muted-foreground"><li>{t('authentication.guideRegister')}</li><li>{t('authentication.guideGroups')}</li><li>{t('authentication.guideVerify')}</li></ol>
        </AdminPanel>
        <AdminPanel title={t('authentication.personalTitle')} action={<PanelLink to={getAdminRouteHref('account')}>{t('account.title')}</PanelLink>}>
          <p className="text-[13px] leading-5 text-foreground-2">{t('authentication.personalHint')}</p>
        </AdminPanel>
      </aside>
    </AdminGrid>
    <LeaveDialog open={blocker.state === 'blocked'} busy={busy} onStay={() => { if (blocker.state === 'blocked') blocker.reset() }} onLeave={() => { if (blocker.state === 'blocked') blocker.proceed() }} />
    <Dialog open={deleting} onOpenChange={value => { if (!busy) setDeleting(value) }}>
      <DialogContent className="sm:max-w-[520px]" finalFocus closeDisabled={busy}>
        <DialogTitle>{t('authentication.removeNamed', { name: source.configured?.display_name || source.id })}</DialogTitle>
        <DialogDescription>{t('authentication.removeDescription')}</DialogDescription>
        {impactPanel}
        {error && <Notice tone="danger">{t(error)}</Notice>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setDeleting(false)}>{t('cancel')}</Button>
          <Button variant="destructive" disabled={readOnly || !impactReady} aria-busy={busy} onClick={() => { void remove() }}>{t(busy ? 'deleting' : 'authentication.confirmRemove')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={review} onOpenChange={open => { if (!busy) setReview(open) }}>
      <DialogContent className="sm:max-w-[600px]" closeDisabled={busy} finalFocus>
        <DialogTitle>{t('authentication.reviewTitle')}</DialogTitle>
        <DialogDescription>{t('authentication.reviewHint')}{source.effective?.enabled && <span className="mt-2 block">{t(mayResetSessions ? 'authentication.sessionsMayReset' : 'authentication.sessionsPreserved')}</span>}</DialogDescription>
        {creating && <p className="text-[13px] leading-5">{t('authentication.protocol')}: OIDC · <span className="font-mono text-[12px] break-all">{id}</span></p>}
        <ReviewChanges rows={changed.map(field => ({
          key: field,
          label: t(`authentication.fields.${field}`),
          before: field === 'client_secret' ? t(state.configured.client_secret_set ? 'authentication.secretPresent' : 'authentication.secretAbsent') : displayValue(field, state.configured[field]),
          after: displayValue(field, patch[field]),
        }))} />
        {impactNeeded && impactPanel}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setReview(false)}>{t('cancel')}</Button>
          <Button disabled={readOnly || !impactReady || (!dirty && !creating)} aria-busy={busy} onClick={() => { void save() }}>{t(busy ? 'saving' : 'authentication.confirmSave')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
}
