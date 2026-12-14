import { Fragment, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import type { AdminSettingsResponse, EditableSettingPath, SettingPath } from '@/lib/adminApi.types'
import { formatBytes } from '@/lib/utils'

import { SettingRow, SettingsSection } from './SettingsParts'
import { draftPaths, sectionFields, valueAt, type SettingsDraft, type SettingsSectionKey, type SettingsValidationErrors, type TabKey } from './settingsDraft'

// Stands in for the variable name while the sentence is translated.
const ENV_MARK = '\u2063'

interface SettingsFormsProps {
  tab: TabKey
  data: AdminSettingsResponse
  draft: SettingsDraft
  baseDraft: SettingsDraft
  errors: SettingsValidationErrors
  readOnly: boolean
  pending: boolean
  /** Which save is in flight: the whole page or one section. */
  savingScope: 'all' | SettingsSectionKey | undefined
  onChange: <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => void
  onReset: (fields: readonly (keyof SettingsDraft)[]) => void
  onSave: (scope: SettingsSectionKey) => void
}

/** The configuration sections (basic, cache, storage, login sessions) as panels of setting rows. */
export default function SettingsForms({ tab, data, draft, baseDraft, errors, readOnly, pending, savingScope, onChange, onReset, onSave }: SettingsFormsProps) {
  const { t } = useTranslation()
  const isDisabled = (path: EditableSettingPath) => readOnly || pending || !data.editable.includes(path)
  const label = (path: SettingPath) => t(`settings.fields.${path}`)
  const sourceLabel = (path: SettingPath) => t(`settings.source${data.sources[path][0].toUpperCase()}${data.sources[path].slice(1)}`)
  const hint = (path: SettingPath, extra?: string): ReactNode => {
    const parts: ReactNode[] = [t('settings.sourceOf', { source: sourceLabel(path) })]
    const variable = data.overrides[path]
    if (variable) {
      // The variable is a machine name: mono, inside the translated sentence.
      const [before, after = ''] = t('settings.envOverride', { variable: ENV_MARK }).split(ENV_MARK)
      parts.push(<>{before}<code className="font-mono text-[12px]">{variable}</code>{after}</>)
    }
    const configuredValue = valueAt(data.configured, path)
    const effectiveValue = valueAt(data.effective, path)
    if (configuredValue !== effectiveValue) {
      parts.push(t('settings.configuredValue', { value: configuredValue }))
      parts.push(t('settings.effectiveValue', { value: effectiveValue }))
    }
    if (extra) parts.push(extra)
    return parts.map((part, index) => <Fragment key={index}>{index > 0 && ' · '}{part}</Fragment>)
  }
  const error = (key: keyof SettingsValidationErrors) => errors[key] ? t(errors[key]!) : undefined
  const pendingCount = (paths: SettingPath[]) => paths.filter(path => data.pending_restart.includes(path as EditableSettingPath)).length

  const section = (key: SettingsSectionKey, title: string, children: ReactNode) => {
    const fields = sectionFields[key]
    const dirty = fields.some(field => draft[field] !== baseDraft[field])
    return (
      <form id={`settings-form-${key}`} noValidate onSubmit={event => { event.preventDefault(); onSave(key) }}>
        <SettingsSection
          title={title}
          pendingRestart={pendingCount(fields.map(field => draftPaths[field]))}
          actions={{ dirty, disabled: readOnly || pending, saving: savingScope === key, onReset: () => onReset(fields) }}
        >
          {children}
        </SettingsSection>
      </form>
    )
  }

  if (tab === 'basic') return section('basic', t('settings.basic'), <>
    <SettingRow label={label('server.host')} hint={hint('server.host')}><Input className="bg-muted font-mono" value={data.configured.server.host} readOnly /></SettingRow>
    <SettingRow label={label('server.port')} hint={hint('server.port')}><Input className="bg-muted tabular-nums" value={String(data.configured.server.port)} readOnly /></SettingRow>
    <SettingRow label={label('server.log_level')} hint={hint('server.log_level')} disabled={isDisabled('server.log_level')}>
      <NativeSelect value={draft.logLevel} onChange={event => onChange('logLevel', event.target.value as SettingsDraft['logLevel'])} disabled={isDisabled('server.log_level')}>
        <option value="debug">debug</option>
        <option value="info">info</option>
        <option value="warn">warn</option>
        <option value="error">error</option>
      </NativeSelect>
    </SettingRow>
  </>)

  if (tab === 'cache') return section('cache', t('settings.cachePolicy'), <>
    <SettingRow
      label={label('cache.max_size_gb')}
      invalid={Boolean(error('maxSizeGB'))}
      disabled={isDisabled('cache.max_size_gb')}
      error={error('maxSizeGB')}
      hint={hint('cache.max_size_gb', t('settings.cacheSizeAutomaticHint'))}
      extra={data.cache_runtime && (
        <div data-settings-cache-runtime className="settings-usage">
          <p>{t(data.cache_runtime.automatic ? 'settings.cacheRuntimeAutomatic' : 'settings.cacheRuntimeFixed', { size: formatBytes(data.cache_runtime.effective_max_bytes) })}</p>
          {data.cache_runtime.shares.map(share => (
            <p key={share.adapter_type} data-settings-cache-share={share.adapter_type}>
              {t('settings.cacheShareUsage', { ecosystem: ecosystemLabel(share.adapter_type), percent: share.percent, used: formatBytes(share.used_bytes), max: formatBytes(share.max_bytes) })}
            </p>
          ))}
        </div>
      )}
    >
      <Input aria-invalid={Boolean(error('maxSizeGB')) || undefined} className="tabular-nums" id="setting-cache-max-size" type="number" min={0} step={1} required value={draft.maxSizeGB} onChange={event => onChange('maxSizeGB', event.target.value)} disabled={isDisabled('cache.max_size_gb')} />
    </SettingRow>
    <SettingRow label={label('cache.lru_threshold')} invalid={Boolean(error('lruThreshold'))} disabled={isDisabled('cache.lru_threshold')} error={error('lruThreshold')} hint={hint('cache.lru_threshold')}>
      <Input aria-invalid={Boolean(error('lruThreshold')) || undefined} className="tabular-nums" id="setting-cache-lru-threshold" type="number" min={1} max={100} step={1} required value={draft.lruThreshold} onChange={event => onChange('lruThreshold', event.target.value)} disabled={isDisabled('cache.lru_threshold')} />
    </SettingRow>
    <SettingRow label={label('cache.metadata_ttl')} invalid={Boolean(error('metadataTTL'))} disabled={isDisabled('cache.metadata_ttl')} error={error('metadataTTL')} hint={hint('cache.metadata_ttl', t('settings.metadataTTLHint'))}>
      <Input aria-invalid={Boolean(error('metadataTTL')) || undefined} className="tabular-nums" id="setting-cache-metadata-ttl" required value={draft.metadataTTL} onChange={event => onChange('metadataTTL', event.target.value)} disabled={isDisabled('cache.metadata_ttl')} />
    </SettingRow>
  </>)

  if (tab === 'storage') return (
    <SettingsSection title={t('settings.storageBackend')} readOnly>
      <SettingRow label={label('storage.type')} hint={hint('storage.type')}><Input className="bg-muted" value={data.configured.storage.type} readOnly /></SettingRow>
      <SettingRow label={label('storage.path')} hint={hint('storage.path')}><Input className="bg-muted font-mono" value={data.configured.storage.path} readOnly /></SettingRow>
      <SettingRow label={label('database.driver')} hint={hint('database.driver')}><Input className="bg-muted" value={data.configured.database.driver} readOnly /></SettingRow>
    </SettingsSection>
  )

  if (tab === 'auth') return section('auth', t('settings.authSecurity'), (
    <SettingRow label={label('auth.token_ttl')} invalid={Boolean(error('tokenTTL'))} disabled={isDisabled('auth.token_ttl')} error={error('tokenTTL')} hint={hint('auth.token_ttl', t('settings.sessionHint'))}>
      <Input aria-invalid={Boolean(error('tokenTTL')) || undefined} className="tabular-nums" id="setting-auth-token-ttl" required value={draft.tokenTTL} onChange={event => onChange('tokenTTL', event.target.value)} disabled={isDisabled('auth.token_ttl')} />
    </SettingRow>
  ))

  return null
}
