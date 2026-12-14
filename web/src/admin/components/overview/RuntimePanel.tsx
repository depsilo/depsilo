import { useTranslation } from 'react-i18next'

import type { NowResponse } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'
import { buildRuntimeFigures } from '@/lib/overviewResources'

import { Panel, PanelError } from './Panel'
import type { useRuntime } from './queries'
import RuntimeReadouts from './resources/RuntimeReadouts'
import type { PanelContext } from './types'
import './resources/runtime.css'

export interface RuntimePanelProps {
  ctx: PanelContext
  /** GET /admin/runtime: process CPU, cores, RSS and memory limit, Go heap, host. */
  runtime: ReturnType<typeof useRuntime>
  /** GET /stats/now: uptime (启动于 in its title) and the version. */
  now?: NowResponse
  nowPending: boolean
}

/**
 * B8 Runtime, 运行 (6 at L; 24 at M with 3 readout columns; 24 at S with 2):
 * CPU, memory, Go heap, uptime, host and version (R-MOD-41 to R-MOD-43).
 * Keeps data-dashboard-resources and data-dashboard-resources-panel.
 */
export default function RuntimePanel({ ctx, runtime, now, nowPending }: RuntimePanelProps) {
  const { t } = useTranslation()
  const figures = buildRuntimeFigures(runtime.data, now, { locale: ctx.locale, nowMs: ctx.nowMs })
  const failed = runtime.isError && !runtime.data && !now

  return (
    <Panel
      title={t('overview.runtimeTitle')}
      bodyClassName="rs-rt-body"
      data-dashboard-resources=""
      data-dashboard-resources-panel=""
    >
      {failed ? (
        <PanelError
          failure={{ permission: getApiError(runtime.error).status === 403, onRetry: () => { void runtime.refetch() } }}
          message={t('overview.resourcesUnavailable')}
        />
      ) : (
        <RuntimeReadouts
          figures={figures}
          runtimeReady={!runtime.isPending || runtime.data !== undefined}
          nowReady={!nowPending || now !== undefined}
        />
      )}
    </Panel>
  )
}
