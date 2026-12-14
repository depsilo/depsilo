import { ecosystemLabel } from '@/admin/operatorEcosystems'
import type { SecurityDashboard } from '@/lib/adminApi.types'
import type { ProtectionRow } from '@/lib/overviewResources'
import type { TextRef } from '@/lib/textRef'

/**
 * What leads the Security panel (spec §6 "Security (B8)", §12.1 owner 3):
 * findings (lead, severity bar, last scan row); `not-scanned` before the first
 * scan has finished, even while it runs, so the page never claims "no
 * vulnerabilities" without a scan; `clean` after a finished scan found none.
 */
export type SecurityBodyKind = 'findings' | 'not-scanned' | 'clean'

export function securityBodyKind(security: Pick<SecurityDashboard, 'total_vulnerabilities' | 'last_scan_at'>): SecurityBodyKind {
  if (security.total_vulnerabilities > 0) return 'findings'
  return security.last_scan_at ? 'clean' : 'not-scanned'
}

/** Ecosystem labels joined the way each language lists names (npm、PyPI / npm, PyPI). */
export function joinEcosystems(ids: readonly string[], locale: string): string {
  return ids.map(ecosystemLabel).join(locale.startsWith('zh') ? '、' : ', ')
}

/** The pieces of a protection row's right-hand text: the claim (ink-2) and a warning note. */
export interface ProtectionText {
  /** Mode and coverage; null when the note replaces it (update failed, list missing). */
  claim: TextRef | null
  note: TextRef | null
}

/**
 * R-MOD-40: an error says 更新失败 · npm、PyPI and a missing list names the
 * ecosystems on its own (both state the consequence); stale data keeps the
 * mode in front of 数据过期，沿用上次数据, so the note never stands lighter than
 * the claim it qualifies.
 */
export function protectionText(row: ProtectionRow, noteKey: string | null, locale: string): ProtectionText {
  if (!row.issue || !noteKey) return { claim: row.coverage, note: null }
  const note: TextRef = { key: noteKey, params: { ecosystems: joinEcosystems(row.issue.ecosystems, locale) } }
  if (row.issue.issue !== 'stale') return { claim: null, note }
  const mode = row.coverage.params?.mode
  return { claim: mode && typeof mode === 'object' ? mode : null, note }
}

/**
 * Splits a translated sentence around its placeholders, so the view can set
 * a count in bold without building the sentence itself: `parts` alternates
 * text and slot names in reading order.
 */
export function splitSentence(
  translate: (params: Record<string, string>) => string,
  slots: readonly string[],
): { text: string; slot: string | null }[] {
  const marks = Object.fromEntries(slots.map((slot, index) => [slot, `\u0000${index}\u0000`]))
  const sentence = translate(marks)
  return sentence.split('\u0000').map((piece, index) => (
    index % 2 === 1 ? { text: '', slot: slots[Number(piece)] ?? null } : { text: piece, slot: null }
  )).filter(part => part.slot !== null || part.text !== '')
}
