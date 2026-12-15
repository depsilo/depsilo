import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'
import { Button } from '@/components/ui/button'

import { Notice } from './Notice'

function shortHash(hash: string) {
  return hash.length > 12 ? `${hash.slice(0, 12)}…` : hash
}

// AuditIntegrityNotice recomputes the tamper-evident audit chain and shows the
// result: verified head, the retention base the retained chain starts from, or
// the exact row where the chain stopped matching.
export default function AuditIntegrityNotice() {
  const { t, i18n } = useTranslation()
  const query = useQuery({
    queryKey: ['admin', 'audit', 'integrity'],
    queryFn: ({ signal }) => adminApi.getAuditIntegrity({ signal }),
    retry: false,
    staleTime: 60_000,
  })
  const report = query.data?.data.integrity
  const anchors = query.data?.data.anchors
  const feed = query.data?.data.anchor_feed

  const verifyButton = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-busy={query.isFetching || undefined}
      disabled={query.isFetching}
      onClick={() => { void query.refetch() }}
    >
      {query.isFetching ? t('auditIntegrity.verifying') : t('auditIntegrity.verify')}
    </Button>
  )

  if (query.isPending && !report) {
    return (
      <Notice tone="info" icon="verified_user" role="status" aria-busy="true" data-audit-integrity="pending">
        {t('auditIntegrity.verifying')}
      </Notice>
    )
  }
  if (query.isError && !report) {
    return (
      <Notice tone="warning" action={verifyButton} data-audit-integrity="unavailable">
        {t('auditIntegrity.unavailable', { message: getApiError(query.error).message })}
      </Notice>
    )
  }
  if (!report) return null
  const chainBroken = !report.ok
  const anchorBroken = anchors?.configured && !anchors.ok
  const remoteError = feed?.remote_configured && feed.remote_last_error
  if (chainBroken || anchorBroken || remoteError || query.isRefetchError) {
    return (
      <div className="space-y-2" data-audit-integrity="problem">
        {chainBroken && (
          <Notice tone="danger">
            {t('auditIntegrity.broken', { id: report.broken_at_id ?? 0, reason: report.reason ?? '' })}
          </Notice>
        )}
        {anchorBroken && (
          <Notice tone="danger">
            {t('auditIntegrity.anchorBroken', { id: anchors.broken_at_id ?? 0, reason: anchors.reason ?? '' })}
          </Notice>
        )}
        {query.isRefetchError && (
          <Notice tone="warning">{t('auditIntegrity.stale')}</Notice>
        )}
        {remoteError && (
          <Notice tone="warning">{t('auditIntegrity.remoteError', { message: feed.remote_last_error })}</Notice>
        )}
        <div className="flex justify-end">
          {verifyButton}
        </div>
      </div>
    )
  }
  const baseTime = report.base_created_at
    ? new Date(report.base_created_at).toLocaleString(i18n.language)
    : ''
  // Retention can delete every row on a quiet instance: a "0 rows, head #0"
  // claim would read as an empty or reset chain, so name the base instead.
  const fullyPruned = Boolean(report.base_created_at) && report.rows_scanned === 0
  // An empty chain has nothing to vouch for yet: an info notice, not a green one.
  const empty = !fullyPruned && report.chained_rows === 0
  const headHash = shortHash(report.head_hash ?? '')
  return (
    <Notice tone={empty ? 'info' : 'ok'} icon="verified_user" action={verifyButton} data-audit-integrity="verified">
        <span className="tabular-nums">
          {fullyPruned
            ? t('auditIntegrity.prunedAll', { id: report.base_id ?? 0, time: baseTime })
            : <>
              {/* The hash closes the sentence in both locales; it is set in mono. */}
              {t('auditIntegrity.verified', {
                count: report.chained_rows.toLocaleString(),
                head: report.head_id ?? 0,
                hash: '',
              }).trimEnd()}
              {headHash && <> <span className="font-mono text-[12px] leading-[18px]">{headHash}</span></>}
            </>}
          {report.base_created_at && !fullyPruned
            ? ` · ${t('auditIntegrity.pruned', { id: report.base_id ?? 0, time: baseTime })}`
            : ''}
          {anchors?.configured
            ? ` · ${anchors.checkpoints > 0
              ? t('auditIntegrity.anchorVerified', {
                count: anchors.checkpoints,
                head: anchors.latest_head_id ?? 0,
              })
              : t('auditIntegrity.anchorEmpty')}`
            : ''}
          {anchors?.configured && (anchors.pruned ?? 0) > 0
            ? ` · ${t('auditIntegrity.anchorPruned', { count: anchors.pruned ?? 0 })}`
            : ''}
          {feed?.remote_configured && feed.remote_last_success_at
            ? ` · ${t('auditIntegrity.remoteVerified', { head: feed.remote_head_id ?? 0 })}`
            : ''}
        </span>
    </Notice>
  )
}
