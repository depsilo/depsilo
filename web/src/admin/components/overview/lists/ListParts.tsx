import { useTranslation } from 'react-i18next'

import { ecosystemLabel } from '@/admin/operatorEcosystems'
import EcosystemIcon from '@/components/EcosystemIcon'
import { Skeleton } from '@/components/ui/skeleton'
import { isAdminEcosystem } from '@/lib/adminApi.types'
import { PLACEHOLDER } from '@/lib/numberFormat'

/** The 缓存 / 回源 legend of a split-bar table, shown only while bars draw (R-MOD-32). */
export function ListLegend() {
  const { t } = useTranslation()
  return (
    <span className="ls-legend">
      <span><i className="ls-swatch" data-role="hit" aria-hidden="true" />{t('overview.legendCache')}</span>
      <span><i className="ls-swatch" data-role="fetched" aria-hidden="true" />{t('overview.legendUpstream')}</span>
    </span>
  )
}

/** 14px ecosystem icon (decorative: the label or `title` names it) and the label. */
export function EcoIcon({ id }: { id: string }) {
  if (!isAdminEcosystem(id)) return <span className="ls-eco-blank" aria-hidden="true" />
  return <EcosystemIcon type={id} size={14} decorative className="ls-eco-icon" />
}

/** The ecosystem lead cell: icon, then the product name. */
export function EcoName({ id }: { id: string }) {
  return (
    <span className="ls-name">
      <EcoIcon id={id} />
      <span>{ecosystemLabel(id)}</span>
    </span>
  )
}

/** A figure cell's text; PLACEHOLDER renders as a muted dash with a spoken reason (R-ENC-17). */
export function Figure({ value, reason }: { value: string; reason: string }) {
  if (value !== PLACEHOLDER) return <>{value}</>
  return (
    <>
      <span aria-hidden="true">{PLACEHOLDER}</span>
      <span className="sr-only">{reason}</span>
    </>
  )
}

/** Skeleton of a compact table at its loaded geometry: the ruled head and `rows` rows. */
export function ListSkeleton({ rows }: { rows: number }) {
  return (
    <div className="ls-skeleton" data-query-state="loading" aria-hidden="true">
      <div className="ls-skeleton-head" />
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="ls-skeleton-row"><Skeleton className="ls-skeleton-bar" /></div>
      ))}
    </div>
  )
}
