import type { ReactNode, Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Popover, PopoverClose, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { getAdminRouteHref } from '@/admin/routes'
import type { DashboardResponse } from '@/lib/adminApi.types'
import type { KpiTile } from '@/lib/overviewKpis'

import { useResolveText } from '../format'
import { KpiDefinition } from './KpiDefinition'

/** The accessible suffix of each label button (查看命中率口径); `served` is new with the redesign. */
const INFO_LABELS: Record<KpiTile['id'], string> = {
  cache: 'overview.savedBytesInfoLabel',
  'hit-rate': 'overview.hitRateInfoLabel',
  served: 'overview.servedInfoLabel',
  origin: 'overview.originTotalInfoLabel',
  latency: 'overview.responseInfoLabel',
  'time-saved': 'overview.timeSavedInfoLabel',
  errors: 'overview.errorsInfoLabel',
  'cache-usage': 'overview.cacheInfoLabel',
}

/** Popover titles keep the long names where the tile label is short (spec §10: en `Saved`, `Upstream`). */
const TITLES: Partial<Record<KpiTile['id'], string>> = {
  cache: 'overview.savedTitle',
  origin: 'overview.originTrafficTitle',
}

const LINK_LABELS = {
  accessLogs: 'overview.kpiLinkLogs',
  upstreams: 'overview.kpiLinkUpstreams',
  cache: 'overview.kpiLinkCache',
} as const

interface KpiHelpProps {
  tile: KpiTile
  label: string
  overview?: DashboardResponse
  /** The tone glyph before the label (tiles 7 and 8 in trouble). */
  glyph?: ReactNode
  labelRef?: Ref<HTMLButtonElement>
}

/**
 * The tile label as the definition trigger (R-KPI-7): a button with a dotted
 * underline (40px target on touch) opening the metric's definition, the delta
 * sentence and its baseline, and at most one link. Tiles are not links.
 */
export function KpiHelp({ tile, label, overview, glyph, labelRef }: KpiHelpProps) {
  const { t } = useTranslation()
  const resolve = useResolveText()
  const title = t(TITLES[tile.id] ?? tile.labelKey)
  const link = tile.link
  const linkLabel = link ? (link.search === '?result=miss' ? 'overview.kpiLinkMisses' : LINK_LABELS[link.route]) : null
  return (
    <Popover>
      <PopoverTrigger
        ref={labelRef}
        className="kpi-label"
        aria-label={`${label} · ${t(INFO_LABELS[tile.id])}`}
      >
        {glyph}
        <span>{label}</span>
      </PopoverTrigger>
      <PopoverContent data-dashboard-metric-help align="start" className="kpi-help">
        <PopoverHeader>
          <PopoverTitle>{title}</PopoverTitle>
          <PopoverClose aria-label={t('common.close')} render={<Button variant="ghost" size="icon-sm" className="-mt-1 -mr-1 text-muted-foreground" />}>
            <Icon name="close" size="sm" />
          </PopoverClose>
        </PopoverHeader>
        <div className="kpi-help-body">
          <KpiDefinition id={tile.id} overview={overview} />
          {tile.delta && <p className="kpi-help-delta">{resolve(tile.delta.sentence)}</p>}
          {tile.intent !== 'snapshot' && <p className="kpi-help-basis">{t('overview.deltaBasisHelp')}</p>}
          {link && linkLabel && (
            <Link className="ov-link kpi-help-link" to={`${getAdminRouteHref(link.route)}${link.search ?? ''}`}>
              {t(linkLabel)}
              <Icon name="chevron_right" size="sm" />
            </Link>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
