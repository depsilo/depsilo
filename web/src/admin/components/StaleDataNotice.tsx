import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'

import { Notice } from './Notice'

interface StaleDataNoticeProps {
  onRefresh: () => unknown
  message?: ReactNode
  refreshing?: boolean
}

/**
 * A consistent recovery action for queries that are showing stale data: a
 * warning Notice with the refresh button at its right. Inside a ListPanel it
 * goes in the `notice` slot; elsewhere at the top of the panel body.
 */
export default function StaleDataNotice({
  onRefresh,
  message,
  refreshing = false,
}: StaleDataNoticeProps) {
  const { t } = useTranslation()

  return (
    <Notice
      tone="warning"
      data-stale-notice
      action={(
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-busy={refreshing || undefined}
          disabled={refreshing}
          onClick={() => { void onRefresh() }}
        >
          {t('now.refresh')}
        </Button>
      )}
    >
      {message ?? t('now.staleData')}
    </Notice>
  )
}
