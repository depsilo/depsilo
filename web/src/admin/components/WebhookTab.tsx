import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { useListLocale } from '@/admin/components/useListLocale'
import WebhookRow from '@/admin/settings/WebhookRow'
import { WebhookDeleteDialog, WebhookFormDialog } from '@/admin/settings/WebhookDialogs'
import { eventValues, type WebhookForm } from '@/admin/settings/webhookForm'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { useAppToast } from '@/components/Toast'
import { usePrincipal } from '@/hooks/usePrincipal'
import { webhookApi } from '@/lib/api'
import type { WebhookConfig } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'
import { formatCount } from '@/lib/numberFormat'

const emptyForm = (): WebhookForm => ({
  name: '',
  platform: 'dingtalk',
  url: '',
  events: '*',
  cooldown_minutes: '30',
  enabled: true,
})

/** The notification targets: one panel of rows, each with test, pause, edit and delete. */
export default function WebhookTab() {
  const { t } = useTranslation()
  const locale = useListLocale()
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

  const saving = createMutation.isPending || updateMutation.isPending
  const validCooldown = /^\d+$/.test(form.cooldown_minutes) && Number(form.cooldown_minutes) >= 5 && Number(form.cooldown_minutes) <= 1440
  const saveError = editingId === null ? createMutation.error : updateMutation.error
  const deletingWebhook = query.data?.find(webhook => webhook.id === deleteId)
  const apiError = getApiError(query.error)
  const eventText = (events: string) => events === '*' ? t('webhook.eventsAll') : eventValues(events).map(event => t(`webhook.events_list.${event}`, { defaultValue: event })).join(' · ')

  return (
    <AdminPanel
      title={t('webhook.title')}
      chip={query.data && <PanelChip>{formatCount(query.data.length, locale)}</PanelChip>}
      action={canWrite && <Button type="button" size="xs" onClick={openCreate}><Icon name="add" size="sm" />{t('webhook.addWebhook')}</Button>}
      flush
      data-settings-webhooks
    >
      <p className="px-3 py-2 text-[12px] leading-[18px] text-muted-foreground shadow-[inset_0_-1px_0_var(--divider)]">{t('webhook.description')}</p>
      <div className="min-w-0">
        {query.isPending ? (
          <PanelLoading rows={3} />
        ) : query.isError && !query.data ? (
          <PanelError message={apiError.status === 403 ? t('common.permissionDenied') : apiError.message} onRetry={() => { void query.refetch() }} />
        ) : (
          <>
            {query.data && query.isRefetchError && (
              <div className="p-3 shadow-[inset_0_-1px_0_var(--divider)]">
                <StaleDataNotice refreshing={query.isFetching} onRefresh={() => query.refetch()} />
              </div>
            )}
            {!query.data?.length ? <PanelEmpty icon="notifications_off" title={t('webhook.noWebhooks')} /> : (
              <div className="webhook-list">
                {query.data.map(webhook => (
                  <WebhookRow
                    key={webhook.id}
                    webhook={webhook}
                    events={eventText(webhook.events)}
                    lastSent={formatLastSent(webhook.last_sent_at)}
                    testResult={testResults[webhook.id]}
                    toggleError={toggleMutation.isError && toggleMutation.variables.id === webhook.id ? getApiError(toggleMutation.error).message : undefined}
                    canWrite={canWrite}
                    toggling={toggleMutation.isPending}
                    testing={testMutation.isPending && testMutation.variables === webhook.id}
                    testDisabled={testMutation.isPending}
                    onToggle={() => toggleMutation.mutate(webhook)}
                    onTest={() => testMutation.mutate(webhook.id)}
                    onEdit={() => openEdit(webhook)}
                    onDelete={trigger => {
                      deleteMutation.reset()
                      deleteTriggerRef.current = trigger
                      setDeleteId(webhook.id)
                    }}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <WebhookFormDialog
        open={formOpen}
        editing={editingId !== null}
        form={form}
        setForm={setForm}
        saving={saving}
        validCooldown={validCooldown}
        error={saveError ? getApiError(saveError).message : null}
        onSave={save}
        onClose={closeForm}
      />
      <WebhookDeleteDialog
        open={deleteId !== null}
        name={deletingWebhook?.name ?? ''}
        pending={deleteMutation.isPending}
        error={deleteMutation.isError ? getApiError(deleteMutation.error).message : null}
        returnFocus={deleteTriggerRef}
        onConfirm={() => { if (deleteId !== null) deleteMutation.mutate(deleteId) }}
        onClose={() => setDeleteId(null)}
      />
    </AdminPanel>
  )
}
