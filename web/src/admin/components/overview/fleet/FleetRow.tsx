import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { getAdminRouteHref } from '@/admin/routes'
import EcosystemIcon from '@/components/EcosystemIcon'
import StatusMark from '@/components/StatusMark'
import { isAdminEcosystem } from '@/lib/adminApi.types'
import { PLACEHOLDER } from '@/lib/numberFormat'
import type { AlertTone } from '@/lib/overviewThresholds'
import type { FleetRow as FleetRowModel } from '@/lib/overviewUpstreams'

import { useResolveText } from '../format'
import { fleetMarkKind, fleetRowTone, visibleMarks } from './fleetView'

/**
 * One 24px fleet row (R-MOD-22 to R-MOD-25): logo, ecosystem, the in-use
 * Upstream's name (drops out whole when it does not fit), one mark per member
 * in selection order (5 and `+n` beyond 6), the probe number. The row is a
 * link to the Upstreams page filtered to its ecosystem, so keyboard and touch
 * reach the members there; its name is the visually hidden summary, which
 * names every member that is down, slow or an unreachable standby (the
 * per-member `title` is the pointer's shortcut, not the only carrier).
 */
export default function FleetRow({ row, tones }: { row: FleetRowModel; tones: ReadonlyMap<string, AlertTone> }) {
  const { t } = useTranslation()
  const resolve = useResolveText()
  const label = ecosystemLabel(row.ecosystem)
  const tone = fleetRowTone(row, tones)
  const { shown, more } = visibleMarks(row.marks)
  const title = row.marks.map(mark => mark.line.map(resolve).join(' · ')).join('\n')
  const unknown = row.probe === PLACEHOLDER
  const summary = t('overview.fleetSummary', {
    ecosystem: label,
    inUse: row.counts.healthy,
    unavailable: row.counts.unavailable,
    slow: row.counts.slow,
    standby: row.counts.standby,
  })
  const primary = row.primaryName && !unknown
    ? t('overview.fleetSummaryPrimary', { name: row.primaryName, ms: row.probe })
    : t('overview.fleetSummaryNoPrimary')
  const issues = row.marks
    .filter(mark => mark.state !== 'healthy' && mark.state !== 'standby')
    .map(mark => mark.line.slice(0, 2).map(resolve).join(' '))
  const spoken = [summary, primary, ...issues].join('; ')
  const href = `${getAdminRouteHref('upstreams')}?${new URLSearchParams({ ecosystem: row.ecosystem }).toString()}`

  return (
    <li className="ov-frow-li">
      <Link to={href} className="ov-frow" data-tone={tone ?? undefined} data-ecosystem={row.ecosystem} title={title}>
        {isAdminEcosystem(row.ecosystem) && <EcosystemIcon type={row.ecosystem} size={14} decorative />}
        <span className="ov-frow-name" aria-hidden="true">{label}</span>
        <span className="ov-frow-up" aria-hidden="true">{row.primaryName && <span>{row.primaryName}</span>}</span>
        <span className="ov-frow-marks" aria-hidden="true">
          {shown.map(mark => <StatusMark key={mark.key} kind={fleetMarkKind(mark, tones)} />)}
          {more > 0 && <span className="ov-frow-more">+{more}</span>}
        </span>
        <span className="ov-frow-ms" data-slow={row.probeSlow || undefined} data-empty={unknown || undefined} aria-hidden="true">
          {row.probe}
        </span>
        <span className="sr-only">{spoken}</span>
      </Link>
    </li>
  )
}
