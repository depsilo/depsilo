import type { UseQueryResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import Icon from '@/components/Icon'
import type { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'

import './cache.css'

const WARMUP_ECOSYSTEMS = ['pypi', 'npm']
const WARMUP_STATUS_KEYS: Record<string, string> = {
  queued: 'cache.warmupStatus.queued', running: 'cache.warmupStatus.running',
  cancelling: 'cache.warmupStatus.cancelling', cancelled: 'cache.warmupStatus.cancelled',
  succeeded: 'cache.warmupStatus.succeeded', partial: 'cache.warmupStatus.partial',
  failed: 'cache.warmupStatus.failed', interrupted: 'cache.warmupStatus.interrupted',
}

export type WarmupState =
  | { status: 'idle' }
  | { status: 'submitting' }
  | { status: 'accepted'; count: number }
  | { status: 'failed'; message: string }

type WarmupJobQuery = UseQueryResult<Awaited<ReturnType<typeof adminApi.getWarmup>>>

interface WarmupDialogProps {
  open: boolean
  onClose: () => void
  ecosystem: string
  onEcosystemChange: (value: string) => void
  text: string
  onTextChange: (value: string) => void
  state: WarmupState
  jobId: string | null
  job: WarmupJobQuery
  canWrite: boolean
  /** The cancel or retry of the last job failed. */
  actionFailed: boolean
  cancelPending: boolean
  retryPending: boolean
  onCancelJob: () => void
  onRetryFailed: () => void
  onStart: (packages: string[]) => void
}

function warmupPackages(text: string) {
  return text.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'))
}

/** 索引元数据预热: ecosystem and package list, then the job's state and per-package results. */
export default function WarmupDialog(props: WarmupDialogProps) {
  const { open, onClose, ecosystem, onEcosystemChange, text, onTextChange, state, jobId, job, canWrite, actionFailed, cancelPending, retryPending, onCancelJob, onRetryFailed, onStart } = props
  const { t } = useTranslation()
  const submitting = state.status === 'submitting'
  const packages = warmupPackages(text)
  const jobData = job.data?.data
  const jobError = getApiError(job.error)
  const itemLabel = (detail: string | undefined, status: string) => detail === 'metadata cached' ? t('cache.warmupItemMetadata') : detail === 'request failed' ? t('cache.warmupItemFailed') : detail === 'warmup stopped before this package completed' ? t('cache.warmupItemStopped') : t(WARMUP_STATUS_KEYS[status] || 'cache.warmupStatus.unknown')
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !submitting) onClose() }} modal>
      <DialogContent className="sm:max-w-[480px]" finalFocus={true} closeDisabled={submitting}>
        <DialogTitle className="pr-10">{t('cache.warmupTitle')}</DialogTitle>
        <Field>
          <FieldLabel>{t('cache.warmupEcosystem')}</FieldLabel>
          <NativeSelect value={ecosystem} onChange={(e) => onEcosystemChange(e.target.value)}>
            {WARMUP_ECOSYSTEMS.map(eco => <option key={eco} value={eco}>{ecosystemLabel(eco)}</option>)}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel>{t(ecosystem === 'npm' ? 'cache.warmupPackagesNpm' : 'cache.warmupPackages')}</FieldLabel>
          <Textarea
            className="h-40 resize-none font-mono"
            placeholder={t(ecosystem === 'npm' ? 'cache.warmupPlaceholderNpm' : 'cache.warmupPlaceholder')}
            value={text}
            onChange={(e) => onTextChange(e.target.value)}
          />
        </Field>
        {state.status === 'submitting' && <Notice tone="warning" role="status">{t('cache.warmupSubmitting')}</Notice>}
        {state.status === 'accepted' && <Notice tone="info" role="status">{t('cache.warmupAccepted', { count: state.count })}</Notice>}
        {state.status === 'failed' && <Notice tone="danger">{t('cache.warmupFailed', { reason: state.message })}</Notice>}
        {jobId && job.isError && <Notice tone="danger">{jobError.status === 403 ? t('common.permissionDenied') : jobError.status === 404 ? t('cache.warmupJobExpired') : t('cache.warmupJobLoadFailed')}</Notice>}
        {actionFailed && <Notice tone="danger">{t('cache.warmupActionFailed')}</Notice>}
        {jobId && jobData && (
          <div className="space-y-2 rounded-[var(--ui-radius-md)] p-3 shadow-[inset_0_0_0_1px_var(--divider)]" data-testid="warmup-job-status">
            <div className="cw-row-line text-[12px] leading-[18px]">
              <span className="min-w-0 flex-1">{t('cache.warmupJobStatus', { status: t(WARMUP_STATUS_KEYS[jobData.status] || 'cache.warmupStatus.unknown') })}</span>
              <span className="flex-none font-mono text-muted-foreground">{jobId}</span>
            </div>
            <ul className="max-h-40 space-y-1 overflow-auto text-[12px] leading-[18px]" aria-label={t('cache.warmupResults')}>
              {jobData.items.map(item => (
                <li key={item.package} className="cw-row-line">
                  <span className="min-w-0 flex-1 truncate">{item.package}</span>
                  <span className="flex-none text-muted-foreground">{itemLabel(item.detail, item.status)}</span>
                </li>
              ))}
            </ul>
            {['queued', 'running', 'cancelling'].includes(jobData.status) && canWrite && (
              <Button type="button" variant="outline" size="sm" disabled={cancelPending} onClick={onCancelJob}>{t('cache.warmupCancel')}</Button>
            )}
            {['partial', 'failed', 'cancelled', 'interrupted'].includes(jobData.status) && canWrite && jobData.items.some(item => item.status === 'failed') && (
              <Button type="button" variant="outline" size="sm" disabled={retryPending} onClick={onRetryFailed}>{t('cache.warmupRetryFailed')}</Button>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={submitting} onClick={onClose}>{t('cancel')}</Button>
          <Button disabled={!canWrite || submitting || packages.length === 0} onClick={() => onStart(packages)}>
            <Icon name="download" size="sm" />
            {submitting ? t('cache.warmupLoading') : t('cache.warmupStart')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
