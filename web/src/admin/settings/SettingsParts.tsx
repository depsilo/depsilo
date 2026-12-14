import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'

import './settings.css'

interface SettingRowProps {
  label: string
  /** The control: an Input or NativeSelect. */
  children: ReactNode
  /** Source, override and default text (FieldDescription), shown when there is no error. */
  hint?: ReactNode
  error?: string
  /** More facts under the hint (the cache's runtime size). */
  extra?: ReactNode
  invalid?: boolean
  disabled?: boolean
}

/** One setting: label, field, and the source/default hint in its own column. */
export function SettingRow({ label, children, hint, error, extra, invalid, disabled }: SettingRowProps) {
  return (
    <Field className="settings-row" invalid={invalid} disabled={disabled}>
      <FieldLabel>{label}</FieldLabel>
      {children}
      {(error || hint || extra) && (
        <div className="settings-hint">
          {error ? <FieldError match>{error}</FieldError> : hint ? <FieldDescription>{hint}</FieldDescription> : null}
          {extra}
        </div>
      )}
    </Field>
  )
}

interface SettingsSectionProps {
  title: string
  /** Fields of this section waiting for a restart (their count shows as a chip). */
  pendingRestart?: number
  readOnly?: boolean
  /** Section Save and Reset; absent for a read-only section. */
  actions?: {
    dirty: boolean
    disabled: boolean
    saving: boolean
    onReset: () => void
  }
  children: ReactNode
}

/** A settings section: a panel of rows with its own Reset and Save in the footer. */
export function SettingsSection({ title, pendingRestart = 0, readOnly, actions, children }: SettingsSectionProps) {
  const { t } = useTranslation()
  return (
    <AdminPanel
      title={title}
      chip={readOnly ? <PanelChip>{t('nav.readonly')}</PanelChip> : pendingRestart > 0 ? <PanelChip tone="warning">{t('settings.requiresRestart')}</PanelChip> : undefined}
      footer={actions && (
        <>
          <p className="mr-auto min-w-0 text-[12px] leading-[18px] text-muted-foreground">{actions.dirty ? t('settings.sectionDirty') : t('settings.sectionClean')}</p>
          <Button type="button" variant="outline" size="sm" disabled={!actions.dirty || actions.disabled} onClick={actions.onReset}>{t('settings.resetSection')}</Button>
          <Button type="submit" size="sm" aria-busy={actions.saving || undefined} disabled={actions.disabled}>{actions.saving ? t('saving') : t('settings.saveSection')}</Button>
        </>
      )}
      data-settings-section
    >
      <div className="settings-rows">{children}</div>
    </AdminPanel>
  )
}
