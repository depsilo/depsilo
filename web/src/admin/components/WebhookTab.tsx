import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Field, FieldLabel, FieldDescription, FieldError } from '@/components/ui/field'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import Icon from '@/components/Icon'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

import { Input } from '@/components/ui/input'
import QueryErrorState from '@/components/QueryErrorState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { NativeSelect } from '@/components/ui/native-select'
import { useAppToast } from '@/components/Toast'
import { usePrincipal } from '@/hooks/usePrincipal'
import { webhookApi } from '@/lib/api'
import type { WebhookConfig } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'

const PLATFORM_OPTIONS = ['slack', 'dingtalk', 'wecom', 'feishu', 'generic'] as const
const WEBHOOK_EVENTS = [
  'upstream_down',
  'quarantine_blocked',
  'malware_blocked',
  'tamper_detected',
  'integrity_mismatch',
] as const

function eventValues(events: string): string[] {
  if (events === '*') return [...WEBHOOK_EVENTS]
  return [...new Set(events.split(',').map(value => value.trim()).filter(Boolean))]
}

interface WebhookForm {
  name: string
  platform: WebhookConfig['platform']
  url: string
  events: string
  cooldown_minutes: string
  enabled: boolean
}

const emptyForm = (): WebhookForm => ({
  name: '',
  platform: 'dingtalk',
  url: '',
  events: '*',
  cooldown_minutes: '30',
  enabled: true,
})

export default function WebhookTab() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const { canWrite } = usePrincipal()
  const deleteTriggerRef = useRef<HTMLButtonElement>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [deleteId, setDeleteId] = useState<number | null>(null)
  const [form, setForm] = useState<WebhookForm>(emptyForm)
  const [now, setNow] = useState(() => Date.now())
  const [testResults, setTestResults] = useState<Record<number, string>>({})

  useEffect(() => {
    const updateNow = () => setNow(Date.now())
    const interval = window.setInterval(updateNow, 60_000)
    window.addEventListener('focus', updateNow)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', updateNow)
    }
  }, [])

  const query = useQuery({
    queryKey: ['admin', 'webhooks'],
    queryFn: async ({ signal }) => (await webhookApi.list({ signal })).data,
    retry: false,
  })

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['admin', 'webhooks'] })
  const showFailure = (error: unknown, fallback: string) => {
    toast.show({ tone: 'danger', message: getApiError(error).message || fallback })
  }

  const createMutation = useMutation({
    mutationFn: (data: Partial<WebhookConfig>) => webhookApi.create(data),
    onSuccess: () => {
      void refresh()
      closeForm()
      toast.show({ tone: 'success', message: t('webhook.created') })
    },
    onError: error => showFailure(error, t('webhook.saveError')),
  })

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: Partial<WebhookConfig> }) => webhookApi.update(id, data),
    onSuccess: () => {
      void refresh()
      closeForm()
      toast.show({ tone: 'success', message: t('webhook.updated') })
    },
    onError: error => showFailure(error, t('webhook.saveError')),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: number) => webhookApi.delete(id),
    onSuccess: () => {
      void refresh()
      setDeleteId(null)
      toast.show({ tone: 'success', message: t('webhook.deleted') })
    },
    onError: error => showFailure(error, t('webhook.deleteError')),
  })

  const testMutation = useMutation({
    mutationFn: (id: number) => webhookApi.test(id),
    onSuccess: (_response, id) => {
      setTestResults(current => ({ ...current, [id]: t('webhook.testSent') }))
      setNow(Date.now())
      void refresh()
      toast.show({ tone: 'success', message: t('webhook.testSent') })
    },
    onError: (error, id) => {
      setTestResults(current => ({ ...current, [id]: getApiError(error).message }))
      showFailure(error, t('webhook.testError'))
    },
  })
  const toggleMutation = useMutation({
    mutationFn: (webhook: WebhookConfig) => webhookApi.update(webhook.id, { enabled: !webhook.enabled }),
    onSuccess: refresh,
  })

  const openCreate = () => {
    createMutation.reset()
    updateMutation.reset()
    setEditingId(null)
    setForm(emptyForm())
    setFormOpen(true)
  }

  const openEdit = (webhook: WebhookConfig) => {
    createMutation.reset()
    updateMutation.reset()
    setEditingId(webhook.id)
    setForm({
      name: webhook.name,
      platform: webhook.platform,
      url: webhook.url,
      events: webhook.events,
      cooldown_minutes: String(webhook.cooldown_minutes),
      enabled: webhook.enabled,
    })
    setFormOpen(true)
  }

  const closeForm = () => {
    setFormOpen(false)
    setEditingId(null)
  }

  const save = () => {
    if (!canWrite || eventValues(form.events).length === 0 || !validCooldown) return
    const data: Partial<WebhookConfig> = {
      name: form.name.trim(),
      platform: form.platform,
      url: form.url.trim(),
      events: form.events,
      cooldown_minutes: Number(form.cooldown_minutes),
      enabled: form.enabled,
    }
    if (editingId !== null) updateMutation.mutate({ id: editingId, data })
    else createMutation.mutate(data)
  }

  const formatLastSent = (timestamp: string | null) => {
    if (timestamp === null) return t('webhook.never')
    const sentAt = Date.parse(timestamp)
    if (!Number.isFinite(sentAt)) return t('webhook.never')
    const minutes = Math.max(0, Math.floor((now - sentAt) / 60_000))
    if (minutes < 1) return t('webhook.justNow')
    if (minutes < 60) return t('webhook.minutesAgo', { count: minutes })
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return t('webhook.hoursAgo', { count: hours })
    return t('webhook.daysAgo', { count: Math.floor(hours / 24) })
  }

  const guide = t(`webhook.guides.${form.platform}`, { defaultValue: '' })
  const saving = createMutation.isPending || updateMutation.isPending
  const hasEvents = eventValues(form.events).length > 0
  const validCooldown = /^\d+$/.test(form.cooldown_minutes) && Number(form.cooldown_minutes) >= 5 && Number(form.cooldown_minutes) <= 1440
  const saveError = editingId === null ? createMutation.error : updateMutation.error
  const deletingWebhook = query.data?.find(webhook => webhook.id === deleteId)
  const displayAddress = (value: string) => {
    try { const url = new URL(value); return `${url.protocol}//${url.host}/***` } catch { return '***' }
  }

  return (
    <div className="min-w-0">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-[13px] leading-5 text-[var(--muted-foreground)]">{t('webhook.description')}</p>
        {canWrite && (
          <Button type="button" onClick={openCreate}>{t('webhook.addWebhook')}</Button>
        )}
      </div>

      <div aria-busy={query.isPending || undefined} className="min-w-0">
        {query.isPending ? (
          <Skeleton className="h-40 rounded-md bg-[var(--muted)]" />
        ) : query.isError && !query.data ? (
          <QueryErrorState message={getApiError(query.error).status === 403 ? t('common.permissionDenied') : getApiError(query.error).message} onRetry={() => { void query.refetch() }} />
        ) : (
          <div>
          {query.data && query.isRefetchError && (
            <div className="mb-3">
              <StaleDataNotice refreshing={query.isFetching} onRefresh={() => query.refetch()} />
            </div>
          )}
          {!query.data?.length ? <Empty style={{ minHeight: 180 }}><EmptyHeader><EmptyMedia variant="icon"><Icon name={"notifications_off"} size="sm" /></EmptyMedia><EmptyTitle>{t('webhook.noWebhooks')}</EmptyTitle></EmptyHeader></Empty> : <div className="divide-y divide-[var(--border)]">
            {query.data.map(webhook => (
              <article key={webhook.id} className="flex min-w-0 flex-col gap-3 py-4 md:flex-row md:items-start md:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <strong className="text-[14px] font-[600] text-[var(--foreground)]">{webhook.name}</strong>
                    <Badge>{t(`webhook.platforms.${webhook.platform}`)}</Badge>
                    {!webhook.enabled && <Badge variant="warning">{t('webhook.disabled')}</Badge>}
                  </div>
                  <p className="break-all font-mono text-[12px] leading-5 text-[var(--muted-foreground)]">{displayAddress(webhook.url)}</p>
                  <dl className="mt-2 flex min-w-0 flex-col gap-1 text-[12px] text-[var(--muted-foreground)] sm:flex-row sm:flex-wrap sm:gap-x-4">
                    <div className="flex min-w-0 gap-1"><dt className="shrink-0">{t('webhook.events')}:</dt><dd className="min-w-0 break-words">{webhook.events === '*' ? t('webhook.eventsAll') : eventValues(webhook.events).map(event => t(`webhook.events_list.${event}`, { defaultValue: event })).join(' · ')}</dd></div>
                    <div className="flex min-w-0 gap-1"><dt className="shrink-0">{t('webhook.cooldown')}:</dt><dd className="min-w-0 break-words">{t('webhook.minutes', { count: webhook.cooldown_minutes })}</dd></div>
                    <div className="flex min-w-0 gap-1"><dt className="shrink-0">{t('webhook.lastSent')}:</dt><dd className="min-w-0 break-words">{formatLastSent(webhook.last_sent_at)}</dd></div>
                  </dl>
                  {testResults[webhook.id] && <p role="status" className="mt-2 text-[13px] text-[var(--muted-foreground)]">{testResults[webhook.id]}</p>}
                  {toggleMutation.isError && toggleMutation.variables.id === webhook.id && <Alert variant="destructive"><AlertDescription>{getApiError(toggleMutation.error).message}</AlertDescription></Alert>}
                </div>
                {canWrite && (
                  <div className="flex shrink-0 items-center gap-1 self-end md:self-start">
                    <Button variant="ghost" size="sm" disabled={toggleMutation.isPending} onClick={() => toggleMutation.mutate(webhook)} aria-label={t(webhook.enabled ? 'webhook.pauseNamed' : 'webhook.enableNamed', { name: webhook.name })}>{t(webhook.enabled ? 'webhook.pause' : 'webhook.enable')}</Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-10 min-w-[72px]"
                      aria-label={t('webhook.testNamed', { name: webhook.name })}
                      aria-busy={testMutation.isPending && testMutation.variables === webhook.id || undefined}
                      disabled={testMutation.isPending}
                      onClick={() => testMutation.mutate(webhook.id)}
                    >
                      {t('webhook.test')}
                    </Button>
                    <Tooltip>
                      <TooltipTrigger render={
                        <Button
                          onClick={() => openEdit(webhook)}
                          variant="ghost"
                          size="icon"
                          data-icon-button
                          aria-label={t('webhook.editNamed', { name: webhook.name })}
                          style={{ color: 'var(--muted-foreground)' }}
                        />
                      }>
                        <Icon name={"edit"} size="sm" />
                      </TooltipTrigger>
                      <TooltipContent>{t('webhook.editNamed', { name: webhook.name })}</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger render={
                        <Button
                          onClick={event => {
                            deleteMutation.reset()
                            deleteTriggerRef.current = event.currentTarget
                            setDeleteId(webhook.id)
                          }}
                          variant="ghost"
                          size="icon"
                          data-icon-button
                          aria-label={t('webhook.deleteNamed', { name: webhook.name })}
                          style={{ color: 'var(--danger-text)' }}
                        />
                      }>
                        <Icon name={"delete"} size="sm" />
                      </TooltipTrigger>
                      <TooltipContent>{t('webhook.deleteNamed', { name: webhook.name })}</TooltipContent>
                    </Tooltip>
                  </div>
                )}
              </article>
            ))}
          </div>}
          </div>
        )}
      </div>

      <Dialog open={formOpen} onOpenChange={(nextOpen) => { if (!nextOpen && !saving) closeForm() }} modal>
        <DialogContent style={{ maxWidth: 440 }} finalFocus={true} closeDisabled={saving}>
          <DialogTitle className="pr-10">{editingId === null ? t('webhook.addWebhook') : t('webhook.editWebhook')}</DialogTitle>
          <form className="flex flex-col gap-4" onSubmit={event => { event.preventDefault(); save() }}>
            <Field>
              <FieldLabel>{t('webhook.name')}</FieldLabel>
              <Input value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} placeholder={t('webhook.namePlaceholder')} />
            </Field>
            <Field>
              <FieldLabel>{t('webhook.platform')}</FieldLabel>
              <NativeSelect value={form.platform} onChange={event => setForm(current => ({ ...current, platform: event.target.value as WebhookConfig['platform'] }))}>
                {PLATFORM_OPTIONS.map(platform => <option key={platform} value={platform}>{t(`webhook.platforms.${platform}`)}</option>)}
              </NativeSelect>
            </Field>
            {guide && <p className="text-[12px] leading-5 text-[var(--muted-foreground)]">{t('webhook.guideTitle')}: {guide}</p>}
            <Field>
              <FieldLabel>{t('webhook.url')}</FieldLabel>
              <Input value={form.url} onChange={event => setForm(current => ({ ...current, url: event.target.value }))} placeholder={t('webhook.urlPlaceholder')} />
              <FieldDescription>{t('webhook.addressPrivate')}</FieldDescription>
            </Field>
            <label className="flex min-h-10 items-center gap-2 text-[14px]"><Checkbox checked={form.enabled} onCheckedChange={enabled => setForm(current => ({ ...current, enabled }))} />{t('webhook.enabled')}</label>
            <fieldset aria-invalid={!hasEvents || undefined} aria-describedby={!hasEvents ? 'webhook-events-error' : undefined}>
              <legend className="mb-2 text-[14px] text-[var(--muted-foreground)]">{t('webhook.events')}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {WEBHOOK_EVENTS.map(eventName => {
                  const current = eventValues(form.events)
                  const selected = current.includes(eventName)
                  return (
                    <label key={eventName} className="flex min-h-10 cursor-pointer items-center gap-2 text-[13px] text-[var(--muted-foreground)]">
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
                <p id="webhook-events-error" role="alert" className="mt-2 text-[12px] text-[var(--danger-text)]">
                  {t('webhook.eventRequired')}
                </p>
              )}
            </fieldset>
            <Field invalid={!validCooldown}>
              <FieldLabel>{t('webhook.cooldown')}</FieldLabel>
              <Input type="number" required value={form.cooldown_minutes} min={5} max={1440} step={1} onChange={event => setForm(current => ({ ...current, cooldown_minutes: event.target.value }))} />
              {!validCooldown && <FieldError>{t('webhook.cooldownInvalid')}</FieldError>}
            </Field>
            {saveError && <Alert variant="destructive"><AlertDescription>{getApiError(saveError).message}</AlertDescription></Alert>}
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" disabled={saving} onClick={closeForm}>{t('cancel')}</Button>
              <Button type="submit" aria-busy={saving || undefined} disabled={saving || !form.name.trim() || !form.url.trim() || !hasEvents || !validCooldown}>{saving ? t('saving') : t('save')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteId !== null} onOpenChange={(nextOpen) => { if (!nextOpen && !deleteMutation.isPending) setDeleteId(null) }} modal>
        <DialogContent style={{ maxWidth: 440 }} finalFocus={deleteTriggerRef} closeDisabled={deleteMutation.isPending}>
          <DialogTitle className="pr-10">{t('webhook.deleteConfirmNamed', { name: deletingWebhook?.name ?? '' })}</DialogTitle>
          <p className="mb-5 text-[13px] leading-5 text-[var(--muted-foreground)]">{t('webhook.deleteWarning')}</p>
          {deleteMutation.isError && <Alert variant="destructive"><AlertDescription>{getApiError(deleteMutation.error).message}</AlertDescription></Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={deleteMutation.isPending} onClick={() => setDeleteId(null)}>{t('cancel')}</Button>
            <Button type="button" variant="destructive" aria-busy={deleteMutation.isPending || undefined} disabled={deleteMutation.isPending} onClick={() => { if (deleteId !== null) deleteMutation.mutate(deleteId) }}>
              {deleteMutation.isPending ? t('deleting') : t('delete')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
