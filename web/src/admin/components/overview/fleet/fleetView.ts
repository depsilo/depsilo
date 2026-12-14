// Pure view facts of the fleet panel (B6 Upstream health). Tones mirror the
// B2 Upstream items: the same `upstreamIssues`, the same tone rule
// (upstreamIssueTone + usableSiblingCount, R-ENC-29), so a tinted row and its
// B2 item always agree and a healthy page draws no warning or danger.

import type { StatusMarkKind } from '@/components/StatusMark'
import type { ServiceStatusModel } from '@/lib/dashboardOverview'
import type { FleetMark, FleetRow } from '@/lib/overviewUpstreams'
import { upstreamIssueTone, usableSiblingCount, type AlertTone } from '@/lib/overviewThresholds'

import { balanceColumns } from '../balance'

/** Beyond 6 members a row shows 5 marks and `+n` (spec §12.1 owner 6). */
export const FLEET_MARK_LIMIT = 6
export const FLEET_MARKS_SHOWN = 5

/** Member key → the tone of its B2 item; members without an item are absent. */
export function fleetIssueTones(status: Pick<ServiceStatusModel, 'upstreams' | 'upstreamIssues'>): Map<string, AlertTone> {
  const tones = new Map<string, AlertTone>()
  for (const issue of status.upstreamIssues) {
    const down = issue.checks.includes('unavailable')
    tones.set(issue.key, upstreamIssueTone(down, usableSiblingCount(issue, status.upstreams)))
  }
  return tones
}

/** The row tint: danger when any member's item is danger, else warning when any is warning. */
export function fleetRowTone(row: Pick<FleetRow, 'marks'>, tones: ReadonlyMap<string, AlertTone>): AlertTone | null {
  let tone: AlertTone | null = null
  for (const mark of row.marks) {
    const own = tones.get(mark.key)
    if (own === 'danger') return 'danger'
    if (own === 'warning') tone = 'warning'
  }
  return tone
}

/**
 * The StatusMark of a member (R-MOD-23): an unavailable member whose B2 item
 * is a warning (a usable sibling can take over) is a warning square.
 */
export function fleetMarkKind(mark: Pick<FleetMark, 'key' | 'state'>, tones: ReadonlyMap<string, AlertTone>): StatusMarkKind {
  switch (mark.state) {
    case 'healthy': return 'ok'
    case 'slow': return 'slow'
    case 'unavailable': return tones.get(mark.key) === 'warning' ? 'down-warning' : 'down'
    case 'standby': return 'standby'
    default: return 'standby-down'
  }
}

/** The marks a row draws and how many fold into `+n`. */
export function visibleMarks<T>(marks: readonly T[]): { shown: T[]; more: number } {
  if (marks.length <= FLEET_MARK_LIMIT) return { shown: [...marks], more: 0 }
  return { shown: marks.slice(0, FLEET_MARKS_SHOWN), more: marks.length - FLEET_MARKS_SHOWN }
}

/** Rows split column-major into balanced columns (13 in 3 → 5/4/4); empty columns are dropped. */
export function fleetColumnsOf<T>(rows: readonly T[], columns: number): T[][] {
  const sizes = balanceColumns(rows.length, Math.max(1, columns))
  const out: T[][] = []
  let start = 0
  for (const size of sizes) {
    if (size > 0) out.push(rows.slice(start, start + size))
    start += size
  }
  return out
}
