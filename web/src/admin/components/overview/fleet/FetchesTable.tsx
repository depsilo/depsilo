import { useTranslation } from 'react-i18next'

import RankBar from '@/admin/components/RankBar'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { PLACEHOLDER } from '@/lib/numberFormat'
import type { FetchRow } from '@/lib/overviewUpstreams'

import { useResolveText } from '../format'

/**
 * The Fetches by upstream compact table (R-MOD-27, R-MOD-28, R-MOD-31):
 * upstream with its ecosystem muted, 回源流量 then its rank bar in its own
 * cell (only with two or more rows), 回源请求, 回源耗时 ms (optional: drops
 * under a 400px table). The aggregate row is muted and has no bar.
 */
export default function FetchesTable({ rows }: { rows: readonly FetchRow[] }) {
  const { t } = useTranslation()
  const resolve = useResolveText()
  const bars = rows.some(row => row.rank !== null)
  const noLatency = t('overview.fetchLatencyNone')

  return (
    <div className="ov-fetches-tw">
      <Table density="compact" aria-label={t('overview.originByUpstreamTitle')}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t('overview.colUpstream')}</TableHead>
            <TableHead scope="col" numeric colSpan={bars ? 2 : 1}>{t('overview.colOriginBytes')}</TableHead>
            <TableHead scope="col" numeric>{t('overview.colOriginRequests')}</TableHead>
            <TableHead scope="col" numeric data-optional="">{t('overview.colMissLatency')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(row => (
            <TableRow
              key={row.key}
              data-aggregate={row.aggregate ? '' : undefined}
              data-upstream={row.name ? `${row.ecosystem}/${row.name}` : undefined}
            >
              <TableCell rowHeader className="ov-fetches-lead">
                {row.aggregate ? resolve(row.aggregate) : (
                  <span className="ov-fetches-name">
                    <span>{row.name}</span>
                    {row.ecosystem && <span className="ov-fetches-eco">{ecosystemLabel(row.ecosystem)}</span>}
                  </span>
                )}
              </TableCell>
              <TableCell numeric className="ov-fetches-bytes">{row.bytes}</TableCell>
              {bars && <TableCell className="ov-fetches-bar">{row.rank !== null && <RankBar ratio={row.rank} tone="fetched" />}</TableCell>}
              <TableCell numeric>{row.requests}</TableCell>
              <TableCell numeric data-optional="" data-empty={row.latency === PLACEHOLDER || undefined}>
                {row.latency === PLACEHOLDER ? (
                  <>
                    <span aria-hidden="true">{PLACEHOLDER}</span>
                    <span className="sr-only">{noLatency}</span>
                  </>
                ) : row.latency}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
