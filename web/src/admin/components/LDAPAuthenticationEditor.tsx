import { useCallback, useEffect, useRef, useState } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { authenticationApi } from '@/lib/authenticationApi'
import { getApiError } from '@/lib/apiError'
import { authenticationMayResetSessions, authenticationValidationKey } from '@/lib/authenticationSettings'
import { ldapDraft, ldapFormSettings, ldapPatch, rebaseLDAPDraft, type LDAPDraft } from '@/lib/ldapAuthentication'
import { ldapBrowserCredentialsAllowed } from '@/lib/ldapBrowserOrigin'
import type { AuthenticationSourceState, LDAPAuthenticationSourceState, LDAPConfigurationCheck, OIDCCompleteResponse } from '@/lib/adminApi.types'
import { usePrincipal } from '@/hooks/usePrincipal'
import { endsSession } from '@/lib/session'
import AuthenticationImpact from './AuthenticationImpact'
import { AdminGrid } from './AdminGrid'
import { AdminPanel } from './AdminPanel'
import { Notice } from './Notice'
import { EditorNotices, EditorSaveBar, EditorStatusPanel, RemovePanel, ReviewChanges } from '@/admin/authentication/EditorParts'
import { LeaveDialog } from '@/admin/authentication/SourceDialogs'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import Icon from '@/components/Icon'

interface Props {
  source: LDAPAuthenticationSourceState
  creating: boolean
  configWritable: boolean
  stale: boolean
  fetching: boolean
  refresh: () => void
  onBack: () => void
  onSaved: (source: AuthenticationSourceState) => void
  onDeleted: () => void
}

export default function LDAPAuthenticationEditor({ source, creating, configWritable, stale, fetching, refresh, onBack, onSaved, onDeleted }: Props) {
  const { t, i18n } = useTranslation()
  const { canManageCredentials, principal } = usePrincipal()
  const [draft, setDraft] = useState(() => ldapDraft(ldapFormSettings(source)))
  const [id, setID] = useState(source.id)
  const [busy, setBusy] = useState<'save' | 'check' | 'trial' | 'delete' | null>(null)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [review, setReview] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [saved, setSaved] = useState(false)
  const [checked, setChecked] = useState<LDAPConfigurationCheck | null>(null)
  const [trial, setTrial] = useState<Extract<OIDCCompleteResponse, { mode: 'test' }> | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const previous = useRef(source)
  const controller = useRef<AbortController | null>(null)
  const allowNavigation = useRef(false)
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (source.configured && previous.current !== source) {
      const before = previous.current
      previous.current = source
      setDraft(current => rebaseLDAPDraft(current, ldapFormSettings(before), ldapFormSettings(source), source.overrides))
      setChecked(null); setTrial(null)
    }
  }, [source])
  const patch = ldapPatch(draft, source.configured!, false, source.overrides)
  const dirty = Object.keys(patch).length > 0 || id !== source.id
  const readOnly = !canManageCredentials || !configWritable || !source.config_writable || stale || fetching || Boolean(busy)
  const canTrial = principal?.auth_method === 'jwt' && principal.login_method === 'password'
  const directoryAllowed = ldapBrowserCredentialsAllowed(window.location.origin)
  const blocker = useBlocker(({ currentLocation, nextLocation }) => !allowNavigation.current && (dirty || Boolean(busy)) && !endsSession(nextLocation) && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search))
  useBeforeUnload(useCallback(event => { if ((dirty || busy) && !allowNavigation.current) { event.preventDefault(); event.returnValue = '' } }, [dirty, busy]))
  useEffect(() => { if (blocker.state === 'blocked' && !dirty && !busy && !error) blocker.proceed() }, [blocker, dirty, busy, error])
  const mayResetSessions = authenticationMayResetSessions(source, patch)
  const impactNeeded = !creating && (deleting || review && mayResetSessions)
  const impact = useQuery({ queryKey: ['admin', 'authentication', 'impact', source.id], queryFn: async ({ signal }) => (await authenticationApi.sourceImpact(source.id, { signal })).data, enabled: impactNeeded, retry: false })
  const impactReady = !impactNeeded || Boolean(impact.data && !impact.isError && !impact.isFetching)
  const impactPanel = <AuthenticationImpact data={impact.isError ? undefined : impact.data} pending={impact.isFetching} retry={() => { void impact.refetch() }} />
  const clearFeedback = (field: string) => { setError(''); setSaved(false); setChecked(null); setTrial(null); setFieldErrors(current => { const next = { ...current }; delete next[field]; return next }) }
  const change = <K extends Exclude<keyof LDAPDraft, 'ldap'>>(field: K, value: LDAPDraft[K]) => { setDraft(current => ({ ...current, [field]: value })); clearFeedback(field) }
  const changeDirectory = (field: Exclude<keyof LDAPDraft['ldap'], 'bind_password_set'>, value: string) => { setDraft(current => ({ ...current, ldap: { ...current.ldap, [field]: value } })); clearFeedback(`ldap.${field}`) }
  const fieldError = (field: string) => fieldErrors[field] && <p id={`ldap-error-${field}`} role="alert" className="text-[12px] leading-[18px] text-danger-text">{t(field === 'ldap.url' && fieldErrors[field] === 'INVALID_URL' ? 'ldap.errors.invalidURL' : authenticationValidationKey(fieldErrors[field]))}</p>
  const envelope = () => ({ id, protocol: 'ldap' as const, create: creating, settings: ldapPatch(draft, source.configured!, creating, source.overrides) })
  async function run(action: 'save' | 'check' | 'trial' | 'delete') {
    if (readOnly || ((action === 'save' || action === 'delete') && !impactReady)) return
    if (!ldapBrowserCredentialsAllowed(window.location.origin) && (action === 'check' || action === 'trial' || action === 'save' && envelope().settings.ldap?.bind_password !== undefined)) {
      setPassword(''); setDraft(current => ({ ...current, ldap: { ...current.ldap, bind_password: '' } })); setError('ldap.errors.https')
      if (action === 'save') setReview(false)
      return
    }
    if (action === 'trial' && (creating || dirty || !canTrial || !username.trim() || !password)) return
    setBusy(action); setError(''); setFieldErrors({})
    const abort = new AbortController(); controller.current = abort
    const payload = envelope()
    const proof = password
    if (action === 'trial') { setPassword(''); setTrial(null) }
    if (action === 'save') setDraft(current => ({ ...current, ldap: { ...current.ldap, bind_password: '' } }))
    try {
      if (action === 'check') {
        setChecked(null); setTrial(null)
        const response = await authenticationApi.checkLDAP(payload, { signal: abort.signal })
        if (!abort.signal.aborted) setChecked(response.data)
      } else if (action === 'trial') {
        const response = await authenticationApi.trialLDAP({ ...payload, settings: {}, username: username.trim(), password: proof }, { signal: abort.signal })
        if (!abort.signal.aborted) setTrial(response.data)
      } else if (action === 'delete') {
        await authenticationApi.deleteSource(source.id, { signal: abort.signal })
        if (!abort.signal.aborted) { allowNavigation.current = true; onDeleted() }
      } else {
        const response = creating
          ? await authenticationApi.createSource({ ...payload.settings, id, protocol: 'ldap', display_name: draft.display_name.trim() }, { signal: abort.signal })
          : await authenticationApi.updateSource(id, payload.settings, { signal: abort.signal })
        if (abort.signal.aborted) return
        if (response.data.protocol !== 'ldap' || !response.data.configured) throw new Error('Unexpected authentication source')
        previous.current = response.data
        setDraft(ldapDraft(ldapFormSettings(response.data))); setReview(false); setSaved(true); setChecked(null); setTrial(null)
        if (creating) allowNavigation.current = true
        onSaved(response.data)
      }
    } catch (failure) {
      if (!abort.signal.aborted) {
        const apiError = getApiError(failure)
        setFieldErrors(apiError.fieldErrors ?? {})
        setError(apiError.code === 'INVALID_SETTING' ? 'authentication.invalid' : `ldap.errors.${action}`)
        if (action === 'save') setReview(false)
      }
    } finally { if (!abort.signal.aborted) setBusy(null) }
  }
  const owned = (field: string) => source.overrides[field] || (field.startsWith('ldap.') ? source.overrides.ldap : undefined)
  const disabled = (field: string) => readOnly || Boolean(owned(field)) || field === 'ldap.bind_password' && !directoryAllowed
  const overrideHint = (field: string) => owned(field) && <FieldDescription className="break-all">{t(field === 'ldap.bind_password' ? 'authentication.secretEnvOwned' : 'authentication.envOwned', { variable: owned(field) })}</FieldDescription>
  const directoryField = (field: Exclude<keyof LDAPDraft['ldap'], 'bind_password_set'>, multiline = false) => <Field key={field}>
    <FieldLabel htmlFor={`ldap-${field}`}>{t(`ldap.fields.${field}`)}</FieldLabel>
    {multiline ? <Textarea id={`ldap-${field}`} className="field-sizing-fixed max-h-64 min-h-28 font-mono text-[12px]" rows={4} value={draft.ldap[field]} disabled={disabled(`ldap.${field}`)} onChange={event => changeDirectory(field, event.target.value)} spellCheck={false} />
      : <Input id={`ldap-${field}`} className={field === 'bind_password' ? undefined : 'font-mono'} type={field === 'bind_password' ? 'password' : 'text'} value={draft.ldap[field]} disabled={disabled(`ldap.${field}`)} onChange={event => changeDirectory(field, event.target.value)} autoComplete={field === 'bind_password' ? 'new-password' : 'off'} aria-invalid={Boolean(fieldErrors[`ldap.${field}`])} aria-describedby={fieldErrors[`ldap.${field}`] ? `ldap-error-ldap.${field}` : undefined} maxLength={4096} required={draft.enabled && (field !== 'bind_password' || !draft.ldap.bind_password_set)} placeholder={field === 'bind_password' && draft.ldap.bind_password_set ? t('authentication.secretSaved') : undefined} />}
    {fieldError(`ldap.${field}`)}{overrideHint(`ldap.${field}`)}
    {['url', 'user_filter', 'subject_attribute', 'groups_attribute', 'ca_cert_pem', 'bind_password'].includes(field) && <FieldDescription>{t(`ldap.hints.${field}`)}</FieldDescription>}
  </Field>
  const savedSettings = source.configured!
  const reviewRows = Object.entries(envelope().settings).flatMap<{ key: string; label: string; before: unknown; next: unknown; secret: boolean }>(([field, value]) => field === 'ldap'
    ? Object.entries(value).map(([key, next]) => ({ key: `ldap.${key}`, label: t(`ldap.fields.${key}`), before: savedSettings.ldap[key as keyof typeof savedSettings.ldap], next, secret: key === 'bind_password' }))
    : [{ key: field, label: t(`authentication.fields.${field}`), before: savedSettings[field as keyof typeof savedSettings], next: value, secret: false }])
  const displayValue = (value: unknown) => typeof value === 'boolean' ? t(value ? 'authentication.enabled' : 'authentication.disabled') : Array.isArray(value) ? value.join('\n') || '—' : typeof value === 'string' && value ? value : '—'
  const name = creating ? t('authentication.addSource') : source.effective?.display_name || source.configured?.display_name || id
  const envBlocked = Object.keys(source.overrides).length > 0
  const trialLocked = readOnly || !directoryAllowed || !canTrial || creating || dirty
  const hint = 'text-[12px] leading-[18px] text-muted-foreground'
  return <div className="space-y-3">
    <Button variant="ghost" size="sm" disabled={Boolean(busy)} onClick={onBack}><Icon name="arrow_back" size="sm" />{t('authentication.backToSources')}</Button>
    <EditorStatusPanel
      name={name}
      protocol="LDAP"
      running={creating ? null : { on: Boolean(source.effective?.enabled), label: t(source.effective ? source.effective.enabled ? 'authentication.enabled' : 'authentication.disabled' : 'authentication.notLoaded') }}
      refresh={creating ? undefined : { disabled: Boolean(busy) || dirty || fetching, onClick: refresh }}
    >
      <p>{t('ldap.description')}</p>
      {source.effective?.ldap.url && <p className="font-mono text-[12px] leading-[18px] break-all text-muted-foreground">{source.effective.ldap.url}</p>}
    </EditorStatusPanel>
    <EditorNotices
      pending={source.pending_restart}
      sessions={source.effective?.enabled ? t(source.sessions_will_reset ? 'authentication.sessionsMayReset' : 'authentication.sessionsPreserved') : undefined}
      saved={saved}
      stale={stale}
      staleDisabled={false}
      onRefresh={refresh}
      viewOnly={!canManageCredentials}
      readOnlyConfig={!configWritable || !source.config_writable}
      extra={<>
        {!directoryAllowed && <Notice tone="warning">{t('ldap.errors.https')}</Notice>}
        {error && !deleting && (directoryAllowed || error !== 'ldap.errors.https') && <Notice tone="danger">{t(error)}</Notice>}
      </>}
    />
    <AdminGrid layout="main-side">
      <form className="auth-stack min-w-0 space-y-3" onSubmit={event => { event.preventDefault(); if (!readOnly) setReview(true) }}>
        <AdminPanel title={t('ldap.connection')}>
          <div className="auth-form-grid" data-cols="2">
            <div data-span="full"><Field><FieldLabel htmlFor="ldap-display-name">{t('authentication.fields.display_name')}</FieldLabel><Input id="ldap-display-name" value={draft.display_name} onChange={event => change('display_name', event.target.value)} disabled={disabled('display_name')} required maxLength={80} />{fieldError('display_name')}{overrideHint('display_name')}</Field></div>
            <div data-span="full">{directoryField('url')}</div>
            {directoryField('bind_dn')}{directoryField('bind_password')}
            <div data-span="full">{directoryField('user_base_dn')}</div>
            <div data-span="full">{directoryField('user_filter')}</div>
          </div>
        </AdminPanel>
        <AdminPanel title={t('ldap.identityMapping')}>
          <div className="auth-form-grid" data-cols="2">
            {directoryField('subject_attribute')}{directoryField('display_name_attribute')}
            <div data-span="full">{directoryField('groups_attribute')}</div>
            {(['admin_groups', 'readonly_groups'] as const).map(field => <Field key={field}><FieldLabel htmlFor={`ldap-${field}`}>{t(`authentication.fields.${field}`)}</FieldLabel><Textarea id={`ldap-${field}`} className="font-mono" value={draft[field]} disabled={disabled(field)} onChange={event => change(field, event.target.value)} rows={3} />{fieldError(field)}{overrideHint(field)}</Field>)}
            <p data-span="full" className={hint}>{t('ldap.hints.roles')}</p>
            <Field><FieldLabel htmlFor="ldap-ttl">{t('authentication.fields.session_ttl')}</FieldLabel><Input id="ldap-ttl" value={draft.session_ttl} disabled={disabled('session_ttl')} onChange={event => change('session_ttl', event.target.value)} required />{fieldError('session_ttl')}{overrideHint('session_ttl')}</Field>
          </div>
        </AdminPanel>
        <AdminPanel
          title={t('ldap.certificateAndEnable')}
          footer={<EditorSaveBar dirty={dirty} discardDisabled={!dirty || Boolean(busy)} submitDisabled={readOnly || (!dirty && !creating) || !draft.display_name.trim()} onDiscard={() => { setDraft(ldapDraft(ldapFormSettings(source))); setID(source.id); setError(''); setFieldErrors({}); setChecked(null); setTrial(null) }} />}
        >
          <div className="space-y-3">
            {directoryField('ca_cert_pem', true)}
            <Field><FieldLabel htmlFor="ldap-source-id">{t('authentication.sourceID')}</FieldLabel><Input id="ldap-source-id" className="font-mono" value={id} disabled={!creating || readOnly} pattern="[a-z][a-z0-9-]{0,31}" maxLength={32} required onChange={event => { setID(event.target.value); clearFeedback('id') }} />{fieldError('id')}<FieldDescription>{t('authentication.idHint')}</FieldDescription></Field>
            <div className="space-y-1 pt-3 shadow-[inset_0_1px_0_var(--divider)]">
              <Field orientation="horizontal"><Switch id="ldap-enabled" checked={draft.enabled} disabled={disabled('enabled')} onCheckedChange={value => change('enabled', value)} /><FieldLabel htmlFor="ldap-enabled">{t('authentication.fields.enabled')}</FieldLabel></Field>
              <p className={hint}>{t('authentication.enableHint')}</p>{overrideHint('enabled')}
            </div>
          </div>
        </AdminPanel>
        {!creating && <RemovePanel disabled={readOnly || dirty || envBlocked} envBlocked={envBlocked} onRemove={() => { setError(''); setDeleting(true) }} />}
      </form>
      <aside className="auth-stack min-w-0 space-y-3" aria-label={t('authentication.guide')}>
        <AdminPanel title={t('ldap.checkTitle')}>
          <div className="space-y-3 text-[13px] leading-5 text-foreground-2">
            <p>{t('ldap.checkHint')}</p>
            <Button className="w-full" variant="outline" size="sm" disabled={readOnly || !directoryAllowed} onClick={() => { void run('check') }}>{t(busy === 'check' ? 'authentication.checking' : 'authentication.checkConfiguration')}</Button>
            {checked && <Notice tone="ok" role="status" title={t('ldap.checkPassed')}><p className="text-[12px] leading-[18px] tabular-nums">{new Date(checked.checked_at).toLocaleString(i18n.language)}</p></Notice>}
          </div>
        </AdminPanel>
        <AdminPanel title={t('authentication.trialLogin')}>
          <form className="space-y-3 text-[13px] leading-5 text-foreground-2" onSubmit={event => { event.preventDefault(); void run('trial') }}>
            <p>{t('ldap.trialHint')}</p>
            <Field><FieldLabel htmlFor="ldap-trial-username">{t('ldap.username')}</FieldLabel><Input id="ldap-trial-username" value={username} onChange={event => { setUsername(event.target.value); setTrial(null) }} disabled={trialLocked} autoComplete="off" required /></Field>
            <Field><FieldLabel htmlFor="ldap-trial-password">{t('ldap.password')}</FieldLabel><Input id="ldap-trial-password" type="password" value={password} onChange={event => { setPassword(event.target.value); setTrial(null) }} disabled={trialLocked} autoComplete="new-password" required /></Field>
            <Button type="submit" variant="outline" size="sm" className="w-full" disabled={trialLocked || !username.trim() || !password}>{t(busy === 'trial' ? 'account.processing' : 'ldap.testCredentials')}</Button>
            {!canTrial ? <p className={hint}>{t('authentication.trialLocalSession')}</p> : (creating || dirty) && <p className={hint}>{t('authentication.saveBeforeTrial')}</p>}
            {trial && <Notice tone={trial.outcome === 'success' ? 'ok' : trial.outcome === 'denied' ? 'warning' : 'danger'} title={t(trial.outcome === 'success' ? 'account.testSuccess' : trial.outcome === 'denied' ? 'account.testDenied' : 'ldap.testFailed')}>
              <p>{trial.authenticated ? trial.display_name || t('account.testAuthenticated') : t('account.testNotAuthenticated')}</p>
              <p>{t('account.testRole')}: {trial.mapped_role ? t(`users.${trial.mapped_role}`) : t('account.testNoRole')}</p>
              <p className="text-[12px] leading-[18px] tabular-nums">{new Date(trial.checked_at).toLocaleString(i18n.language)}</p>
            </Notice>}
          </form>
        </AdminPanel>
      </aside>
    </AdminGrid>
    <LeaveDialog open={blocker.state === 'blocked'} busy={Boolean(busy)} onStay={() => { if (blocker.state === 'blocked') blocker.reset() }} onLeave={() => { if (blocker.state === 'blocked') blocker.proceed() }} />
    <Dialog open={review} onOpenChange={open => { if (!busy) setReview(open) }}>
      <DialogContent className="sm:max-w-[600px]" finalFocus closeDisabled={Boolean(busy)}>
        <DialogTitle>{t('authentication.reviewTitle')}</DialogTitle>
        <DialogDescription>{t('authentication.reviewHint')}</DialogDescription>
        <div className="space-y-1 text-[13px] leading-5">
          <p className="font-medium break-all">{draft.display_name} · LDAP · <span className="font-mono text-[12px]">{id}</span></p>
          <p className="font-mono text-[12px] leading-[18px] break-all text-muted-foreground">{draft.ldap.url}</p>
          <p className="text-foreground-2">{t('ldap.reviewSummary')}</p>
        </div>
        <ReviewChanges rows={reviewRows.map(row => ({
          key: row.key,
          label: row.label,
          before: row.secret ? t(source.configured!.ldap.bind_password_set ? 'authentication.secretPresent' : 'authentication.secretAbsent') : displayValue(row.before),
          after: row.secret ? t('authentication.secretChanged') : displayValue(row.next),
        }))} />
        {source.effective?.enabled && <p className="text-[13px] leading-5">{t(mayResetSessions ? 'authentication.sessionsMayReset' : 'authentication.sessionsPreserved')}</p>}
        {impactNeeded && impactPanel}
        <DialogFooter>
          <Button variant="outline" disabled={Boolean(busy)} onClick={() => setReview(false)}>{t('cancel')}</Button>
          <Button disabled={readOnly || !impactReady} onClick={() => { void run('save') }}>{t(busy === 'save' ? 'saving' : 'authentication.confirmSave')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={deleting} onOpenChange={open => { if (!busy) setDeleting(open) }}>
      <DialogContent className="sm:max-w-[520px]" finalFocus closeDisabled={Boolean(busy)}>
        <DialogTitle>{t('authentication.removeNamed', { name: source.configured?.display_name || id })}</DialogTitle>
        <DialogDescription>{t('authentication.removeDescription')}</DialogDescription>
        {impactPanel}
        {error && <Notice tone="danger">{t(error)}</Notice>}
        <DialogFooter>
          <Button variant="outline" disabled={Boolean(busy)} onClick={() => setDeleting(false)}>{t('cancel')}</Button>
          <Button variant="destructive" disabled={readOnly || !impactReady} onClick={() => { void run('delete') }}>{t('authentication.confirmRemove')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
}
