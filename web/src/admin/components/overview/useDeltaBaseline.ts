import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import type { DashboardRange, DashboardResponse, RuntimeResponse } from '@/lib/adminApi.types'
import type { ServiceProblem } from '@/lib/dashboardOverview'
import { buildKpiBand, previousRangeKey } from '@/lib/overviewKpis'

import type { NumberLocale } from './format'

/**
 * The delta baseline (箭头对比前 24 小时), shown only when at least one KPI
 * tile has a delta (spec §6 "Context line", §12.2 graft from c).
 */
export function useDeltaBaseline(args: {
  overview?: DashboardResponse
  runtime?: RuntimeResponse
  problems: readonly ServiceProblem[]
  locale: NumberLocale
  enabled: boolean
}): string | null {
  const { t } = useTranslation()
  const { overview, runtime, problems, locale, enabled } = args
  const range: DashboardRange | undefined = overview?.range?.key
  const hasDelta = useMemo(
    () => enabled && Boolean(overview) && buildKpiBand({ overview, runtime, problems, locale }).some(tile => tile.delta !== null),
    [enabled, overview, runtime, problems, locale],
  )
  if (!hasDelta || !range || range === 'all') return null
  return t('overview.deltaBaseline', { range: t(previousRangeKey(range)) })
}
