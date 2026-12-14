import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { MarkWord } from '@/admin/components/MarkWord'
import { Notice } from '@/admin/components/Notice'
import { dangerOnHover } from '@/admin/components/RowIconAction'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'

import './authentication.css'

interface EditorStatusPanelProps {
  name: string
  protocol: 'OIDC' | 'LDAP'
  /** The running state's word, or null while the source is being created. */
  running: { on: boolean; label: string } | null
  /** Re-read the sources; absent while creating. */
  refresh?: { disabled: boolean; onClick: () => void }
  children: ReactNode
}

/**
 * The editor's first panel: the source's name, protocol and running state in
 * the header, what editing it changes in the body, and the refresh action.
 */
export function EditorStatusPanel({ name, protocol, running, refresh, children }: EditorStatusPanelProps) {
  const { t } = useTranslation()
  return (
    <AdminPanel
      title={<span className="truncate">{name}</span>}
      chip={<PanelChip>{protocol}</PanelChip>}
      extra={running && (
        <MarkWord kind={running.on ? 'ok' : 'standby'} className="min-w-0 truncate text-[12px] leading-[18px] text-foreground-2">
          {t('authentication.running')}: {running.label}
        </MarkWord>
      )}
      action={refresh && (
        <Button variant="outline" size="xs" disabled={refresh.disabled} onClick={refresh.onClick}>
          <Icon name="refresh" size="sm" />{t('now.refresh')}
        </Button>
      )}
      data-auth-status
    >
      <div className="space-y-1 text-[13px] leading-5 text-foreground-2">{children}</div>
    </AdminPanel>
  )
}

interface EditorSaveBarProps {
  dirty: boolean
  discardDisabled: boolean
  submitDisabled: boolean
  onDiscard: () => void
}

/** The form's footer: whether there are unsaved edits, then discard and review-and-save. */
export function EditorSaveBar({ dirty, discardDisabled, submitDisabled, onDiscard }: EditorSaveBarProps) {
  const { t } = useTranslation()
  return (
    <>
      <p className="mr-auto min-w-0 text-[12px] leading-[18px] text-muted-foreground">{t(dirty ? 'authentication.unsaved' : 'authentication.restartHint')}</p>
      <Button type="button" variant="outline" size="sm" disabled={discardDisabled} onClick={onDiscard}>{t('authentication.discard')}</Button>
      <Button type="submit" size="sm" disabled={submitDisabled}>{t('authentication.reviewSave')}</Button>
    </>
  )
}

/** Removing the source: a quiet panel at the end of the editor, never a primary action. */
export function RemovePanel({ disabled, envBlocked, onRemove }: { disabled: boolean; envBlocked: boolean; onRemove: () => void }) {
  const { t } = useTranslation()
  return (
    <AdminPanel
      title={t('authentication.removeTitle')}
      action={(
        <Button variant="outline" size="xs" className={dangerOnHover} disabled={disabled} onClick={onRemove}>
          {t('authentication.removeSource')}
        </Button>
      )}
    >
      <div className="space-y-1 text-[13px] leading-5 text-foreground-2">
        <p>{t('authentication.removeHint')}</p>
        {envBlocked && <p className="text-muted-foreground">{t('authentication.envDeleteBlocked')}</p>}
      </div>
    </AdminPanel>
  )
}

/** The editor's page-level notices, in one place so both protocols read the same. */
export function EditorNotices({ pending, sessions, saved, stale, staleDisabled, onRefresh, viewOnly, readOnlyConfig, extra }: {
  pending: boolean
  sessions?: string
  saved: boolean
  stale: boolean
  staleDisabled: boolean
  onRefresh: () => void
  viewOnly: boolean
  readOnlyConfig: boolean
  extra?: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <>
      {pending && <Notice tone="warning">{t('authentication.pendingRestart')}{sessions && <span className="block">{sessions}</span>}</Notice>}
      {saved && <Notice tone="ok" role="status">{t('authentication.saved')}</Notice>}
      {stale && (
        <Notice tone="warning" action={<Button variant="outline" size="sm" disabled={staleDisabled} onClick={onRefresh}>{t('now.refresh')}</Button>}>
          {t('authentication.stale')}
        </Notice>
      )}
      {viewOnly && <Notice tone="info">{t('authentication.localAdminRequired')}</Notice>}
      {readOnlyConfig && <Notice tone="warning">{t('authentication.readonlyConfig')}</Notice>}
      {extra}
    </>
  )
}

export interface ReviewRow {
  key: string
  label: string
  before: string
  after: string
}

/** The review dialog's changed fields: the field, its saved value and what it becomes. */
export function ReviewChanges({ rows }: { rows: ReviewRow[] }) {
  const { t } = useTranslation()
  if (!rows.length) return null
  return (
    <dl className="auth-review" aria-label={t('authentication.reviewTitle')}>
      {rows.map(row => (
        <div key={row.key} className="auth-review-row">
          <dt>{row.label}</dt>
          <dd className="text-muted-foreground">{t('authentication.before')}: {row.before}</dd>
          <dd>{t('authentication.after')}: {row.after}</dd>
        </div>
      ))}
    </dl>
  )
}
