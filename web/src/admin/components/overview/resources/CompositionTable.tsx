import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { CompositionRow } from '@/lib/overviewBreakdowns'

import { useResolveText } from '../format'
import { EcoName } from '../lists/ListParts'

/** A neutral rank bar (R-MOD-33): `--viz-neutral` on the 6px track. Decorative. */
function NeutralRank({ ratio }: { ratio: number }) {
  const clip = `rs-rank-${useId().replace(/[^\w-]/g, '')}`
  const share = Math.min(1, Math.max(0, ratio))
  return (
    <svg className="rs-rank" width="100%" height="6" aria-hidden="true" focusable="false">
      <clipPath id={clip}><rect width="100%" height="6" rx="3" /></clipPath>
      <g clipPath={`url(#${clip})`}>
        <rect className="rs-rank-track" width="100%" height="6" />
        {share > 0 && <rect className="rs-rank-fill" width={`${(share * 100).toFixed(3)}%`} height="6" />}
      </g>
    </svg>
  )
}

/**
 * 缓存构成 (R-MOD-33): type, used (primary) then a neutral rank bar in its
 * own cell, objects; at most 7 rows with the 其余 N 类 aggregate (muted, no
 * bar); one row draws no bar.
 */
export default function CompositionTable({ rows }: { rows: readonly CompositionRow[] }) {
  const { t } = useTranslation()
  const resolve = useResolveText()
  const bars = rows.some(row => row.rank !== null)

  return (
    <div className="ls-tw">
      <Table density="compact" aria-label={t('overview.colComposition')} className="ls-table" data-cache-composition="">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t('overview.colComposition')}</TableHead>
            <TableHead scope="col" numeric colSpan={bars ? 2 : 1}>{t('overview.colUsed')}</TableHead>
            <TableHead scope="col" numeric>{t('overview.colObjects')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(row => (
            <TableRow key={row.key} data-aggregate={row.aggregate ? '' : undefined} data-ecosystem={row.type ?? undefined}>
              <TableCell rowHeader className="ls-lead">
                {row.aggregate ? <span className="ls-name"><span>{resolve(row.aggregate)}</span></span> : <EcoName id={row.type ?? ''} />}
              </TableCell>
              <TableCell numeric className="ls-primary">{row.used}</TableCell>
              {bars && <TableCell className="ls-bar">{row.rank !== null && <NeutralRank ratio={row.rank} />}</TableCell>}
              <TableCell numeric>{row.objects}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
