import { useTranslation } from 'react-i18next'

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { PLACEHOLDER } from '@/lib/numberFormat'
import type { EcosystemRow } from '@/lib/overviewBreakdowns'

import { useResolveText } from '../format'
import { EcoName, Figure } from './ListParts'
import SplitRankBar from './SplitRankBar'

/**
 * Ecosystems as a compact table (R-MOD-30 to R-MOD-32): ecosystem, requests,
 * downloaded then the split rank bar, from-cache share, then hit and fetched
 * latency as two cells under one `命中 / 回源 ms` head (optional: they drop
 * under a 400px table and at S). The aggregate row is muted, with no bar and
 * no latency.
 */
export default function EcosystemsTable({ rows, bars }: { rows: readonly EcosystemRow[]; bars: boolean }) {
  const { t } = useTranslation()
  const resolve = useResolveText()
  const noSamples = t('overview.noSamples')

  return (
    <div className="ls-tw" data-many-columns="">
      <Table density="compact" aria-label={t('overview.ecosystemsTitle')} className="ls-table">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t('overview.colEcosystem')}</TableHead>
            <TableHead scope="col" numeric>{t('overview.colRequests')}</TableHead>
            <TableHead scope="col" numeric colSpan={bars ? 2 : 1}>{t('overview.colDownloaded')}</TableHead>
            <TableHead scope="col" numeric>{t('overview.colCacheShare')}</TableHead>
            <TableHead scope="col" numeric colSpan={2} data-optional="" className="ls-opt">{t('overview.colHitMissLatency')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(row => (
            <TableRow
              key={row.key}
              data-aggregate={row.aggregate ? '' : undefined}
              data-ecosystem={row.ecosystem ?? undefined}
            >
              <TableCell rowHeader className="ls-lead">
                {row.aggregate ? <span className="ls-name"><span>{resolve(row.aggregate)}</span></span> : <EcoName id={row.ecosystem ?? ''} />}
              </TableCell>
              <TableCell numeric>{row.requests}</TableCell>
              <TableCell numeric className="ls-primary">{row.downloaded}</TableCell>
              {bars && <TableCell className="ls-bar">{row.bar && <SplitRankBar bar={row.bar} />}</TableCell>}
              <TableCell numeric><Figure value={row.share} reason={noSamples} /></TableCell>
              {row.aggregate ? (
                <TableCell colSpan={2} data-optional="" className="ls-opt" />
              ) : (
                <>
                  <TableCell numeric data-optional="" className="ls-opt ls-lat" data-empty={row.hitLatency === PLACEHOLDER || undefined}>
                    <Figure value={row.hitLatency} reason={noSamples} />
                  </TableCell>
                  <TableCell numeric data-optional="" className="ls-opt ls-lat ls-lat-fetched" data-empty={row.fetchedLatency === PLACEHOLDER || undefined}>
                    <Figure value={row.fetchedLatency} reason={noSamples} />
                  </TableCell>
                </>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
