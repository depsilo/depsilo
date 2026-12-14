import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import AdminPage from '@/admin/components/AdminPage'
import AttentionPanel, { AttentionLine } from '@/admin/components/overview/AttentionPanel'
import { useAttentionView } from '@/admin/components/overview/attentionText'
import ContextLine from '@/admin/components/overview/ContextLine'
import GuidePanel from '@/admin/components/overview/GuidePanel'
import HeaderActions from '@/admin/components/overview/HeaderActions'
import OverviewBlocks from '@/admin/components/overview/OverviewBlocks'
import StatusCapsule from '@/admin/components/overview/StatusCapsule'
import StatusDialog from '@/admin/components/overview/StatusDialog'
import { useDeltaBaseline } from '@/admin/components/overview/useDeltaBaseline'
import { useOverviewData } from '@/admin/components/overview/useOverviewData'
import { useOverviewPage } from '@/admin/components/overview/useOverviewPage'
import { useOverviewWidth } from '@/admin/components/overview/useOverviewWidth'
import { useRememberShape } from '@/admin/components/overview/shapeMemory'
import type { DashboardRange } from '@/lib/adminApi.types'
import { readDashboardRange, writeDashboardRange } from '@/lib/dashboardOverview'
import { resolveText } from '@/lib/textRef'
import '@/admin/components/overview/overview.css'
import '@/admin/components/overview/header.css'
import '@/admin/components/overview/top.css'
import '@/admin/components/overview/dialog.css'

const NO_LINE = { scope: null, notice: null }

/**
 * The Admin Overview (/admin), direction B "Control room": the header band,
 * then one 24-track grid in reading order B1-B8 (brief §3.2). The page
 * fetches, plans and lays out blocks; each panel builds its own model from
 * the foundation modules (src/lib/overview*.ts).
 */
export default function Dashboard() {
  const { t } = useTranslation()
  const [range, setRange] = useState<DashboardRange>(() => readDashboardRange())
  const [statusOpen, setStatusOpen] = useState(false)
  const data = useOverviewData(range)
  const { ref: overviewRef, ...width } = useOverviewWidth<HTMLDivElement>()
  const page = useOverviewPage(range, data, width)
  const contextRef = useRef<HTMLDivElement>(null)
  useRememberShape(page.settled, contextRef)
  const { queries, service, overview } = data
  const { ctx, blocks, attention, locale } = page
  const openStatus = () => setStatusOpen(true)
  const view = useAttentionView({
    policy: data.policy.status,
    lruThresholdPercent: service.snapshot?.cache_lru_threshold_percent,
    locale,
    nowMs: ctx.nowMs,
    onOpenStatus: openStatus,
  })
  const baseline = useDeltaBaseline({
    overview, runtime: data.runtime, problems: service.status.problems, locale, enabled: blocks.kpis && !data.switching,
  })

  function changeRange(next: DashboardRange) {
    writeDashboardRange(next)
    setRange(next)
  }

  const retryOverview = () => {
    void queries.overview.refetch()
    if (data.trendsStale) void queries.trends.refetch()
  }
  const panelForm = attention.form === 'panel'
  // The delta baseline stands alone under the B2 panel; while the status
  // loads, a page that last settled that way keeps the line's slot (it makes
  // no claim), so B2 arriving pushes the blocks below by its own height only.
  const baselineAlone = panelForm || page.baselineReserve > 0
  const attentionLine = attention.form === 'compact' || attention.form === 'unconfirmed'
    ? <AttentionLine layout={attention} view={view} /> : null

  return (
    <div ref={overviewRef} className="ov mx-auto w-full min-w-0">
      <AdminPage
        titleAccessory={(
          <StatusCapsule
            capsule={page.capsule}
            health={service.pending ? 'loading' : service.status.health}
            open={statusOpen}
            onOpen={openStatus}
          />
        )}
        actions={(
          <HeaderActions range={range} onRangeChange={changeRange} lastUpdated={data.lastUpdated} fetching={data.fetching} onRefresh={data.refreshAll} />
        )}
      >
        <div
          className="ov-grid"
          data-dashboard-root
          data-dashboard-health
          data-query-key="dashboard-snapshot"
          data-ov-layout={ctx.layout}
          data-ov-trouble={ctx.trouble || undefined}
        >
          {/* B1 (+ the B2 info line): above the B2 panel when there is one, whose delta baseline then stands alone below it. */}
          <div ref={contextRef} className="ov-slot" data-ov-slot="context" data-ov-reserve={page.contextReserve || undefined}>
            <ContextLine line={page.notice} attention={attentionLine} baseline={baselineAlone ? null : baseline} onRange={changeRange} onRetry={retryOverview} />
          </div>
          {panelForm && (
            <div className="ov-slot" data-ov-slot="attention">
              <AttentionPanel layout={attention} view={view} columns={page.columns} locale={locale} />
            </div>
          )}
          {baselineAlone && (baseline || page.baselineReserve > 0) && (
            <div className="ov-slot" data-ov-slot="baseline" data-ov-reserve={page.baselineReserve || undefined}>
              {baseline && <ContextLine line={NO_LINE} attention={null} baseline={baseline} onRange={changeRange} onRetry={retryOverview} />}
            </div>
          )}
          {blocks.guide && (
            <div className="ov-slot" data-ov-slot="guide">
              <GuidePanel firstUse={data.usage === 'waiting-first-request'} blocked={service.status.health === 'unavailable'} onOpenStatus={openStatus} />
            </div>
          )}
          <OverviewBlocks data={data} page={page} />
        </div>
        <StatusDialog
          open={statusOpen}
          onOpenChange={setStatusOpen}
          label={resolveText(page.capsule.label, t)}
          checks={page.checks}
          status={service.status}
          problems={page.items.filter(item => item.kind === 'problem' || item.kind === 'disk')}
          view={view}
          now={queries.now.data}
          upstreamsStale={service.upstreamsStale}
          upstreamsUpdatedAt={service.snapshotUpdatedAt}
          refreshing={service.refreshing}
          onRefresh={data.refreshStatus}
          locale={locale}
        />
      </AdminPage>
    </div>
  )
}
