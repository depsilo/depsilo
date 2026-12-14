import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import RowIconAction from '@/admin/components/RowIconAction'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { WebhookConfig } from '@/lib/adminApi.types'

import './settings.css'

interface WebhookRowProps {
  webhook: WebhookConfig
  events: string
  lastSent: string
  testResult?: string
  toggleError?: string
  canWrite: boolean
  toggling: boolean
  testing: boolean
  testDisabled: boolean
  onToggle: () => void
  onTest: () => void
  onEdit: () => void
  onDelete: (trigger: HTMLButtonElement) => void
}

/** One notification target: name, platform and state, the masked address, its facts, then actions. */
export default function WebhookRow({ webhook, events, lastSent, testResult, toggleError, canWrite, toggling, testing, testDisabled, onToggle, onTest, onEdit, onDelete }: WebhookRowProps) {
  const { t } = useTranslation()
  const address = (() => {
    try { const url = new URL(webhook.url); return `${url.protocol}//${url.host}/***` } catch { return '***' }
  })()
  return (
    <article className="webhook-row">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <strong className="text-[13px] leading-5 font-semibold text-foreground">{webhook.name}</strong>
          <Badge variant="neutral">{t(`webhook.platforms.${webhook.platform}`)}</Badge>
          {!webhook.enabled && <Badge variant="warning">{t('webhook.disabled')}</Badge>}
        </div>
        <p className="mt-0.5 font-mono text-[12px] leading-[18px] break-all text-muted-foreground">{address}</p>
        <dl className="mt-1 flex min-w-0 flex-col gap-0.5 text-[12px] leading-[18px] text-muted-foreground sm:flex-row sm:flex-wrap sm:gap-x-4">
          <div className="flex min-w-0 gap-1"><dt className="shrink-0">{t('webhook.events')}:</dt><dd className="min-w-0 break-words text-foreground-2">{events}</dd></div>
          <div className="flex min-w-0 gap-1"><dt className="shrink-0">{t('webhook.cooldown')}:</dt><dd className="min-w-0 tabular-nums text-foreground-2">{t('webhook.minutes', { count: webhook.cooldown_minutes })}</dd></div>
          <div className="flex min-w-0 gap-1"><dt className="shrink-0">{t('webhook.lastSent')}:</dt><dd className="min-w-0 tabular-nums text-foreground-2">{lastSent}</dd></div>
        </dl>
        {testResult && <p role="status" className="mt-1 text-[12px] leading-[18px] text-foreground-2">{testResult}</p>}
        {toggleError && <Notice tone="danger" className="mt-2">{toggleError}</Notice>}
      </div>
      {canWrite && (
        <div className="flex flex-none items-center gap-1 self-end sm:self-center">
          <Button type="button" variant="ghost" size="xs" disabled={toggling} onClick={onToggle} aria-label={t(webhook.enabled ? 'webhook.pauseNamed' : 'webhook.enableNamed', { name: webhook.name })}>{t(webhook.enabled ? 'webhook.pause' : 'webhook.enable')}</Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={t('webhook.testNamed', { name: webhook.name })}
            aria-busy={testing || undefined}
            disabled={testDisabled}
            onClick={onTest}
          >
            {t('webhook.test')}
          </Button>
          <RowIconAction label={t('webhook.editNamed', { name: webhook.name })} icon="edit" onClick={onEdit} />
          <RowIconAction label={t('webhook.deleteNamed', { name: webhook.name })} icon="delete" danger onClick={event => onDelete(event.currentTarget)} />
        </div>
      )}
    </article>
  )
}
