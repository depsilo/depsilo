import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from '@/components/ui/empty'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import AdminPage from '@/admin/components/AdminPage'
import PublicClientsNotice from '@/admin/components/PublicClientsNotice'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { getAdminRouteHref } from '@/admin/routes'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import EcosystemIcon from '@/components/EcosystemIcon'

import Icon, { type IconName } from '@/components/Icon'

import SectionHeader from '@/components/SectionHeader'
import { adminApi } from '@/lib/api'
import { cacheAttentionPercent, lruThresholdInForce } from '@/lib/dashboardOverview'
import type { DashboardResponse, SecuritySuggestionPage } from '@/lib/adminApi.types'
import { isAdminEcosystem } from '@/lib/adminApi.types'
import { publicClientsNeedAttention } from '@/lib/overviewCockpit'
import { formatTime } from '@/lib/utils'
import { needsAttention, unreachableByRole } from '@/lib/upstreamGroups'
import { upstreamStatus } from '@/lib/upstreamStatus'

interface AttentionQuarantineEvent {
  id: number
  ecosystem: string
  package: string
  version: string
  action: string
  reason: string
  created_at: string
}

const ATTENTION_SUGGESTIONS_PAGE = { page: 1 } as const
const ATTENTION_SUGGESTIONS_PARAMS = { page: 1, per_page: 20 } as const
const ATTENTION_QUARANTINE_PARAMS = { limit: 100 } as const

interface QueueItemProps {
  icon: IconName
  title: string
  detail: string
  count?: number
  tone: 'danger' | 'warning'
  href: string
  action: string
}

function QueueItem({ icon, title, detail, count, tone, href, action }: QueueItemProps) {
  return (
    <li className="flex min-w-0 flex-col gap-3 py-4 first:pt-0 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span
          aria-hidden
          className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md"
          style={{
            background: tone === 'danger' ? 'var(--danger-fill)' : 'var(--warn-fill)',
            color: tone === 'danger' ? 'var(--danger-text)' : 'var(--warn-text)',
          }}
        >
          <Icon name={icon} size="sm" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[13px] font-[600] text-[var(--foreground)]">{title}</h3>
            {count !== undefined && (
              <Badge variant={tone === 'danger' ? "destructive" : 'warning'}>{count.toLocaleString()}</Badge>
            )}
          </div>
          <p className="mt-1 max-w-2xl text-[12px] leading-5 text-[var(--muted-foreground)]">{detail}</p>
        </div>
      </div>
      <Link
        to={href}
        className="stripe-focus-ring inline-flex min-h-10 shrink-0 items-center justify-center gap-1 rounded-sm px-2.5 text-[12px] font-[600] no-underline text-[var(--brand-text)] transition-colors duration-150 hover:bg-[var(--accent)] sm:self-center"
      >
        {action}
        <span aria-hidden>→</span>
      </Link>
    </li>
  )
}

function AttentionSkeleton() {
  return (
    <div aria-busy="true" className="space-y-3">
      {[0, 1, 2].map(index => (
        <Skeleton key={index} aria-hidden className="h-16 rounded-md bg-[var(--muted)]" />
      ))}
    </div>
  )
}

export default function Attention() {
  const { t } = useTranslation()

  const dashboardQuery = useQuery({
    queryKey: ['admin', 'dashboard'],
    queryFn: ({ signal }) => adminApi.getDashboard({ signal }),
    refetchInterval: 30_000,
    retry: false,
  })
  const upstreamsQuery = useQuery({
    queryKey: ['admin', 'upstreams'],
    queryFn: async ({ signal }) => (await adminApi.listUpstreams({ signal })).data,
    refetchInterval: 30_000,
    retry: false,
  })
  const suggestionsQuery = useQuery({
    queryKey: ['admin', 'security', 'suggestions', ATTENTION_SUGGESTIONS_PAGE],
    queryFn: ({ signal }) => adminApi.listSuggestions(ATTENTION_SUGGESTIONS_PARAMS, { signal }),
    refetchInterval: 30_000,
    retry: false,
  })
  const quarantineQuery = useQuery({
    queryKey: ['admin', 'quarantine', 'events', ATTENTION_QUARANTINE_PARAMS],
    queryFn: async ({ signal }) => {
      const response = await adminApi.listQuarantineEvents(ATTENTION_QUARANTINE_PARAMS, { signal })
      return response.data as { items: AttentionQuarantineEvent[]; total: number }
    },
    refetchInterval: 30_000,
    retry: false,
  })

  const dashboard = dashboardQuery.data?.data as DashboardResponse | undefined
  const suggestions = suggestionsQuery.data?.data as SecuritySuggestionPage | undefined
  const upstreamItems = upstreamsQuery.data?.items ?? []
  // Only an Upstream in use needs attention, as on the Overview and the
  // Upstreams page it links to. An unreachable standby, such as an official
  // source a mainland instance does not use, is a note beside the queue.
  const unhealthyUpstreams = upstreamItems.filter(item => needsAttention({ ...item, inUse: item.in_use }))
  const standbyUpstreams = unreachableByRole(upstreamItems).standby
  const unobservedUpstreams = upstreamItems.filter(item => upstreamStatus(item) === 'unknown')
  const suggestionCount = suggestions?.total ?? 0
  const cacheUsagePercent = dashboard?.cache_usage_percent
  const cacheLRUThresholdPercent = dashboard?.cache_lru_threshold_percent
  const cacheNeedsAttention = cacheUsagePercent !== undefined && cacheUsagePercent > cacheAttentionPercent(cacheLRUThresholdPercent)
  const publicClients = dashboard?.public_clients
  const publicClientsPending = publicClientsNeedAttention(publicClients)
  const isQueueLoading = dashboardQuery.isPending || suggestionsQuery.isPending || upstreamsQuery.isPending
  const queueInitialFailure =
    (dashboardQuery.isError && !dashboardQuery.data) ||
    (suggestionsQuery.isError && !suggestionsQuery.data) || (upstreamsQuery.isError && !upstreamsQuery.data)
  const queueRefreshFailure = dashboardQuery.isRefetchError || suggestionsQuery.isRefetchError || upstreamsQuery.isRefetchError
  const quarantineInitialFailure = quarantineQuery.isError && !quarantineQuery.data
  const quarantineRefreshFailure = quarantineQuery.isRefetchError
  const queueIsEmpty = unhealthyUpstreams.length === 0 && suggestionCount === 0 && !cacheNeedsAttention && !publicClientsPending
  const quarantineEvents = quarantineQuery.data?.items.slice(0, 5) ?? []

  function refreshQueue() {
    void Promise.all([
      dashboardQuery.refetch(),
      suggestionsQuery.refetch(),
      upstreamsQuery.refetch(),
    ])
  }

  return (
    <AdminPage description={t('attention.subtitle')}>
      <div className="space-y-10">
        <section aria-labelledby="attention-queue-title">
          <SectionHeader
            title={t('attention.queueTitle')}
            hint={t('attention.queueHint')}
          />
          {isQueueLoading ? (
            <AttentionSkeleton />
          ) : (
            <div className="space-y-3">
              {queueInitialFailure && (
                <Alert variant={"destructive"}><AlertDescription>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span>{t('attention.queueUnavailable')}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-busy={dashboardQuery.isFetching || suggestionsQuery.isFetching || upstreamsQuery.isFetching || undefined}
                      disabled={dashboardQuery.isFetching || suggestionsQuery.isFetching || upstreamsQuery.isFetching}
                      onClick={refreshQueue}
                    >
                      {t('attention.retry')}
                    </Button>
                  </div>
                </AlertDescription></Alert>
              )}
              {queueRefreshFailure && !queueInitialFailure && (
                <Alert variant={"warning"}><AlertDescription>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span>{t('attention.queueStale')}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-busy={dashboardQuery.isFetching || suggestionsQuery.isFetching || upstreamsQuery.isFetching || undefined}
                      disabled={dashboardQuery.isFetching || suggestionsQuery.isFetching || upstreamsQuery.isFetching}
                      onClick={refreshQueue}
                    >
                      {t('attention.retry')}
                    </Button>
                  </div>
                </AlertDescription></Alert>
              )}
              {unobservedUpstreams.length > 0 && <p className="text-[14px] text-muted-foreground">{t('attention.unobserved', { count: unobservedUpstreams.length })}</p>}
              {standbyUpstreams.length > 0 && (
                <p data-attention-standby className="text-[14px] text-muted-foreground [overflow-wrap:anywhere]">
                  {t('attention.standbyUnreachable', {
                    count: standbyUpstreams.length,
                    names: standbyUpstreams.slice(0, 3)
                      .map(item => t('attention.standbyName', { name: item.name, ecosystem: ecosystemLabel(item.adapter_type) }))
                      .join(t('dashboard.listSeparator')),
                  })}
                </p>
              )}
              {!queueInitialFailure && queueIsEmpty ? (
                <Empty style={{ minHeight: 180 }}><EmptyHeader><EmptyMedia variant="icon"><Icon name={"task_alt"} size="sm" /></EmptyMedia><EmptyTitle>{t('attention.allClearTitle')}</EmptyTitle>{t('attention.allClearHint') && <EmptyDescription>{t('attention.allClearHint')}</EmptyDescription>}</EmptyHeader></Empty>
              ) : !queueIsEmpty ? (
                <ul className="divide-y divide-[var(--border)]">
                  {unhealthyUpstreams.length > 0 && (
                    <QueueItem
                      icon="cloud_off"
                      title={t('attention.upstreamsTitle')}
                      detail={t('attention.upstreamsDetail', {
                        count: unhealthyUpstreams.length,
                        names: unhealthyUpstreams.slice(0, 3).map(item => item.name).join(t('dashboard.listSeparator')),
                      })}
                      count={unhealthyUpstreams.length}
                      tone={unhealthyUpstreams.some(item => upstreamStatus(item) === 'failed') ? 'danger' : 'warning'}
                      href={`${getAdminRouteHref('upstreams')}?status=attention`}
                      action={t('attention.reviewUpstreams')}
                    />
                  )}
                  {publicClientsPending && (
                    <li className="flex min-w-0 items-start gap-3 py-4 first:pt-0" data-attention-queue="public-clients">
                      <span
                        aria-hidden
                        className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md"
                        style={{ background: 'var(--warn-fill)', color: 'var(--warn-text)' }}
                      >
                        <Icon name="public" size="sm" />
                      </span>
                      <div className="min-w-0">
                        <h3 className="text-[13px] font-[600] text-[var(--foreground)]">{t('publicClients.title')}</h3>
                        <p className="mt-1 max-w-2xl text-[12px] leading-5 text-[var(--muted-foreground)]">{t('publicClients.detail')}</p>
                        <PublicClientsNotice networks={publicClients.networks} other={publicClients.other} />
                      </div>
                    </li>
                  )}
                  {suggestionCount > 0 && (
                    <QueueItem
                      icon="gpp_maybe"
                      title={t('attention.securityTitle')}
                      detail={t('attention.securityDetail', { count: suggestionCount })}
                      count={suggestionCount}
                      tone="warning"
                      href={`${getAdminRouteHref('security')}?tab=suggestions`}
                      action={t('attention.reviewSecurity')}
                    />
                  )}
                  {cacheNeedsAttention && (
                    <QueueItem
                      icon="storage"
                      title={t('attention.cacheTitle')}
                      detail={t('attention.cacheDetail', { percent: cacheUsagePercent.toFixed(1), threshold: lruThresholdInForce(cacheLRUThresholdPercent) })}
                      tone={cacheUsagePercent >= 100 ? 'danger' : 'warning'}
                      href={getAdminRouteHref('cache')}
                      action={t('attention.manageCache')}
                    />
                  )}
                </ul>
              ) : null}
            </div>
          )}
        </section>

        <section aria-labelledby="attention-recent-title">
          <SectionHeader
            title={t('attention.recentTitle')}
            hint={t('attention.recentHint')}
            action={(
              <Link
                to={getAdminRouteHref('quarantine')}
                className="stripe-focus-ring inline-flex min-h-10 items-center rounded-sm px-2 text-[12px] font-[600] no-underline text-[var(--brand-text)] hover:bg-[var(--accent)]"
              >
                {t('attention.viewQuarantine')}
              </Link>
            )}
          />
          {quarantineQuery.isPending ? (
            <AttentionSkeleton />
          ) : (
            <div className="space-y-3">
              {quarantineInitialFailure && (
                <Alert variant={"destructive"}><AlertDescription>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span>{t('attention.recentUnavailable')}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-busy={quarantineQuery.isFetching || undefined}
                      disabled={quarantineQuery.isFetching}
                      onClick={() => { void quarantineQuery.refetch() }}
                    >
                      {t('attention.retryRecent')}
                    </Button>
                  </div>
                </AlertDescription></Alert>
              )}
              {quarantineRefreshFailure && !quarantineInitialFailure && (
                <Alert variant={"warning"}><AlertDescription>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span>{t('attention.recentStale')}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-busy={quarantineQuery.isFetching || undefined}
                      disabled={quarantineQuery.isFetching}
                      onClick={() => { void quarantineQuery.refetch() }}
                    >
                      {t('attention.retryRecent')}
                    </Button>
                  </div>
                </AlertDescription></Alert>
              )}
              {!quarantineInitialFailure && quarantineEvents.length === 0 ? (
                <Empty style={{ minHeight: 160 }}><EmptyHeader><EmptyMedia variant="icon"><Icon name={"shield"} size="sm" /></EmptyMedia><EmptyTitle>{t('attention.noRecentTitle')}</EmptyTitle>{t('attention.noRecentHint') && <EmptyDescription>{t('attention.noRecentHint')}</EmptyDescription>}</EmptyHeader></Empty>
              ) : quarantineEvents.length > 0 ? (
                <ol>
                  {quarantineEvents.map((event, index) => (
                    <li
                      key={event.id}
                      className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:items-center"
                      style={{ borderBottom: index < quarantineEvents.length - 1 ? '1px solid var(--border)' : 'none' }}
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        {isAdminEcosystem(event.ecosystem) && (
                          <EcosystemIcon type={event.ecosystem} size={16} />
                        )}
                        <div className="min-w-0">
                          <p className="break-all font-mono text-[13px] font-[500] text-[var(--foreground)]">
                            <Link className="stripe-focus-ring text-[var(--brand-text)] underline" to={`${getAdminRouteHref('quarantine')}?${new URLSearchParams({ tab: 'events', package: event.package, ecosystem: event.ecosystem, action: event.action })}`}>{event.package}</Link>
                            {event.version ? <span className="text-[var(--muted-foreground)]"> @{event.version}</span> : null}
                          </p>
                          <p className="mt-1 line-clamp-2 text-[12px] leading-5 text-[var(--muted-foreground)]">
                            {event.reason || t('attention.noReason')}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center justify-between gap-3 pl-6 sm:justify-end sm:pl-0">
                        <Badge variant={event.action.includes('blocked') || event.action === 'tamper_detected' ? "destructive" : 'warning'}>
                          {t(`quarantine.action.${event.action}`)}
                        </Badge>
                        <time className="font-mono text-[12px] tabular-nums text-[var(--muted-foreground)]" dateTime={event.created_at}>
                          {formatTime(event.created_at)}
                        </time>
                      </div>
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>
          )}
        </section>
      </div>
    </AdminPage>
  )
}
