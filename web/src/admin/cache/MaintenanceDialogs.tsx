import { useTranslation } from 'react-i18next'

import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import { getApiError } from '@/lib/apiError'

import CleanupDialog from './CleanupDialog'
import type { useCacheMaintenance } from './useCacheMaintenance'
import WarmupDialog from './WarmupDialog'

/** The cleanup, warmup and cancel-warmup dialogs of the cache page, driven by useCacheMaintenance. */
export default function MaintenanceDialogs({ maintenance, canWrite }: { maintenance: ReturnType<typeof useCacheMaintenance>; canWrite: boolean }) {
  const { t } = useTranslation()
  const { cleanup, warmup } = maintenance
  return (
    <>
      <CleanupDialog
        open={cleanup.open}
        preview={cleanup.preview}
        result={cleanup.result}
        pending={cleanup.mutation.isPending}
        errorMessage={cleanup.errorMessage}
        canWrite={canWrite}
        onClose={cleanup.close}
        onConfirm={() => cleanup.mutation.mutate()}
        onNewPreview={cleanup.newPreview}
      />
      <WarmupDialog
        open={warmup.open}
        onClose={warmup.close}
        ecosystem={warmup.ecosystem}
        onEcosystemChange={warmup.setEcosystem}
        text={warmup.text}
        onTextChange={warmup.setText}
        state={warmup.state}
        jobId={warmup.jobId}
        job={warmup.job}
        canWrite={canWrite}
        actionFailed={warmup.cancel.isError || warmup.retry.isError}
        cancelPending={warmup.cancel.isPending}
        retryPending={warmup.retry.isPending}
        onCancelJob={() => { warmup.cancel.reset(); warmup.setCancelOpen(true) }}
        onRetryFailed={() => warmup.retry.mutate()}
        onStart={packages => { void warmup.start(packages) }}
      />
      <ConfirmActionDialog
        open={warmup.cancelOpen}
        title={t('cache.warmupCancel')}
        description={t('cache.warmupCancelConfirm')}
        cancelLabel={t('cancel')}
        confirmLabel={t('cache.warmupCancel')}
        pendingLabel={t('loading')}
        pending={warmup.cancel.isPending}
        errorMessage={warmup.cancel.isError ? getApiError(warmup.cancel.error).message : undefined}
        onClose={() => warmup.setCancelOpen(false)}
        onConfirm={() => { if (canWrite) warmup.cancel.mutate() }}
      />
    </>
  )
}
