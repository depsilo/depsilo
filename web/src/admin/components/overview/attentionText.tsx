import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import PublicClientsNotice from '@/admin/components/PublicClientsNotice'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { getAdminRouteHref } from '@/admin/routes'
import { useFailureSummary } from '@/admin/upstreams/failureCopy'
import type { PolicyStatus } from '@/lib/adminApi.types'
import type { ServiceProblemCode } from '@/lib/dashboardOverview'
import { formatAgo, formatCount } from '@/lib/numberFormat'
import { cacheAttentionText, diskAttentionText, policyAttentionText, publicClientsFact, type AttentionText } from '@/lib/overviewAttention'
import type { OverviewAttentionItem } from '@/lib/overviewCockpit'
import { resolveText, type TextRef } from '@/lib/textRef'

import type { NumberLocale } from './format'
import { PanelLink } from './Panel'

export interface AttentionView {
  title: string
  detail: string
  actions: ReactNode
}

type Route = Parameters<typeof getAdminRouteHref>[0]

/** Problems an operator resolves on another page: title, impact and where to act. */
const PROBLEMS: Partial<Record<ServiceProblemCode, { title: string; detail: string; route: Route; action: string }>> = {
  database: { title: 'overview.problemDatabase', detail: 'overview.readinessImpact', route: 'settings', action: 'overview.viewSettings' },
  storage: { title: 'overview.problemStorage', detail: 'overview.readinessImpact', route: 'settings', action: 'overview.viewSettings' },
  degraded: { title: 'overview.problemDegraded', detail: 'overview.upstreamImpact', route: 'upstreams', action: 'overview.attentionViewUpstream' },
}

/** Signals that could not be read; their detail lives in the status dialog. */
export const SIGNAL_TITLES: Partial<Record<ServiceProblemCode, string>> = {
  'status-unavailable': 'overview.problemUnavailable',
  'readiness-unavailable': 'overview.problemReadinessUnavailable',
  'readiness-stale': 'overview.problemReadinessStale',
  'upstream-status-unavailable': 'overview.upstreamStatusUnavailable',
  'upstream-status-stale': 'overview.upstreamStatusStale',
  'policy-status-unavailable': 'overview.policyStatusUnavailable',
  'policy-status-stale': 'overview.policyStatusStale',
}

interface Args {
  policy?: PolicyStatus
  lruThresholdPercent?: number
  locale: NumberLocale
  nowMs: number
  onOpenStatus: () => void
}

/**
 * B2 item texts (brief §3.4 B2, R-COPY-3): the foundation's AttentionText for
 * policy, cache, disk and public clients, plus the texts that need one
 * formatter call here (slow detail, usable siblings, security title, the
 * protection item's ecosystem list). Every item has at most two actions.
 */
export function useAttentionView({ policy, lruThresholdPercent, locale, nowMs, onOpenStatus }: Args) {
  const { t } = useTranslation()
  const failureSummary = useFailureSummary()
  const text = (value: TextRef | string | null) => (value === null ? '' : resolveText(value, t))
  const fromModel = (value: AttentionText) => ({ title: text(value.title), detail: text(value.detail) })
  const link = (route: Route, label: string, search = '') => <PanelLink to={`${getAdminRouteHref(route)}${search}`}>{t(label)}</PanelLink>
  const list = (ids: readonly string[]) => ids.map(ecosystemLabel).join(locale === 'zh-CN' ? '、' : ', ')

  return (item: OverviewAttentionItem): AttentionView => {
    switch (item.kind) {
      case 'problem': {
        if (item.code === 'policy') return { ...fromModel(policyAttentionText(policy, { locale, nowMs })), actions: link('rules', 'policy.reviewRules') }
        if (item.code === 'cache') {
          return { ...fromModel(cacheAttentionText({ percent: item.percent, lruThresholdPercent })), actions: link('cache', 'dashboard.manageCache') }
        }
        const known = PROBLEMS[item.code]
        if (known) return { title: t(known.title), detail: t(known.detail), actions: link(known.route, known.action) }
        return {
          title: t(SIGNAL_TITLES[item.code] ?? 'overview.problemDegraded'),
          detail: t('overview.healthUnknownImpact'),
          actions: <button type="button" className="ov-inline-action ov-link" onClick={onOpenStatus}>{t('overview.viewStatus')}</button>,
        }
      }
      case 'disk':
        return { ...fromModel(diskAttentionText(item, locale)), actions: link('cache', 'dashboard.manageCache') }
      case 'upstream': {
        const ecosystem = ecosystemLabel(item.upstream.adapter)
        const detail = [
          item.failure ? failureSummary(item.failure) : '',
          item.down ? '' : t('overview.attentionSlowDetail', { latency: formatCount(Math.round(item.upstream.avg_latency_ms), locale) }),
          !item.down ? ''
            : item.usableSiblings > 0
              ? t('overview.attentionSiblingsUsable', { ecosystem, count: item.usableSiblings })
              : t('overview.attentionNoSibling', { ecosystem }),
        ].filter(Boolean).join(locale === 'zh-CN' ? '' : ' ')
        return {
          title: t(item.down ? 'overview.attentionUpstreamDown' : 'overview.attentionUpstreamSlow', { name: item.upstream.name, ecosystem }),
          detail,
          actions: link('upstreams', 'overview.attentionViewUpstream', '?status=attention'),
        }
      }
      case 'public-clients':
        return {
          title: t('publicClients.title'),
          detail: text(publicClientsFact({ networks: item.networks, other: item.other }, { locale, nowMs })),
          actions: <PublicClientsNotice networks={item.networks} other={item.other} />,
        }
      case 'protection': {
        const ecosystems = list(item.ecosystems)
        const capability = t(`security.capability_${item.capability}`)
        const since = item.lastSuccessAt ? text(formatAgo(item.lastSuccessAt, nowMs)) : null
        const blocklist = item.capability === 'malicious_blocklist'
        const action = blocklist ? link('quarantine', 'overview.attentionViewBlocklist', '?tab=blocklist') : link('security', 'overview.attentionViewProtection')
        if (item.issue === 'missing') return { title: t('overview.protectionBlocklistMissing', { ecosystems }), detail: '', actions: action }
        if (item.issue === 'error' && blocklist) {
          return {
            title: t('overview.attentionProtectionTitle', { ecosystems }),
            detail: since ? t('overview.attentionProtectionDetail', { time: since }) : t('overview.attentionProtectionDetailNever'),
            actions: action,
          }
        }
        return {
          title: t(item.issue === 'error' ? 'overview.attentionProtectionFailedTitle' : 'overview.attentionProtectionStaleTitle', { capability, ecosystems }),
          detail: since ? t('overview.protectionLastSuccess', { time: since }) : '',
          actions: action,
        }
      }
      case 'security':
        return {
          title: t('overview.attentionSecurityTitle', { count: item.suggestions, value: formatCount(item.suggestions, locale) }),
          detail: '',
          actions: link('security', 'overview.attentionViewSuggestions', '?tab=suggestions'),
        }
    }
  }
}
