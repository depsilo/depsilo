import type { UseQueryResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { PanelError, PanelLoading } from '@/admin/components/PanelState'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import type { adminApi } from '@/lib/api'
import type { Snapshot } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'

import './cache.css'

type DetailQuery = UseQueryResult<Awaited<ReturnType<typeof adminApi.getSnapshot>>>

interface SnapshotActivationDialogProps {
  target: Snapshot | null
  detail: DetailQuery
  pending: boolean
  errorMessage: string | null
  canWrite: boolean
  onClose: () => void
  onConfirm: (snapshot: Snapshot) => void
}

/** 启用快照: what snapshot-only mode refuses, then the manifest's first versions before the confirm. */
export default function SnapshotActivationDialog({ target, detail, pending, errorMessage, canWrite, onClose, onConfirm }: SnapshotActivationDialogProps) {
  const { t } = useTranslation()
  const data = detail.data?.data
  return (
    <Dialog open={target !== null} onOpenChange={open => { if (!open && !pending) onClose() }}>
      <DialogContent className="sm:max-w-[560px]" closeDisabled={pending}>
        <DialogTitle className="pr-10">{t('snapshot.activationTitle', { name: target?.name })}</DialogTitle>
        <p className="text-[13px] leading-5 text-foreground-2">{t('snapshot.activationImpact')}</p>
        {detail.isPending ? <PanelLoading rows={4} density="compact" /> : detail.isError ? (
          <PanelError className="p-0" message={getApiError(detail.error).message} onRetry={() => { void detail.refetch() }} />
        ) : data && (
          <>
            <p className="text-[13px] leading-5 text-foreground-2 tabular-nums">{t('snapshot.activationScope', { count: data.total, shown: data.items.length })}</p>
            <ul className="cw-rows max-h-60 overflow-auto rounded-[var(--ui-radius-md)] shadow-[inset_0_0_0_1px_var(--divider)]">
              {data.items.map(item => (
                <li key={item.id} className="py-1! text-[12px] leading-[18px] break-all">
                  <span className="text-muted-foreground">{ecosystemLabel(item.ecosystem)} · </span>
                  <span className="text-foreground">{item.package}</span><span className="font-mono text-foreground-2">@{item.version}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {errorMessage && <Notice tone="danger">{errorMessage}</Notice>}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onClose}>{t('cancel')}</Button>
          <Button disabled={!canWrite || !detail.isSuccess || pending} onClick={() => target && onConfirm(target)}>{t('snapshot.confirmActivation')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
