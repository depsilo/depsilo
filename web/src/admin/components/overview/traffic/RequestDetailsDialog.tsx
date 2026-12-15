import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import EcosystemIcon from '@/components/EcosystemIcon'
import Icon from '@/components/Icon'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PanelError } from '@/admin/components/PanelState'
import { getAdminRouteHref } from '@/admin/routes'
import { isAdminEcosystem } from '@/lib/adminApi.types'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'
import { REQUEST_OUTCOME_META, requestOutcome } from '@/lib/dashboardOverview'
import { PLACEHOLDER } from '@/lib/numberFormat'
import { BasicTab, ChainTab } from './requestFields'

interface RequestDetailsDialogProps {
  logId: number | null
  onClose: () => void
}

export default function RequestDetailsDialog({ logId, onClose }: RequestDetailsDialogProps) {
  const { t } = useTranslation()
  const [tab, setTab] = useState('basic')
  const query = useQuery({
    queryKey: ['admin', 'log-detail', logId],
    queryFn: ({ signal }) => adminApi.getLogDetail(logId as number, { signal }),
    enabled: logId !== null,
    retry: false,
    staleTime: 30_000,
  })

  const detail = query.data?.data
  const outcome = detail ? requestOutcome(detail) : 'unknown'
  const outcomeMeta = REQUEST_OUTCOME_META[outcome]

  let body: ReactNode
  if (query.isPending && !detail) {
    body = <Skeleton className="rq-skeleton" />
  } else if (query.isError && !detail) {
    body = (
      <PanelError
        className="p-0"
        message={getApiError(query.error).status === 403 ? t('common.permissionDenied') : getApiError(query.error).message}
        onRetry={() => { void query.refetch() }}
      />
    )
  } else if (!detail) {
    body = <p className="rq-note">{t('overview.requestUnavailable')}</p>
  } else {
    body = (
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label={t('overview.requestDetails')} activateOnFocus variant="line">
          <TabsTrigger value="basic">{t('overview.tabBasic')}</TabsTrigger>
          <TabsTrigger value="chain">{t('overview.tabChain')}</TabsTrigger>
        </TabsList>
        <div className="min-w-0">
          <TabsContent value="basic"><BasicTab detail={detail} t={t} /></TabsContent>
          <TabsContent value="chain"><ChainTab detail={detail} t={t} /></TabsContent>
        </div>
      </Tabs>
    )
  }

  return (
    <Dialog open={logId !== null} onOpenChange={(nextOpen) => { if (!nextOpen) onClose() }} modal>
      <DialogContent className="rq-dialog" finalFocus={true}>
        <DialogTitle className="pr-10">{t('overview.requestDetails')}</DialogTitle>
        <div className="rq-body">
          {detail && (
            <div className="rq-head">
              {isAdminEcosystem(detail.adapter_type) && <EcosystemIcon type={detail.adapter_type} size={18} decorative />}
              <span className="rq-title">
                {detail.package_name || t('recentDownloads.unknownPackage')}
                {detail.version && <span className="rq-version">@{detail.version}</span>}
              </span>
              <Badge variant="neutral">{detail.adapter_type || PLACEHOLDER}</Badge>
              <Badge variant={outcomeMeta.variant}>{t(outcomeMeta.key)}</Badge>
            </div>
          )}
          {body}
          <div className="rq-actions">
            {detail?.upstream && (
              <Link to={getAdminRouteHref('upstreams')} onClick={onClose} className="rq-link">
                {t('overview.viewUpstreams')}
              </Link>
            )}
            <Link to={getAdminRouteHref('accessLogs')} onClick={onClose} className="rq-link">
              <Icon name="receipt_long" size="sm" />
              {t('overview.openLogs')}
            </Link>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
