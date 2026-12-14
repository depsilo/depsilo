import type { StatusMarkKind } from '@/components/StatusMark'

/** Every decision the events list can filter by, in the filter's order. */
export const QUARANTINE_ACTIONS = [
  'blocked', 'malware_blocked', 'tamper_detected', 'integrity_mismatch', 'served_eligible', 'bypassed',
  'malware_bypassed', 'warned', 'malware_warned', 'approved', 'approval_revoked', 'override_created', 'override_revoked',
] as const

export const QUARANTINE_PAGE_SIZE = 20

/**
 * The mark of a decision (spec §6 status marks): a request held back is the
 * blocked square, evidence of tampering the danger square, a warning or an
 * exemption the warning triangle, an allowed request the filled circle, a
 * revocation the hollow ring. The word beside it names the decision.
 */
export function actionMark(action: string): StatusMarkKind {
  switch (action) {
    case 'blocked':
    case 'malware_blocked':
      return 'blocked'
    case 'tamper_detected':
    case 'integrity_mismatch':
      return 'down'
    case 'served_eligible':
    case 'malware_bypassed':
    case 'warned':
    case 'malware_warned':
    case 'override_created':
      return 'slow'
    case 'bypassed':
    case 'approved':
      return 'ok'
    default:
      return 'standby'
  }
}

/** "23h 59m" style countdown of an override's remaining time. */
export function formatRemaining(ms: number): string {
  const totalMin = Math.max(0, Math.floor(ms / 60_000))
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}

/** The page number in a search parameter: a positive safe integer, else 1. */
export function pageNumber(value: string | null): number {
  return Math.max(1, Number.isSafeInteger(Number(value)) ? Number(value) : 1)
}

export type QuarantineView = 'events' | 'approvals' | 'blocklist'

export function quarantineView(tab: string | null): QuarantineView {
  return tab === 'approvals' || tab === 'blocklist' ? tab : 'events'
}
