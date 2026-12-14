import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { PUBLIC_CLIENTS_QUERY_KEY, refreshPublicClients, usePublicAccessGuideUrl } from '@/admin/publicClients'
import { AdminPanel, PanelChip, PanelLink } from '@/admin/components/AdminPanel'
import { PanelError, PanelLoading } from '@/admin/components/PanelState'
import { useAppToast } from '@/components/Toast'
import { Button } from '@/components/ui/button'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'

/**
 * Who acknowledged that the instance is meant to be reachable from public
 * networks, and when, with the way to withdraw it. The acknowledgement lives
 * in the database, so this works while config.toml cannot be read.
 */
export default function PublicClientsSettings() {
  const { t, i18n } = useTranslation()
  const toast = useAppToast()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()
  const guideUrl = usePublicAccessGuideUrl()
  const [confirming, setConfirming] = useState(false)
  const query = useQuery({
    queryKey: PUBLIC_CLIENTS_QUERY_KEY,
    queryFn: async ({ signal }) => (await adminApi.getPublicClients({ signal })).data,
  })
  const withdraw = useMutation({
    mutationFn: async () => (await adminApi.withdrawPublicClientsAcknowledgement()).data,
    onSuccess: async data => {
      queryClient.setQueryData(PUBLIC_CLIENTS_QUERY_KEY, data)
      await refreshPublicClients(queryClient)
      setConfirming(false)
      toast.show({ tone: 'success', message: t('publicClients.withdrawn') })
    },
  })

  const dateFormat = new Intl.DateTimeFormat(i18n.resolvedLanguage?.startsWith('zh') ? 'zh-CN' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  const acknowledgement = query.data?.acknowledgement

  return (
    <AdminPanel
      title={t('publicClients.settingsTitle')}
      chip={acknowledgement ? <PanelChip tone="warning">{t('publicClients.acknowledgedChip')}</PanelChip> : undefined}
      action={<PanelLink href={guideUrl}>{t('publicClients.guide')}</PanelLink>}
      data-settings-public-clients
    >
      <div className="space-y-3">
        <p className="text-[13px] leading-5 text-foreground-2">{t('publicClients.settingsHint')}</p>
        {query.isPending ? (
          <PanelLoading rows={1} />
        ) : query.isError && !query.data ? (
          <PanelError className="p-0" message={t('publicClients.loadError')} onRetry={() => { void query.refetch() }} />
        ) : (
          <>
            {query.isError && (
              <StaleDataNotice
                message={t('publicClients.stale')}
                refreshing={query.isFetching}
                onRefresh={() => query.refetch()}
              />
            )}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--ui-radius-md)] bg-muted px-3 py-2">
              <p className="text-[13px] leading-5 text-foreground" data-public-clients-acknowledgement>
                {acknowledgement
                  ? t('publicClients.acknowledgedBy', { by: acknowledgement.by, at: dateFormat.format(new Date(acknowledgement.at)) })
                  : t('publicClients.notAcknowledged')}
              </p>
              {acknowledgement && (
                <Button type="button" variant="outline" size="sm" disabled={!canWrite || withdraw.isPending} onClick={() => setConfirming(true)}>
                  {t('publicClients.withdraw')}
                </Button>
              )}
            </div>
            {acknowledgement && !canWrite && (
              <p className="text-[12px] leading-[18px] text-muted-foreground">{t('publicClients.readOnlyPrincipal')}</p>
            )}
          </>
        )}
      </div>
      <ConfirmActionDialog
        open={confirming}
        title={t('publicClients.withdrawTitle')}
        description={t('publicClients.withdrawBody')}
        cancelLabel={t('cancel')}
        confirmLabel={t('publicClients.withdraw')}
        pendingLabel={t('publicClients.withdrawing')}
        confirmVariant="primary"
        pending={withdraw.isPending}
        errorMessage={withdraw.isError ? getApiError(withdraw.error).message : undefined}
        onClose={() => {
          setConfirming(false)
          withdraw.reset()
        }}
        onConfirm={() => withdraw.mutate()}
      />
    </AdminPanel>
  )
}
