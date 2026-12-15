import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import type { AdminSettingsResponse, EditableSettingPath, SettingPath, UpdateAdminSettingsResponse } from '@/lib/adminApi.types'

import { draftPaths, type SettingsDraft } from './settingsDraft'

function useFieldList() {
  const { t, i18n } = useTranslation()
  return (paths: readonly SettingPath[]) => new Intl.ListFormat(
    i18n.resolvedLanguage?.startsWith('zh') ? 'zh-CN' : 'en-US',
    { style: 'long', type: 'conjunction' },
  ).format(paths.map(path => t(`settings.fields.${path}`)))
}

interface SettingsNoticesProps {
  data: AdminSettingsResponse
  dirtyCount: number
  draftNote: string
  onReview: () => void
  onDiscard: () => void
  discardDisabled: boolean
  /** The stale message, or null while the last read succeeded. */
  stale: string | null
  refreshing: boolean
  onRefresh: () => unknown
  inlineError: string | null
  lastResult: UpdateAdminSettingsResponse | null
  canWrite: boolean
}

/**
 * What the page needs the operator to know before the sections, most urgent
 * first: unsaved edits, a stale read, a failed save, the last save's result,
 * values waiting for a restart, and why the form is read-only.
 */
export function SettingsNotices({ data, dirtyCount, draftNote, onReview, onDiscard, discardDisabled, stale, refreshing, onRefresh, inlineError, lastResult, canWrite }: SettingsNoticesProps) {
  const { t } = useTranslation()
  const fieldList = useFieldList()
  const result = (title: string, paths: EditableSettingPath[], tone: 'ok' | 'warning') => paths.length ? (
    <Notice tone={tone} title={title}><p>{fieldList(paths)}</p></Notice>
  ) : null
  return (
    <>
      {dirtyCount > 0 && (
        <Notice
          tone="info"
          role="status"
          icon="edit"
          title={t('settings.dirtyCount', { count: dirtyCount })}
          action={<>
            <Button variant="outline" size="sm" onClick={onReview}>{t('settings.reviewChanges')}</Button>
            <Button variant="ghost" size="sm" disabled={discardDisabled} onClick={onDiscard}>{t('settings.discardChanges')}</Button>
          </>}
        >
          <p>{draftNote}</p>
        </Notice>
      )}
      {stale && <StaleDataNotice message={stale} refreshing={refreshing} onRefresh={onRefresh} />}
      {inlineError && <Notice tone="danger" title={t('settings.saveError')}><p>{inlineError}</p></Notice>}
      {lastResult && result(t('settings.appliedNowTitle'), lastResult.applied_now, 'ok')}
      {lastResult && result(t('settings.blockedOverrideTitle'), lastResult.blocked_by_override, 'warning')}
      {data.pending_restart.length > 0 && (
        <Notice tone="warning" title={lastResult?.restart_required.length ? t('settings.restartRequiredTitle') : t('settings.pendingRestartTitle')}>
          <p>{t('settings.pendingRestartField', { fields: fieldList(data.pending_restart) })}</p>
        </Notice>
      )}
      {!canWrite && <Notice tone="warning">{t('settings.readOnlyPrincipal')}</Notice>}
      {!data.config_writable && <Notice tone="warning" title={t('settings.configReadOnlyTitle')}><p>{t('settings.configReadOnlyBody')}</p></Notice>}
      <Notice tone="info" variant="line" className="text-[12px] leading-[18px] text-muted-foreground">{t('settings.hotReloadNote')}</Notice>
    </>
  )
}

interface SettingsReviewDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  data: AdminSettingsResponse
  changed: (keyof SettingsDraft)[]
  base: SettingsDraft
  draft: SettingsDraft
  error: string | null
  saveDisabled: boolean
  onSave: () => void
}

/** Every pending change across sections, with how each one takes effect. */
export function SettingsReviewDialog({ open, onOpenChange, data, changed, base, draft, error, saveDisabled, onSave }: SettingsReviewDialogProps) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogTitle>{t('settings.reviewChanges')}</DialogTitle>
        <DialogDescription>{t('settings.reviewHint')}</DialogDescription>
        {error && <Notice tone="danger">{error}</Notice>}
        <dl className="flex flex-col">
          {changed.map(key => {
            const path = draftPaths[key]
            return (
              <div key={key} className="grid gap-0.5 py-2 shadow-[inset_0_-1px_0_var(--divider)] last:shadow-none">
                <dt className="text-[13px] leading-5 font-medium">{t(`settings.fields.${path}`)}</dt>
                <dd className="text-[12px] leading-[18px] tabular-nums break-all">{base[key]} → {draft[key]}</dd>
                <dd className="text-[12px] leading-[18px] text-muted-foreground">{data.overrides[path] ? t('settings.envOverride', { variable: data.overrides[path] }) : key === 'logLevel' ? t('settings.appliedNowTitle') : t('settings.requiresRestart')}</dd>
              </div>
            )
          })}
        </dl>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t('common.close')}</Button>
          <Button disabled={saveDisabled} onClick={onSave}>{t('settings.saveAll')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
