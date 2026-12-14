import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { AdminPanel, PanelLink } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { PackageName } from '@/admin/components/PackageCell'
import { PanelEmpty, PanelLoading } from '@/admin/components/PanelState'
import { ActionWord } from '@/admin/quarantine/parts'
import { getAdminRouteHref } from '@/admin/routes'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatTime } from '@/lib/utils'

import type { AttentionQueue } from './useAttentionQueue'

/** Decisions shown here; the Quarantine page holds the rest. */
const RECENT_LIMIT = 5

/**
 * 最近供应链决策: the five newest quarantine decisions as a full-width flush
 * table (time, package in sans 500 linking to its events, version in mono,
 * the decision as a mark and word, the reason muted), history rather than a
 * queue, so its caption says so. Loading, failure, stale and empty stay inside the panel.
 */
export default function RecentDecisionsPanel({ query }: { query: AttentionQueue['quarantineQuery'] }) {
  const { t } = useTranslation()
  const initialFailure = query.isError && !query.data
  const events = query.data?.items.slice(0, RECENT_LIMIT) ?? []
  const retry = (
    <Button type="button" variant="outline" size="sm" aria-busy={query.isFetching || undefined} disabled={query.isFetching} onClick={() => { void query.refetch() }}>
      {t('attention.retryRecent')}
    </Button>
  )

  return (
    <AdminPanel
      title={<span id="attention-recent-title">{t('attention.recentTitle')}</span>}
      aria-labelledby="attention-recent-title"
      action={<PanelLink to={getAdminRouteHref('quarantine')}>{t('attention.viewQuarantine')}</PanelLink>}
      flush
      footer={<p className="att-caption">{t('attention.recentHint')}</p>}
    >
      {query.isPending ? <PanelLoading rows={3} /> : (
        <>
          {(initialFailure || query.isRefetchError) && (
            <div className="att-notice">
              {initialFailure
                ? <Notice tone="danger" action={retry}>{t('attention.recentUnavailable')}</Notice>
                : <Notice tone="warning" action={retry}>{t('attention.recentStale')}</Notice>}
            </div>
          )}
          {events.length > 0 && (
            <TableContainer label={t('attention.recentTitle')} minWidth={720}>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">{t('quarantine.col.time')}</TableHead>
                    <TableHead scope="col">{t('quarantine.col.package')}</TableHead>
                    <TableHead scope="col">{t('quarantine.col.version')}</TableHead>
                    <TableHead scope="col">{t('quarantine.col.action')}</TableHead>
                    <TableHead scope="col">{t('quarantine.col.reason')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {events.map(event => (
                    <TableRow key={event.id} data-attention-decision={event.id}>
                      <TableCell className="att-time"><time dateTime={event.created_at}>{formatTime(event.created_at)}</time></TableCell>
                      <TableCell rowHeader className="max-w-72">
                        <Link
                          className="att-decision-link"
                          to={`${getAdminRouteHref('quarantine')}?${new URLSearchParams({ tab: 'events', package: event.package, ecosystem: event.ecosystem, action: event.action })}`}
                        >
                          <PackageName ecosystem={event.ecosystem} name={event.package} />
                        </Link>
                      </TableCell>
                      <TableCell>{event.version ? <span className="font-mono text-[12px] leading-[18px]">{event.version}</span> : '—'}</TableCell>
                      <TableCell><ActionWord action={event.action} /></TableCell>
                      <TableCell className="att-decision-reason" title={event.reason || undefined}>{event.reason || t('attention.noReason')}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
          {events.length === 0 && !initialFailure && (
            <PanelEmpty icon="shield" title={t('attention.noRecentTitle')} hint={t('attention.noRecentHint')} />
          )}
        </>
      )}
    </AdminPanel>
  )
}
