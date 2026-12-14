import { getApiError } from '@/lib/apiError'

import ActivityPanel from './ActivityPanel'
import EcosystemsPanel from './EcosystemsPanel'
import FetchesPanel from './FetchesPanel'
import FleetPanel from './FleetPanel'
import KpiBand from './KpiBand'
import LivePanel from './LivePanel'
import RuntimePanel from './RuntimePanel'
import SecurityPanel from './SecurityPanel'
import StoragePanel from './StoragePanel'
import TopPackagesPanel from './TopPackagesPanel'
import type { PanelFailure } from './types'
import type { OverviewData } from './useOverviewData'
import type { useOverviewPage } from './useOverviewPage'

function failureOf(query: { isError: boolean; error: unknown; refetch: () => unknown }, hasData: boolean): PanelFailure | null {
  if (!query.isError || hasData) return null
  return { permission: getApiError(query.error).status === 403, onRetry: () => { void query.refetch() } }
}

/**
 * B4 to B8 in reading order (brief §3.2). Each block sits in a slot whose span
 * the container queries in overview.css set; a block never changes row.
 */
export default function OverviewBlocks({ data, page }: { data: OverviewData; page: ReturnType<typeof useOverviewPage> }) {
  const { queries, service, overview } = data
  const { ctx, blocks } = page
  return (
    <>
      {blocks.kpis && (
        <div className="ov-slot" data-ov-slot="kpis" data-dashboard-period data-period-range={data.overviewRange}>
          <KpiBand
            ctx={ctx}
            overview={overview}
            stale={data.overviewStale}
            failure={failureOf(queries.overview, Boolean(overview))}
            runtime={data.runtime}
            runtimePending={queries.runtime.isPending && !queries.runtime.data}
            problems={service.status.problems}
            trendPoints={data.trendPoints}
            trendRange={data.trendData?.range}
          />
        </div>
      )}
      {blocks.traffic && (
        <>
          <div className="ov-slot" data-ov-slot="activity">
            <ActivityPanel
              ctx={ctx}
              points={data.trendPoints}
              pointsRange={data.trendData?.range ?? ctx.range}
              loading={queries.trends.isPending && !data.trendData}
              failure={failureOf(queries.trends, Boolean(data.trendData))}
              stale={Boolean(data.trendData && queries.trends.isError)}
              compact={page.compact}
              archived={Boolean(overview?.range?.archived)}
            />
          </div>
          <div className="ov-slot" data-ov-slot="live">
            <LivePanel ctx={ctx} now={queries.now.data} nowPending={data.nowPending} nowFailed={queries.now.isError} recent={queries.recent} slots={page.slots} reserveTop={page.liveReserve} />
          </div>
        </>
      )}
      <div className="ov-slot" data-ov-slot="fleet" data-ov-alone={blocks.upstreamHealthFullWidth || undefined}>
        <FleetPanel
          ctx={ctx}
          status={service.status}
          available={service.upstreamsAvailable}
          stale={service.upstreamsStale}
          pending={data.overviewPending}
          upstreamList={queries.upstreamList}
          geometry={page.fleet}
          alone={blocks.upstreamHealthFullWidth}
        />
      </div>
      {blocks.fetchesByUpstream && (
        <div className="ov-slot" data-ov-slot="fetches">
          <FetchesPanel ctx={ctx} breakdown={queries.breakdown} overview={overview} upstreamTotal={service.status.upstreams.length} cap={page.cap} background={page.background} skeletonRows={page.fetchesSkeleton} />
        </div>
      )}
      {blocks.breakdowns && (
        <>
          <div className="ov-slot" data-ov-slot="packages"><TopPackagesPanel ctx={ctx} breakdown={queries.breakdown} /></div>
          <div className="ov-slot" data-ov-slot="ecosystems"><EcosystemsPanel ctx={ctx} breakdown={queries.breakdown} /></div>
        </>
      )}
      <div className="ov-slot" data-ov-slot="security">
        <SecurityPanel ctx={ctx} security={queries.security} capabilities={queries.capabilities} blocklist={queries.blocklist} />
      </div>
      <div className="ov-slot" data-ov-slot="storage">
        <StoragePanel ctx={ctx} runtime={queries.runtime} cache={data.runtime?.cache} distribution={queries.distribution} />
      </div>
      <div className="ov-slot" data-ov-slot="runtime">
        <RuntimePanel ctx={ctx} runtime={queries.runtime} now={queries.now.data} nowPending={data.nowPending} />
      </div>
    </>
  )
}
