import { useTranslation } from 'react-i18next'

import { standardUpstreamEcosystems } from '@/admin/operatorEcosystems'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import type { AdminUpstream, UpstreamMutationRequest } from '@/lib/adminApi.types'
import { defaultForwardCredentials, forwardsCredentialsToThirdParty } from '@/lib/upstreamGroups'

import { probeIntervals } from './probeInterval'
import type { CascadeChoice, UpstreamFormState } from './UpstreamFormDialog'

interface ConnectionProps {
  state: UpstreamFormState
  editing: boolean
  saved: AdminUpstream | undefined
  cascade: CascadeChoice
}

/** Type, priority, name, URL, repositories, token trust, proxy and cascade egress. */
export function UpstreamConnectionFields({ state, editing, saved, cascade }: ConnectionProps) {
  const { t } = useTranslation()
  const { form, setForm, fieldErrors, setFieldErrors, reposText, setReposText, setConfirmations } = state
  // Tarball URLs Depsilo issued name the npm upstream (its name, endpoint and
  // own proxy) they came from, so a lockfile that recorded them stops
  // resolving once any of them changes. The hint goes under the first changed
  // field of URL, proxy and name.
  const npmSaved = form.adapter_type === 'npm' && saved !== undefined
  const npmURLChanged = npmSaved && form.url.trim() !== saved.url
  const npmProxyChanged = npmSaved && !npmURLChanged && form.proxy.trim() !== (saved.proxy ?? '')
  const npmNameChanged = npmSaved && !npmURLChanged && !npmProxyChanged && form.name.trim() !== saved.name
  const trusted = form.forward_credentials ?? defaultForwardCredentials(form.url)
  const { info, pending, error } = cascade
  const peerKnown = info?.peers.some(peer => peer.name === form.via)

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field disabled={editing}>
          <FieldLabel>{t('type')}</FieldLabel>
          <NativeSelect value={form.adapter_type} onChange={(event) => setForm({ ...form, adapter_type: event.target.value })} disabled={editing}>
            {standardUpstreamEcosystems.map(ecosystem => (
              <option key={ecosystem.id} value={ecosystem.id}>{ecosystem.label}</option>
            ))}
          </NativeSelect>
          <FieldDescription>{editing ? t('upstreams.ecosystemLockedHint') : t('upstreams.ecosystemActivationHint')}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel>{t('upstreams.priority')}</FieldLabel>
          <Input
            type="number"
            min={1}
            className="tabular-nums"
            value={form.priority}
            onChange={(event) => setForm({ ...form, priority: Number.parseInt(event.target.value, 10) || 1 })}
          />
          {t('upstreams.priorityHint') && <FieldDescription>{t('upstreams.priorityHint')}</FieldDescription>}
        </Field>
      </div>
      <Field invalid={Boolean(fieldErrors.name)}>
        <FieldLabel>{t('name')}</FieldLabel>
        <Input aria-invalid={Boolean(fieldErrors.name) || undefined}
          value={form.name}
          maxLength={128}
          autoComplete="off"
          onChange={(event) => {
            setForm({ ...form, name: event.target.value })
            setFieldErrors((current) => ({ ...current, name: undefined }))
          }}
          placeholder={t('upstreams.namePlaceholder')}
          required
        />
        {fieldErrors.name && <FieldError match>{fieldErrors.name}</FieldError>}
        {npmNameChanged && <FieldDescription data-npm-source-change>{t('upstreams.npmSourceChangeHint')}</FieldDescription>}
      </Field>
      <Field invalid={Boolean(fieldErrors.url)}>
        <FieldLabel>{t('upstreams.url')}</FieldLabel>
        <Input aria-invalid={Boolean(fieldErrors.url) || undefined} className="font-mono"
          value={form.url}
          autoCapitalize="none"
          autoComplete="url"
          spellCheck={false}
          onChange={(event) => {
            setForm({ ...form, url: event.target.value })
            setFieldErrors((current) => ({ ...current, url: undefined }))
          }}
          placeholder={form.adapter_type === 'pypi' ? 'https://pypi.example/simple/' : 'https://mirror.example/'}
          required
        />
        {fieldErrors.url && <FieldError match>{fieldErrors.url}</FieldError>}
        {npmURLChanged && <FieldDescription data-npm-source-change>{t('upstreams.npmSourceChangeHint')}</FieldDescription>}
      </Field>
      {form.adapter_type === 'apt' && (
        <Field invalid={Boolean(fieldErrors.repos)}>
          <FieldLabel>{t('upstreams.repos')}</FieldLabel>
          <Input aria-invalid={Boolean(fieldErrors.repos) || undefined} className="font-mono"
            value={reposText}
            autoCapitalize="none"
            spellCheck={false}
            placeholder="debian, debian-security"
            onChange={(event) => {
              setReposText(event.target.value)
              setFieldErrors((current) => ({ ...current, repos: undefined }))
            }}
          />
          {fieldErrors.repos ? <FieldError match>{fieldErrors.repos}</FieldError> : <FieldDescription>{t('upstreams.reposHint')}</FieldDescription>}
        </Field>
      )}
      {form.adapter_type === 'huggingface' && (
        <Field>
          <label className="flex min-h-[var(--ui-target)] items-center gap-2 text-[13px] leading-5 text-foreground">
            <input
              type="checkbox"
              className="size-4"
              data-upstream-forward-credentials
              checked={trusted}
              onChange={(event) => {
                setForm({ ...form, forward_credentials: event.target.checked })
                setConfirmations([])
              }}
            />
            {t('upstreams.forwardCredentials')}
          </label>
          {forwardsCredentialsToThirdParty(form.url, trusted)
            ? <p role="note" data-upstream-trust-warning className="text-[13px] leading-5 text-warn-text">{t('upstreams.forwardCredentialsWarning')}</p>
            : <FieldDescription>{t('upstreams.forwardCredentialsHint')}</FieldDescription>}
        </Field>
      )}
      <Field invalid={Boolean(fieldErrors.proxy)}>
        <FieldLabel>{t('upstreams.httpProxy')}</FieldLabel>
        <Input aria-invalid={Boolean(fieldErrors.proxy) || undefined} className="font-mono"
          value={form.proxy}
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => {
            setForm({ ...form, proxy: event.target.value })
            setFieldErrors((current) => ({ ...current, proxy: undefined }))
          }}
          placeholder="http://127.0.0.1:7890"
        />
        {fieldErrors.proxy ? <FieldError match>{fieldErrors.proxy}</FieldError> : t('upstreams.proxyHint') ? <FieldDescription>{t('upstreams.proxyHint')}</FieldDescription> : null}
        {npmProxyChanged && <FieldDescription data-npm-source-change>{t('upstreams.npmSourceChangeHint')}</FieldDescription>}
      </Field>
      <Field>
        <FieldLabel>{t('upstreams.via')}</FieldLabel>
        <NativeSelect value={form.via ?? ''} onChange={(event) => setForm({ ...form, via: event.target.value })}>
          <option value="">{t('upstreams.viaDirect')}</option>
          {!error && info?.enabled && info.peers.map(peer => <option key={peer.name} value={peer.name}>{t('upstreams.viaPeerOption', { name: peer.name, url: peer.url })}</option>)}
          {form.via && (error || !info?.enabled || !peerKnown) && <option value={form.via}>{t('upstreams.viaSaved', { peer: form.via })}</option>}
        </NativeSelect>
        <FieldDescription>{pending ? t('upstreams.cascadeLoading')
          : error ? t('upstreams.cascadeUnavailable')
          : form.via && !info?.enabled ? t('upstreams.viaDisabled', { peer: form.via })
          : form.via && !peerKnown ? t('upstreams.viaNotConfigured', { peer: form.via })
          : t('upstreams.viaHint')}</FieldDescription>
        {error && <Button type="button" variant="outline" size="sm" className="w-fit" onClick={cascade.refetch}>{t('upstreams.refreshStatus')}</Button>}
      </Field>
    </>
  )
}

/** Probe mode and, for active probes, the interval. */
export function UpstreamHealthFields({ state }: { state: UpstreamFormState }) {
  const { t } = useTranslation()
  const { form, setForm } = state
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Field>
        <FieldLabel>{t('upstreams.probeMode')}</FieldLabel>
        <NativeSelect
          value={form.probe_mode}
          onChange={(event) => setForm({ ...form, probe_mode: event.target.value as UpstreamMutationRequest['probe_mode'] })}
        >
          <option value="active">{t('upstreams.probeModeActive')}</option>
          <option value="passive">{t('upstreams.probeModePassive')}</option>
        </NativeSelect>
        {t('upstreams.probeModeHint') && <FieldDescription>{t('upstreams.probeModeHint')}</FieldDescription>}
      </Field>
      {form.probe_mode === 'active' && (
        <Field>
          <FieldLabel>{t('upstreams.probeInterval')}</FieldLabel>
          <NativeSelect value={form.probe_interval} onChange={(event) => setForm({ ...form, probe_interval: event.target.value })}>
            {probeIntervals.map(interval => <option key={interval} value={interval}>{interval}</option>)}
            {!probeIntervals.some(interval => interval === form.probe_interval) && <option value={form.probe_interval}>{form.probe_interval}</option>}
          </NativeSelect>
        </Field>
      )}
    </div>
  )
}
