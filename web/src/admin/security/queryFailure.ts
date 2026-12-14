import type { TFunction } from 'i18next'

import { getApiError } from '@/lib/apiError'

/**
 * The message of a failed first read, as these pages have always shown it:
 * a 403 reads as the permission phrase, anything else as the server's
 * message. Both stay a danger alert with Retry (PanelError without its
 * permission variant), so the query-state contracts keep one `alert`.
 */
export function failureMessage(error: unknown, t: TFunction): string {
  const normalized = getApiError(error)
  return normalized.status === 403 ? t('common.permissionDenied') : normalized.message
}
