import { useMemo } from 'react'

import type { DashboardResponse, RuntimeResponse } from '@/lib/adminApi.types'
import type { ServiceProblem } from '@/lib/dashboardOverview'
import { buildKpiBand, type KpiTile } from '@/lib/overviewKpis'

import type { NumberLocale } from '../format'

interface KpiTilesInput {
  overview?: DashboardResponse
  runtime?: RuntimeResponse
  problems: readonly ServiceProblem[]
  locale: NumberLocale
}

/** The eight tiles in R-KPI order, built once per payload by the foundation model. */
export function useKpiTiles({ overview, runtime, problems, locale }: KpiTilesInput): KpiTile[] {
  return useMemo(
    () => buildKpiBand({ overview, runtime, problems, locale }),
    [overview, runtime, problems, locale],
  )
}
