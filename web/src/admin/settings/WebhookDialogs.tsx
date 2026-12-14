import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import type { WebhookConfig } from '@/lib/adminApi.types'

import { eventValues, PLATFORM_OPTIONS, WEBHOOK_EVENTS, type WebhookForm } from './webhookForm'

interface WebhookFormDialogProps {
  open: boolean
  editing: boolean
  form: WebhookForm
  setForm: (update: (current: WebhookForm) => WebhookForm) => void
  saving: boolean
  validCooldown: boolean
  error: string | null
  onSave: () => void
  onClose: () => void
}

/** Add or edit a notification target; the address is never shown again after saving. */
export function WebhookFormDialog({ open, editing, form, setForm, saving, validCooldown, error, onSave, onClose }: WebhookFormDialogProps) {
  const { t } = useTranslation()
  const guide = t(`webhook.guides.${form.platform}`, { defaultValue: '' })
  const current = eventValues(form.events)
  const hasEvents = current.length > 0
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !saving) onClose() }} modal>
      <DialogContent className="sm:max-w-[480px]" finalFocus={true} closeDisabled={saving}>
        <DialogTitle>{editing ? t('webhook.editWebhook') : t('webhook.addWebhook')}</DialogTitle>
        <form className="flex flex-col gap-4" onSubmit={event => { event.preventDefault(); onSave() }}>
          <Field>
            <FieldLabel>{t('webhook.name')}</FieldLabel>
            <Input value={form.name} onChange={event => setForm(value => ({ ...value, name: event.target.value }))} placeholder={t('webhook.namePlaceholder')} />
          </Field>
          <Field>
            <FieldLabel>{t('webhook.platform')}</FieldLabel>
            <NativeSelect value={form.platform} onChange={event => setForm(value => ({ ...value, platform: event.target.value as WebhookConfig['platform'] }))}>
              {PLATFORM_OPTIONS.map(platform => <option key={platform} value={platform}>{t(`webhook.platforms.${platform}`)}</option>)}
            </NativeSelect>
          </Field>
          {guide && <p className="text-[12px] leading-[18px] text-muted-foreground">{t('webhook.guideTitle')}: {guide}</p>}
          <Field>
            <FieldLabel>{t('webhook.url')}</FieldLabel>
            <Input className="font-mono" value={form.url} onChange={event => setForm(value => ({ ...value, url: event.target.value }))} placeholder={t('webhook.urlPlaceholder')} />
            <FieldDescription>{t('webhook.addressPrivate')}</FieldDescription>
          </Field>
          <label className="flex min-h-10 items-center gap-2 text-[13px]"><Checkbox checked={form.enabled} onCheckedChange={enabled => setForm(value => ({ ...value, enabled }))} />{t('webhook.enabled')}</label>
          <fieldset aria-invalid={!hasEvents || undefined} aria-describedby={!hasEvents ? 'webhook-events-error' : undefined}>
            <legend className="mb-1 text-[13px] font-medium">{t('webhook.events')}</legend>
            <div className="grid gap-x-3 sm:grid-cols-2">
              {WEBHOOK_EVENTS.map(eventName => {
                const selected = current.includes(eventName)
                return (
                  <label key={eventName} className="flex min-h-10 cursor-pointer items-center gap-2 text-[13px] text-foreground-2">
                    <Checkbox
                      checked={selected}
                      onCheckedChange={() => {
                        const next = selected ? current.filter(value => value !== eventName) : [...current, eventName]
                        setForm(value => ({ ...value, events: next.join(',') }))
                      }}
                    />
                    {t(`webhook.events_list.${eventName}`)}
                  </label>
                )
              })}
            </div>
            {!hasEvents && (
              <p id="webhook-events-error" role="alert" className="mt-1 text-[12px] leading-[18px] text-danger-text">{t('webhook.eventRequired')}</p>
            )}
          </fieldset>
          <Field invalid={!validCooldown}>
            <FieldLabel>{t('webhook.cooldown')}</FieldLabel>
            <Input className="tabular-nums" type="number" required value={form.cooldown_minutes} min={5} max={1440} step={1} onChange={event => setForm(value => ({ ...value, cooldown_minutes: event.target.value }))} />
            {!validCooldown && <FieldError>{t('webhook.cooldownInvalid')}</FieldError>}
          </Field>
          {error && <Notice tone="danger">{error}</Notice>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{t('cancel')}</Button>
            <Button type="submit" aria-busy={saving || undefined} disabled={saving || !form.name.trim() || !form.url.trim() || !hasEvents || !validCooldown}>{saving ? t('saving') : t('save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

interface WebhookDeleteDialogProps {
  open: boolean
  name: string
  pending: boolean
  error: string | null
  returnFocus: RefObject<HTMLButtonElement | null>
  onConfirm: () => void
  onClose: () => void
}

export function WebhookDeleteDialog({ open, name, pending, error, returnFocus, onConfirm, onClose }: WebhookDeleteDialogProps) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !pending) onClose() }} modal>
      <DialogContent className="sm:max-w-[440px]" finalFocus={returnFocus} closeDisabled={pending}>
        <DialogTitle>{t('webhook.deleteConfirmNamed', { name })}</DialogTitle>
        <DialogDescription>{t('webhook.deleteWarning')}</DialogDescription>
        {error && <Notice tone="danger">{error}</Notice>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>{t('cancel')}</Button>
          <Button type="button" variant="destructive" aria-busy={pending || undefined} disabled={pending} onClick={onConfirm}>{pending ? t('deleting') : t('delete')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
