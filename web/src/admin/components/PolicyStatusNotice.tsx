import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'

import { usePolicyStatus } from '../usePolicyStatus'
import { Notice } from './Notice'

/**
 * In-page policy notice. It renders inside the page content, below the page
 * heading, so it never displaces the page's own identity at the top.
 */
export default function PolicyStatusNotice() {
  const { t } = useTranslation()
  const policy = usePolicyStatus()
  if (policy.isIdle) {
    return (
      <div data-admin-policy-idle className="mb-3" role="status">
        <Notice tone="info">{t('policy.awaitingFirstEvaluation')}</Notice>
      </div>
    )
  }
  if (!policy.needsAttention) return null

  return (
    <div
      data-admin-policy-status-banner
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="mb-3"
    >
      <Notice
        tone="warning"
        title={policy.isUnverified ? t('policy.statusUnavailable') : t('policy.staleSnapshot')}
        action={(
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-busy={policy.refreshing || undefined}
            disabled={policy.refreshing}
            onClick={policy.refresh}
          >
            {policy.refreshing ? t('policy.refreshing') : t('policy.refresh')}
          </Button>
        )}
      >
        {!policy.isUnverified && (
          <p className="text-[12px] leading-[18px] text-muted-foreground">
            {policy.refreshTime
              ? t('policy.lastSuccessfulRefresh', { time: policy.refreshTime })
              : t('policy.neverRefreshed')}
          </p>
        )}
      </Notice>
    </div>
  )
}
