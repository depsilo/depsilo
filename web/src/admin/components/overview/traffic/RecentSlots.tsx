import { useTranslation } from 'react-i18next'

import { ecosystemLabel } from '@/admin/operatorEcosystems'
import EcosystemIcon from '@/components/EcosystemIcon'
import StatusMark, { type StatusMarkKind } from '@/components/StatusMark'
import { isAdminEcosystem } from '@/lib/adminApi.types'
import type { RequestOutcome } from '@/lib/dashboardOverview'
import { recentSlots, type RecentRow } from '@/lib/overviewLive'

const MARK: Record<RequestOutcome, StatusMarkKind> = {
  hit: 'hit',
  miss: 'fetched',
  blocked: 'blocked',
  failed: 'failed',
  unknown: 'unknown',
}

function Request({ row, onOpen }: { row: RecentRow; onOpen: (id: number) => void }) {
  const { t } = useTranslation()
  const name = row.name ?? t('recentDownloads.unknownPackage')
  const eco = ecosystemLabel(row.ecosystem)
  const via = row.upstream ? `${row.upstream} · ${row.latency}` : row.latency
  const title = `${eco} ${name}${row.version ? `@${row.version}` : ''} · ${via}`
  return (
    <li className="live-slot">
      <button type="button" className="live-req" title={title} data-recent-request-id={row.id} data-outcome={row.outcome} onClick={() => onOpen(row.id)}>
        <span className="live-oc">
          <StatusMark kind={MARK[row.outcome]} />
          {t(`overview.outcomeShort.${row.outcome}`)}
          {row.statusCode !== null && <span className="live-code">{row.statusCode}</span>}
        </span>
        <span className="live-eco">
          {isAdminEcosystem(row.ecosystem) && <EcosystemIcon type={row.ecosystem} size={14} decorative />}
          <span className="sr-only">{eco}</span>
        </span>
        <span className="live-pkg">
          {name}
          {row.version && <span className="live-pkv">@{row.version}</span>}
        </span>
        <span className="live-via">
          {row.upstream && <><span className="live-via-up">{row.upstream}</span><span className="live-via-sep"> · </span></>}
          <span className="live-via-ms">{row.latency}</span>
        </span>
        <span className="live-sz">{row.size}</span>
        <time className="live-tm" dateTime={row.dateTime} title={row.dateTime}>{row.time}</time>
      </button>
    </li>
  )
}

/**
 * The request slots (spec §6 Live, R-MOD-16, R-MOD-17, R-IA-11): `slots`
 * 24px rows, blanks after the requests, so arrivals shift nothing. An empty
 * list puts its phrase in slot 1. Blanks draw no rule (a column of bare rules
 * reads as an unfilled table); after a short list the first blank says no
 * earlier request is recorded, which holds because the list asks for more
 * rows than it shows. A row opens the request's details.
 */
export default function RecentSlots({ rows, slots, onOpen }: { rows: readonly RecentRow[]; slots: number; onOpen: (id: number) => void }) {
  const { t } = useTranslation()
  // Times that carry a date (`12/12 11:46`) need the wider time column.
  const wide = rows.some(row => /[/\s]/.test(row.time))
  return (
    <ul className="live-reqs" data-wide-time={wide || undefined} data-slots={slots}>
      {recentSlots(rows, slots).map((row, index) => (row
        ? <Request key={row.id} row={row} onOpen={onOpen} />
        : (
          <li key={`blank-${index}`} className="live-slot live-blank" aria-hidden={(index !== rows.length) || undefined}>
            {index === 0 && rows.length === 0 && (
              <span className="live-empty" title={t('overview.recentEmptyHint')}>{t('overview.recentEmpty')}</span>
            )}
            {index > 0 && index === rows.length && (
              <span className="live-empty live-earlier">{t('overview.recentNoEarlier')}</span>
            )}
          </li>
        )))}
    </ul>
  )
}
