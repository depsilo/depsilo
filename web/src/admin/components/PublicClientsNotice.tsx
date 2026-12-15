import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import { refreshPublicClients, usePublicAccessGuideUrl } from '@/admin/publicClients'
import Icon from '@/components/Icon'
import { useAppToast } from '@/components/Toast'
import { Button } from '@/components/ui/button'
import { usePrincipal } from '@/hooks/usePrincipal'
import type { PublicClientNetwork, PublicClientOther, PublicClientRoute } from '@/lib/adminApi.types'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'
import { formatTime } from '@/lib/utils'

/** Networks listed one by one; the requests of the others are summed. */
const LISTED_NETWORKS = 3

const ROUTE_LABELS: Record<PublicClientRoute, string> = {
  package: 'publicClients.routePackage',
  portal: 'publicClients.routePortal',
  api: 'publicClients.routeApi',
  admin: 'publicClients.routeAdmin',
}

interface PublicClientsNoticeProps {
  networks: PublicClientNetwork[]
  other: PublicClientOther | null
}

/**
 * The public networks clients came from since the service started, and the
 * two ways to settle the notice: restrict access as the deployment guide
 * describes, or acknowledge that the exposure is intended. The caller shows
 * the title and what the exposure means.
 */
export default function PublicClientsNotice({ networks, other }: PublicClientsNoticeProps) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage?.startsWith('zh') ? 'zh-CN' : 'en'
  const toast = useAppToast()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()
  const guideUrl = usePublicAccessGuideUrl()
  const [confirming, setConfirming] = useState(false)
  const acknowledge = useMutation({
    mutationFn: () => adminApi.acknowledgePublicClients(),
    // The dialog stays busy until the refreshed status no longer reports the notice.
    onSuccess: async () => {
      await refreshPublicClients(queryClient)
      setConfirming(false)
      toast.show({ tone: 'success', message: t('publicClients.acknowledged') })
    },
  })

  const listed = networks.slice(0, LISTED_NETWORKS)
  const moreRequests = networks.slice(LISTED_NETWORKS).reduce((sum, network) => sum + network.requests, other?.requests ?? 0)
  const routes = (kinds: PublicClientRoute[]) => kinds.map(kind => t(ROUTE_LABELS[kind])).join(t('dashboard.listSeparator'))

  return (
    <div className="public-clients min-w-0" data-public-clients>
      <ul aria-label={t('publicClients.networksLabel')} className="mt-1.5 space-y-1.5 text-[12px] leading-[18px]">
        {listed.map(network => (
          <li key={network.network} data-public-network={network.network} className="min-w-0">
            <span className="font-mono font-medium text-[var(--foreground)]">{network.network}</span>
            <span className="text-[var(--muted-foreground)]">{` · ${routes(network.routes)}`}</span>
            <span className="block tabular-nums text-[var(--muted-foreground)]">
              {t('publicClients.seen', {
                first: formatTime(network.first_seen_at),
                last: formatTime(network.last_seen_at),
                count: network.requests,
                requests: network.requests.toLocaleString(locale),
              })}
            </span>
          </li>
        ))}
      </ul>
      {moreRequests > 0 && (
        <p className="mt-1 text-[12px] leading-[18px] text-[var(--muted-foreground)]" data-public-clients-more>
          {t('publicClients.more', { count: moreRequests, requests: moreRequests.toLocaleString(locale) })}
        </p>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        {canWrite ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(true)}>
            {t('publicClients.acknowledge')}
          </Button>
        ) : (
          <p className="text-[12px] leading-[18px] text-[var(--muted-foreground)]">{t('publicClients.readOnly')}</p>
        )}
        <a
          href={guideUrl}
          target="_blank"
          rel="noreferrer"
          className="stripe-focus-ring inline-flex min-h-10 items-center gap-1 rounded-sm text-[12px] leading-[18px] font-[600] text-[var(--brand-text)] no-underline hover:underline"
        >
          {t('publicClients.guide')}
          <Icon name="open_in_new" size="sm" />
        </a>
      </div>
      <ConfirmActionDialog
        open={confirming}
        title={t('publicClients.confirmTitle')}
        description={t('publicClients.confirmBody')}
        cancelLabel={t('cancel')}
        confirmLabel={t('publicClients.confirm')}
        pendingLabel={t('publicClients.confirming')}
        confirmVariant="primary"
        pending={acknowledge.isPending}
        errorMessage={acknowledge.isError ? getApiError(acknowledge.error).message : undefined}
        onClose={() => {
          setConfirming(false)
          acknowledge.reset()
        }}
        onConfirm={() => acknowledge.mutate()}
      />
    </div>
  )
}
