import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { KeyValueList, type KeyValueItem } from '@/admin/components/KeyValueList'
import { MarkWord } from '@/admin/components/MarkWord'
import { PackageName } from '@/admin/components/PackageCell'
import { HttpStatus } from '@/admin/pages/logsWorkspace'
import { accessOutcome } from '@/admin/pages/logsOutcome'
import { formatTime } from '@/lib/utils'
import { formatBytes, formatLatency } from '@/lib/numberFormat'
import type { AccessLogDetail } from '@/lib/adminApi.types'

/** The request's facts as label/value pairs; mono only for machine identifiers. */
export function DiagnosticDetail({ detail, locale }: { detail: AccessLogDetail; locale: string }) {
  const { t } = useTranslation()
  const recorded = (input: string) => !(input === '' || input === 'unknown' || input === 'not_recorded' || input === 'response_completion_not_recorded')
  const value = (input: string): ReactNode => recorded(input) ? input : <span className="lw-ph">{t('logs.notRecorded')}</span>
  const pair = (first: string, second: string): ReactNode => <>{value(first)}<span className="lw-ph" aria-hidden="true"> · </span>{value(second)}</>
  const missing = <span className="lw-ph">—</span>
  const outcome = accessOutcome(detail)
  const items: KeyValueItem[] = [
    { id: 'request', label: t('logs.requestId'), value: value(detail.request_id), mono: recorded(detail.request_id) },
    { id: 'time', label: t('logs.time'), value: <span className="tabular-nums">{formatTime(detail.created_at)}</span> },
    { id: 'package', label: t('upstreamUpdates.package'), value: <PackageName ecosystem={detail.adapter_type} name={detail.package_name} /> },
    { id: 'version', label: t('audit.version'), value: detail.version || missing, mono: Boolean(detail.version) },
    { id: 'outcome', label: t('logs.result'), value: <MarkWord kind={outcome.kind}>{t(outcome.word)}</MarkWord> },
    { id: 'cache', label: t('logs.cacheFact'), value: pair(detail.cache_result, detail.cache_reason) },
    { id: 'policy', label: t('logs.policyFact'), value: pair(detail.policy_decision, detail.policy_reason) },
    { id: 'delivery', label: t('logs.deliveryFact'), value: pair(detail.delivery_result, detail.delivery_reason) },
    { id: 'upstream', label: t('logs.upstream'), value: value(detail.upstream) },
    { id: 'status', label: t('logs.status'), value: detail.status_code ? <HttpStatus code={detail.status_code} blockedTitle={t('quarantine.action.blocked')} failedTitle={t('logs.statusFailed')} /> : missing },
    { id: 'latency', label: t('logs.latency'), value: <span className="tabular-nums">{formatLatency(detail.latency_ms, locale)}</span> },
    { id: 'size', label: t('cache.size'), value: <span className="tabular-nums">{formatBytes(detail.bytes_sent, locale)}</span> },
    { id: 'client', label: t('logs.clientIp'), value: detail.client_ip || missing, mono: Boolean(detail.client_ip) },
    { id: 'key', label: t('logs.cacheKey'), value: detail.cache_key || missing, mono: Boolean(detail.cache_key) },
  ]
  return <KeyValueList layout="pairs" labelWidth="narrow" items={items} aria-label={t('logs.detailTitle')} />
}
