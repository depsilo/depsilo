import type { UseQueryResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { KeyValueList } from '@/admin/components/KeyValueList'
import { Notice } from '@/admin/components/Notice'
import { useListLocale } from '@/admin/components/useListLocale'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import type { adminApi } from '@/lib/api'
import type { CacheCleanupResponse } from '@/lib/adminApi.types'
import { formatCount } from '@/lib/numberFormat'
import { formatBytes } from '@/lib/utils'

import './cache.css'

type PreviewQuery = UseQueryResult<Awaited<ReturnType<typeof adminApi.previewCacheCleanup>>>

interface CleanupDialogProps {
  open: boolean
  preview: PreviewQuery
  result: CacheCleanupResponse | null
  pending: boolean
  /** The failed cleanup's message, shown with a 重新生成清理预览 action. */
  errorMessage: string | null
  canWrite: boolean
  onClose: () => void
  onConfirm: () => void
  onNewPreview: () => void
}

/**
 * 清理缓存: the read-only LRU preview (candidates, the planned share and the
 * first items), then the result of a partial or failed run; the confirm
 * needs a plan and stays disabled once a result is shown.
 */
export default function CleanupDialog({ open, preview, result, pending, errorMessage, canWrite, onClose, onConfirm, onNewPreview }: CleanupDialogProps) {
  const { t } = useTranslation()
  const locale = useListLocale()
  const plan = preview.data?.data
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !pending) onClose() }} modal>
      <DialogContent className="sm:max-w-[480px]" finalFocus={true} closeDisabled={pending}>
        <DialogTitle className="pr-10">{t('cache.cleanExpiredTitle')}</DialogTitle>
        <p className="text-[13px] leading-5 text-foreground-2">{t('cache.cleanExpiredMsg')}</p>
        {preview.isPending ? (
          <p aria-busy="true" className="text-[13px] leading-5 text-muted-foreground">{t('cache.previewLoading')}</p>
        ) : preview.isError ? (
          <Notice tone="warning" action={<Button variant="outline" size="sm" onClick={() => preview.refetch()}>{t('cache.retryPreview')}</Button>}>
            {t('cache.previewUnavailable')}
          </Notice>
        ) : plan ? (
          <div className="space-y-2" data-testid="cache-cleanup-preview">
            <KeyValueList
              layout="pairs"
              labelWidth="wide"
              items={[
                { label: t('cache.previewCandidates'), value: formatCount(plan.candidate_count, locale) },
                { label: t('cache.previewLogicalSize'), value: formatBytes(plan.logical_bytes) },
                { label: t('cache.previewPlannedCount'), value: formatCount(plan.planned_count, locale) },
                { label: t('cache.previewPlannedSize'), value: formatBytes(plan.planned_bytes) },
              ]}
            />
            {plan.items.length > 0 ? (
              <ul className="cw-rows max-h-40 overflow-auto rounded-[var(--ui-radius-md)] shadow-[inset_0_0_0_1px_var(--divider)]" aria-label={t('cache.previewItems')}>
                {plan.items.map(item => (
                  <li key={item.id} className="cw-row-line py-1! text-[12px] leading-[18px]">
                    <span className={item.package_name ? 'min-w-0 flex-1 truncate' : 'min-w-0 flex-1 truncate font-mono'}>{item.package_name || item.key}</span>
                    <span className="flex-none text-muted-foreground tabular-nums">{formatBytes(item.size)}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-[12px] leading-[18px] text-muted-foreground">{t('cache.previewEmpty')}</p>}
            <p className="text-[12px] leading-[18px] text-muted-foreground">{t('cache.previewRemainder')} {t('cache.previewSnapshot')}</p>
          </div>
        ) : null}
        {result && (
          <Notice tone={result.outcome === 'failed' || result.interrupted ? 'danger' : 'warning'}>
            {t('cache.cleanupResult', {
              message: result.message,
              deleted: result.deleted,
              failed: result.failed,
              skipped: result.skipped || 0,
              planned: result.planned_count || result.planned || 0,
            })}
          </Notice>
        )}
        {errorMessage && (
          <Notice tone="danger" action={<Button variant="outline" size="sm" onClick={onNewPreview}>{t('cache.retryPreview')}</Button>}>
            {errorMessage}
          </Notice>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onClose}>{t('cancel')}</Button>
          <Button variant="destructive" aria-busy={pending || undefined} disabled={pending || !!result || !canWrite || !plan?.plan_id} onClick={onConfirm}>
            {pending ? t('cache.cleaning') : t('cache.confirmClean')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
