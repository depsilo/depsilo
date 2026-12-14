import type { TFunction } from 'i18next'

import { columnReadout } from '@/lib/overviewChart'
import type { ActivityBucket } from '@/lib/overviewCockpit'

export interface ReadoutLine {
  kind: 'span' | 'total' | 'hit' | 'fetched' | 'failed' | 'progress'
  text: string
}

/**
 * R-MOD-11, R-CHART-11: one column's readout, in the order the tooltip, the
 * keyboard announcement and the table view share: span, total, hits with their
 * share, fetched, failures with their share (only above zero), 进行中.
 */
export function readoutLines(args: {
  bucket: ActivityBucket
  span: string
  nowSeconds: number
  locale: string
  t: TFunction
}): ReadoutLine[] {
  const { t } = args
  const readout = columnReadout(args.bucket, args.nowSeconds, args.locale)
  const lines: ReadoutLine[] = [
    { kind: 'span', text: args.span },
    { kind: 'total', text: t('overview.servedRequests', { count: readout.count, value: readout.total }) },
    { kind: 'hit', text: `${t('overview.seriesHit')} ${readout.hits} · ${readout.hitShare}` },
    { kind: 'fetched', text: `${t('overview.seriesMiss')} ${readout.fetched}` },
  ]
  if (readout.failed) {
    lines.push({ kind: 'failed', text: `${t('overview.outcomeShort.failed')} ${readout.failed.value} · ${readout.failed.share}` })
  }
  if (readout.unfinished) lines.push({ kind: 'progress', text: t('overview.activityInProgress') })
  return lines
}
