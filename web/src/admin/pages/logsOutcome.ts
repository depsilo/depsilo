import type { StatusMarkKind } from '@/components/StatusMark'
import { requestOutcome, type RequestOutcome } from '@/lib/dashboardOverview'

// Pure outcome rules of the logs workspace (access logs, metadata refresh
// records, audit log): which mark and word a result carries, so a result
// reads the same way on each list (spec §6 Logs list page, the Overview's
// Live outcome marks). The components live in logsWorkspace.tsx and
// components/MarkWord.tsx.

export interface Outcome {
  kind: StatusMarkKind
  /** i18n key of the word that goes with the mark. */
  word: string
}

/** The Overview's marks for a request outcome (RecentSlots), so both lists agree. */
const REQUEST_MARK: Record<RequestOutcome, StatusMarkKind> = {
  hit: 'hit',
  miss: 'fetched',
  blocked: 'blocked',
  failed: 'failed',
  unknown: 'unknown',
}

/**
 * An access log's outcome, decided as the Overview's recent requests decide
 * it (requestOutcome): the HTTP status first (403/451 blocked, any other 4xx
 * or 5xx failed), then the stored cache result (hit, fetched, unknown).
 */
export function accessOutcome(row: { cache_result?: string; status_code?: number }): Outcome {
  const outcome = requestOutcome(row)
  return { kind: REQUEST_MARK[outcome], word: `overview.outcomeShort.${outcome}` }
}

/** An audit row's outcome: a management success, an error, or a policy block. */
export function auditOutcome(result: string): Outcome | null {
  if (result === 'success') return { kind: 'ok', word: 'audit.success' }
  if (result === 'error') return { kind: 'failed', word: 'audit.error' }
  if (result === 'blocked') return { kind: 'blocked', word: 'quarantine.action.blocked' }
  return null
}

/** A metadata refresh: new metadata, unchanged (still valid), or a failed check. */
export function updateOutcome(result: string): StatusMarkKind {
  if (result === 'updated') return 'ok'
  if (result === 'error') return 'failed'
  return 'standby'
}

/**
 * The mark an HTTP status carries in a list (spec §6): none below 400, the
 * blocked square for a policy refusal (403, 451), the failed diamond for any
 * other client or server error.
 */
export function httpStatusMark(code: number): 'blocked' | 'failed' | null {
  if (!Number.isFinite(code) || code < 400) return null
  return code === 403 || code === 451 ? 'blocked' : 'failed'
}

/** A request or check at or over a second reads in the warning text colour. */
export function isSlow(ms: number): boolean {
  return Number.isFinite(ms) && ms >= 1000
}
