import type { WebhookConfig } from '@/lib/adminApi.types'

/** The Webhook form's options and its event list encoding ('*' or a comma list). */
export const PLATFORM_OPTIONS = ['slack', 'dingtalk', 'wecom', 'feishu', 'generic'] as const
export const WEBHOOK_EVENTS = ['upstream_down', 'quarantine_blocked', 'malware_blocked', 'tamper_detected', 'integrity_mismatch'] as const

export function eventValues(events: string): string[] {
  if (events === '*') return [...WEBHOOK_EVENTS]
  return [...new Set(events.split(',').map(value => value.trim()).filter(Boolean))]
}

export interface WebhookForm {
  name: string
  platform: WebhookConfig['platform']
  url: string
  events: string
  cooldown_minutes: string
  enabled: boolean
}
