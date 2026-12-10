import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { PUBLIC_CLIENTS_QUERY_KEY, refreshPublicClients, usePublicAccessGuideUrl } from '@/admin/publicClients'
import Icon from '@/components/Icon'
import QueryErrorState from '@/components/QueryErrorState'
import SectionHeader from '@/components/SectionHeader'
import { useAppToast } from '@/components/Toast'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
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
    <section className="min-w-0 max-w-[720px]" data-settings-public-clients>
      <SectionHeader title={t('publicClients.settingsTitle')} />
      <p className="max-w-2xl text-[13px] leading-6 text-[var(--muted-foreground)]">
        {t('publicClients.settingsHint')}
        {' '}
        <a
          href={guideUrl}
          target="_blank"
          rel="noreferrer"
          className="stripe-focus-ring inline-flex items-center gap-1 rounded-sm font-[600] text-[var(--brand-text)] no-underline hover:underline"
        >
          {t('publicClients.guide')}
          <Icon name="open_in_new" size="sm" />
        </a>
      </p>
      <div className="mt-4 space-y-3">
        {query.isPending ? (
          <Skeleton role="status" aria-hidden={false} aria-busy="true" className="h-16">
            <span className="sr-only">{t('loading')}</span>
          </Skeleton>
        ) : query.isError && !query.data ? (
          <QueryErrorState message={t('publicClients.loadError')} onRetry={() => { void query.refetch() }} />
        ) : (
          <>
            {query.isError && (
              <StaleDataNotice
                message={t('publicClients.stale')}
                refreshing={query.isFetching}
                onRefresh={() => query.refetch()}
              />
            )}
            {acknowledgement ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--border)] p-4">
                <p className="text-[14px]" data-public-clients-acknowledgement>
                  {t('publicClients.acknowledgedBy', { by: acknowledgement.by, at: dateFormat.format(new Date(acknowledgement.at)) })}
                </p>
                <Button type="button" variant="outline" disabled={!canWrite || withdraw.isPending} onClick={() => setConfirming(true)}>
                  {t('publicClients.withdraw')}
                </Button>
              </div>
            ) : (
              <p className="rounded-md border border-[var(--border)] p-4 text-[14px]" data-public-clients-acknowledgement>
                {t('publicClients.notAcknowledged')}
              </p>
            )}
            {acknowledgement && !canWrite && (
              <p className="text-[13px] text-[var(--muted-foreground)]">{t('publicClients.readOnlyPrincipal')}</p>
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
    </section>
  )
}
