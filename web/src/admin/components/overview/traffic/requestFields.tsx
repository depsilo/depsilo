import { useState, type ReactNode } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import EcosystemIcon from '@/components/EcosystemIcon'
import Icon from '@/components/Icon'
import { useAppToast } from '@/components/Toast'
import type { AccessLogDetail } from '@/lib/adminApi.types'
import { isAdminEcosystem } from '@/lib/adminApi.types'
import { copyText } from '@/lib/clipboard'
import { PLACEHOLDER } from '@/lib/numberFormat'
import { formatBytes, formatTime } from '@/lib/utils'

/* The request dialog's fields: label 12/18 500 muted over a 13/20 value
   (spec §4 Label and Body), mono 12/18 only for machine identifiers. A
   missing value is the placeholder dash with a "not recorded" reason for
   screen readers, as the Overview's readouts do. */

function Missing() {
  const { t } = useTranslation()
  return (
    <span className="rq-none" data-empty="">
      <span aria-hidden="true">{PLACEHOLDER}</span>
      <span className="sr-only">{t('logs.notRecorded')}</span>
    </span>
  )
}

/** The value, or the placeholder when it is empty or zero-like text. */
function orMissing(value: string | number | null | undefined, mono = false): ReactNode {
  if (value === null || value === undefined || value === '' || value === 0) return <Missing />
  return mono ? <span className="rq-mono">{value}</span> : value
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rq-field">
      <dt className="rq-label">{label}</dt>
      <dd className="rq-value">{children}</dd>
    </div>
  )
}

function CopyableField({ label, value }: { label: string; value: string | undefined }) {
  const { t } = useTranslation()
  const toast = useAppToast()
  const [copied, setCopied] = useState(false)

  async function handleCopy() {
    if (!value) return
    const ok = await copyText(value)
    if (ok) {
      setCopied(true)
      toast.show({ tone: 'success', message: t('common.copied') })
      window.setTimeout(() => setCopied(false), 1500)
    }
  }

  return (
    <div className="rq-field">
      <dt className="rq-label">{label}</dt>
      <dd className="rq-value rq-copy">
        {value ? <span className="rq-mono rq-break">{value}</span> : <Missing />}
        {value && (
          <Button variant="ghost" size="icon-xs" type="button" onClick={handleCopy}
            aria-label={copied ? t('common.copied') : t('overview.copyValue', { label })}
          >
            <Icon name={copied ? 'check' : 'content_copy'} size="sm" />
          </Button>
        )}
      </dd>
    </div>
  )
}

export function BasicTab({ detail, t }: { detail: AccessLogDetail; t: TFunction }) {
  const ecosystem = detail.adapter_type
  return (
    <dl className="rq-grid">
      <Field label={t('overview.fieldTime')}>{formatTime(detail.created_at, 'auto')}</Field>
      <Field label={t('overview.fieldEcosystem')}>
        {ecosystem ? (
          <span className="rq-eco">
            {isAdminEcosystem(ecosystem) && <EcosystemIcon type={ecosystem} size={14} decorative />}
            {ecosystem}
          </span>
        ) : <Missing />}
      </Field>
      <Field label={t('overview.fieldPackage')}>{orMissing(detail.package_name)}</Field>
      <Field label={t('overview.fieldVersion')}>{orMissing(detail.version, true)}</Field>
      <Field label={t('overview.fieldResponseSize')}>{formatBytes(detail.bytes_sent)}</Field>
      <Field label={t('overview.fieldLatency')}>{detail.latency_ms.toLocaleString()} ms</Field>
      <Field label={t('overview.fieldClientIP')}>{orMissing(detail.client_ip, true)}</Field>
      <Field label={t('overview.fieldUpstream')}>{orMissing(detail.upstream, true)}</Field>
      <Field label={t('overview.fieldMethod')}>{orMissing(detail.method)}</Field>
      <Field label={t('overview.fieldStatus')}>{orMissing(detail.status_code)}</Field>
      <CopyableField label={t('overview.fieldRequestID')} value={detail.request_id || undefined} />
      <CopyableField label={t('overview.fieldCacheKey')} value={detail.cache_key || undefined} />
    </dl>
  )
}

export function ChainTab({ detail, t }: { detail: AccessLogDetail; t: TFunction }) {
  return (
    <div className="rq-chain">
      <dl className="rq-grid">
        <Field label={t('overview.fieldCacheResult')}>{orMissing(detail.cache_result)}</Field>
        <Field label={t('overview.fieldCacheReason')}>{orMissing(detail.cache_reason)}</Field>
        <Field label={t('overview.fieldPolicyDecision')}>{orMissing(detail.policy_decision)}</Field>
        <Field label={t('overview.fieldPolicyReason')}>{orMissing(detail.policy_reason)}</Field>
        <Field label={t('overview.fieldDeliveryResult')}>{orMissing(detail.delivery_result)}</Field>
        <Field label={t('overview.fieldDeliveryReason')}>{orMissing(detail.delivery_reason)}</Field>
        <Field label={t('overview.fieldUpstreamRequests')}>{(detail.upstream_requests ?? 0).toLocaleString()}</Field>
        <Field label={t('overview.fieldUpstreamBytes')}>{formatBytes(detail.upstream_bytes ?? 0)}</Field>
      </dl>
      <p className="rq-note">{t('overview.chainNote')}</p>
    </div>
  )
}
