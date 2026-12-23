import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Field, FieldLabel, FieldError, FieldDescription } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { Toggle } from '@/components/ui/toggle'
import EcosystemIcon, { type EcosystemType } from '../components/EcosystemIcon'
import Icon from '../components/Icon'
import { ecosystemDefaults } from './defaults'
import { toggleEcosystem, type SetupDraft, type SetupDraftChange, type SetupField } from './setupDraft'

interface AdvancedSettingsProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  draft: SetupDraft
  onChange: (change: SetupDraftChange) => void
  /** The error to show on a field now, if any. */
  errorText: (field: SetupField) => string | undefined
  disabled: boolean
  /** The size, in GiB, the automatic cache would have now; null when unknown. */
  cacheAutomaticSizeGB: number | null
  /** The Upstreams of the enabled ecosystems. */
  children: ReactNode
}

/** The settings with defaults that most instances keep: runtime, ecosystems and their Upstreams. */
export default function AdvancedSettings({
  open, onOpenChange, draft, onChange, errorText, disabled, cacheAutomaticSizeGB, children,
}: AdvancedSettingsProps) {
  const { t } = useTranslation()
  const portError = errorText('port')
  const storageError = errorText('storagePath')
  const cacheSizeError = errorText('cacheSizeGB')
  const egressProxyError = errorText('egressProxy')
  const selectedError = errorText('selected')

  return (
    <details
      open={open}
      onToggle={(event) => onOpenChange(event.currentTarget.open)}
      data-setup-panel
      className="setup-panel overflow-hidden rounded-lg bg-card shadow-[var(--shadow-card)]"
    >
      <summary className="stripe-focus-ring flex min-h-[var(--ui-panel-head)] cursor-pointer py-1.5 list-none items-center gap-3 rounded-lg px-3 text-left [&::-webkit-details-marker]:hidden">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-[var(--muted)] text-[var(--muted-foreground)]">
          <Icon name="tune" size="sm" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold leading-5 text-[var(--foreground)]">{t('setup.advanced_settings')}</span>
          <span className="mt-0.5 block text-[12px] leading-[18px] text-[var(--muted-foreground)]">
            {t('setup.advanced_summary', { port: draft.port, count: draft.selected.size })}
          </span>
        </span>
        <Icon
          name="expand_more"
          size="sm"
          className={`shrink-0 transition-transform duration-[var(--ui-transition-duration)] ${open ? 'rotate-180' : ''}`}
        />
      </summary>

      <div className="px-3 pb-3 pt-3 shadow-[inset_0_1px_0_var(--divider)]">
        <p className="mb-4 max-w-[68ch] text-[13px] leading-5 text-[var(--muted-foreground)]">
          {t('setup.advanced_hint')}
        </p>

        <section aria-labelledby="setup-runtime-heading">
          <h2 id="setup-runtime-heading" className="mb-3 text-[14px] font-[600] leading-5 text-[var(--foreground)]">
            {t('setup.runtime_settings')}
          </h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field invalid={Boolean(portError)} disabled={disabled}>
              <FieldLabel>{t('setup.port')}</FieldLabel>
              <Input aria-invalid={Boolean(portError) || undefined}
                type="number"
                value={draft.port}
                min={1}
                max={65535}
                disabled={disabled}
                onChange={(event) => onChange({ port: Number(event.target.value) })}
              />
              {(portError) && <FieldError match>{portError}</FieldError>}
            </Field>
            <Field invalid={Boolean(storageError)} disabled={disabled}>
              <FieldLabel>{t('setup.storage_path')}</FieldLabel>
              <Input aria-invalid={Boolean(storageError) || undefined} className="font-mono"
                value={draft.storagePath}
                disabled={disabled}
                onChange={(event) => onChange({ storagePath: event.target.value })}
              />
              {(storageError) && <FieldError match>{storageError}</FieldError>}
            </Field>
            <Field invalid={Boolean(cacheSizeError)} disabled={disabled}>
              <FieldLabel>{t('setup.cache_size')}</FieldLabel>
              <NativeSelect
                value={draft.cacheMode}
                disabled={disabled}
                onChange={(event) => onChange({ cacheMode: event.target.value === 'fixed' ? 'fixed' : 'automatic' })}
              >
                <option value="automatic">
                  {cacheAutomaticSizeGB !== null
                    ? t('setup.cache_size_automatic_now', { size: cacheAutomaticSizeGB })
                    : t('setup.cache_size_automatic')}
                </option>
                <option value="fixed">{t('setup.cache_size_fixed')}</option>
              </NativeSelect>
              <FieldDescription>{t('setup.cache_size_hint')}</FieldDescription>
            </Field>
            {draft.cacheMode === 'fixed' && (
              <Field invalid={Boolean(cacheSizeError)} disabled={disabled}>
                <FieldLabel>{t('setup.cache_size_gb')}</FieldLabel>
                <Input aria-invalid={Boolean(cacheSizeError) || undefined}
                  type="number"
                  min={1}
                  max={100000}
                  value={draft.cacheSizeGB}
                  disabled={disabled}
                  onChange={(event) => onChange({ cacheSizeGB: event.target.value })}
                />
                {(cacheSizeError) && <FieldError match>{cacheSizeError}</FieldError>}
              </Field>
            )}
          </div>
          <details className="mt-4" data-setup-egress-proxy open={Boolean(egressProxyError) || undefined}>
            <summary className="stripe-focus-ring w-fit cursor-pointer rounded-sm text-[13px] font-[500] text-[var(--foreground)]">
              {t('setup.egress_proxy')}
            </summary>
            <Field className="mt-3" invalid={Boolean(egressProxyError)} disabled={disabled}>
              <FieldLabel>{t('setup.egress_proxy_url')}</FieldLabel>
              <Input aria-invalid={Boolean(egressProxyError) || undefined} className="font-mono"
                value={draft.egressProxy}
                placeholder="http://127.0.0.1:7890"
                autoCapitalize="none"
                spellCheck={false}
                disabled={disabled}
                onChange={(event) => onChange({ egressProxy: event.target.value })}
              />
              {(egressProxyError) ? <FieldError match>{egressProxyError}</FieldError> : <FieldDescription>{t('setup.egress_proxy_hint')}</FieldDescription>}
            </Field>
          </details>
        </section>

        <section aria-labelledby="setup-ecosystems-heading" className="mt-7">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 id="setup-ecosystems-heading" className="text-[14px] font-[600] leading-5 text-[var(--foreground)]">
                {t('setup.select_ecosystems')}
              </h2>
              <p className="mt-1 text-[12px] leading-[18px] text-[var(--muted-foreground)]">{t('setup.select_ecosystems_hint')}</p>
            </div>
            <span className="font-mono text-[12px] leading-[18px] text-[var(--muted-foreground)]">
              {t('setup.enabled_count', { count: draft.selected.size })}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 min-[380px]:grid-cols-2">
            {ecosystemDefaults.map((ecosystem) => {
              const selected = draft.selected.has(ecosystem.key)
              return (
                <Toggle
                  key={ecosystem.key}
                  type="button"
                  pressed={selected}
                  disabled={disabled}
                  className="stripe-focus-ring flex min-h-[var(--ui-control-md)] items-center gap-2 rounded-md border px-2.5 text-left transition-[background,border-color,color] duration-[var(--ui-transition-duration)]"
                  style={{
                    borderColor: selected ? 'var(--brand)' : 'var(--border)',
                    background: selected ? 'var(--brand-soft)' : 'var(--card)',
                    color: selected ? 'var(--brand-text)' : 'var(--foreground)',
                  }}
                  onPressedChange={() => onChange((latest) => toggleEcosystem(latest, ecosystem.key))}
                >
                  <EcosystemIcon type={ecosystem.key as EcosystemType} size={17} decorative />
                  <span className="min-w-0 flex-1 text-[12px] font-[500] leading-[18px]">{ecosystem.label}</span>
                  <Icon name={selected ? 'check' : 'add'} size="sm" />
                </Toggle>
              )
            })}
          </div>
          {selectedError && (
            <p role="alert" className="mt-2 text-[12px] leading-[18px] text-[var(--danger-text)]">
              {selectedError}
            </p>
          )}
        </section>

        {children}
      </div>
    </details>
  )
}
