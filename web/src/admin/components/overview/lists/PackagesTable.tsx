import { useTranslation } from 'react-i18next'

import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { PackageRow } from '@/lib/overviewBreakdowns'

import { EcoIcon, Figure } from './ListParts'
import SplitRankBar from './SplitRankBar'

/**
 * Top packages as a compact table (R-MOD-19 to R-MOD-21): package with a 14px
 * ecosystem icon (the ecosystem in `title` and screen-reader text), requests
 * (optional), downloaded then the split rank bar in its own cell, from-cache
 * share. Server order, 8 rows, no aggregate; one row draws no bar.
 */
export default function PackagesTable({ rows }: { rows: readonly PackageRow[] }) {
  const { t } = useTranslation()
  const bars = rows.some(row => row.bar !== null)
  const noShare = t('overview.noSamples')

  return (
    <div className="ls-tw">
      <Table density="compact" aria-label={t('overview.topPackagesTitle')} className="ls-table">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t('overview.colPackageName')}</TableHead>
            <TableHead scope="col" numeric data-optional="">{t('overview.colRequests')}</TableHead>
            <TableHead scope="col" numeric colSpan={bars ? 2 : 1}>{t('overview.colDownloaded')}</TableHead>
            <TableHead scope="col" numeric>{t('overview.colCacheShare')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(row => {
            const eco = ecosystemLabel(row.ecosystem)
            return (
              <TableRow key={row.key} data-package={row.key}>
                <TableCell rowHeader className="ls-lead">
                  <span className="ls-name" title={`${row.name} · ${eco}`}>
                    <EcoIcon id={row.ecosystem} />
                    <span>{row.name}<span className="sr-only"> · {eco}</span></span>
                  </span>
                </TableCell>
                <TableCell numeric data-optional="">{row.requests}</TableCell>
                <TableCell numeric className="ls-primary">{row.downloaded}</TableCell>
                {bars && <TableCell className="ls-bar">{row.bar && <SplitRankBar bar={row.bar} />}</TableCell>}
                <TableCell numeric><Figure value={row.share} reason={noShare} /></TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
