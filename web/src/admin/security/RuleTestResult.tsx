import { useTranslation } from 'react-i18next'

import { KeyValueList, type KeyValueItem } from '@/admin/components/KeyValueList'
import { Notice } from '@/admin/components/Notice'
import StatusMark from '@/components/StatusMark'
import { Badge } from '@/components/ui/badge'
import type { RuleTestResponse } from '@/lib/adminApi.types'

import { candidateAction, matchLevelLabel, PRECEDENCE_TRANSLATION_KEYS, ruleSelector, specificityParts } from './rulesView'

/**
 * A rule test's answer: the decision as a tone notice (allow ok, deny
 * danger), the winning rule and the reasons as label/value pairs, the
 * policy snapshot caveat, then every candidate rule with its match levels.
 */
export default function RuleTestResult({ result }: { result: RuleTestResponse }) {
  const { t } = useTranslation()
  const hasCandidateData = Array.isArray(result.candidates)
  const candidates = hasCandidateData ? result.candidates ?? [] : []
  const winner = result.winning_rule ?? result.matched_rule ?? result.winner?.rule
  const winnerID = winner?.id
  // `reason` is the stable business/audit explanation; early builds used
  // `winner_reason` for a ranking explanation, kept only as a fallback.
  const winnerReason = result.reason || winner?.reason || result.winner_reason
  const displayReason = result.reason === 'no matching rule; default allow' || result.reason === 'policy load fallback denied request' ? '' : result.reason
  const precedenceReason = result.precedence_reason ? t(PRECEDENCE_TRANSLATION_KEYS[result.precedence_reason] ?? result.precedence_reason) : ''
  const usingStaleSnapshot = result.policy_status?.using_stale_snapshot === true
  const degradedPolicy = result.policy_status?.degraded === true || result.policy_status?.status === 'degraded' || result.policy_status?.status === 'unavailable'

  const facts: KeyValueItem[] = []
  if (winner) facts.push({ label: t('rules.winningRule'), value: <span data-rule-test-winner-selector><span className="font-mono text-[12px] text-foreground-2">{ruleSelector(winner)}</span> → {winner.action === 'allow' ? t('rules.allow') : t('rules.deny')}</span> })
  const reason = winner ? winnerReason : displayReason
  if (reason) facts.push({ label: t('rules.decisionReason'), value: reason, rowProps: { 'data-rule-test-reason': '' } })
  if (precedenceReason) facts.push({ label: t('rules.precedenceReason'), value: precedenceReason, rowProps: { 'data-rule-test-precedence': '' } })

  return (
    <div className="space-y-3" data-rule-test-result role="status" aria-live="polite">
      <Notice tone={result.allowed ? 'ok' : 'danger'} role="none" data-rule-test-decision={result.allowed ? 'allow' : 'deny'} title={result.allowed ? t('rules.resultAllowed') : t('rules.resultDenied')}>
        {!winner && <p data-rule-test-no-match>{result.allowed ? t('rules.noMatch') : t('rules.noMatchDenied')}</p>}
      </Notice>
      {facts.length > 0 && (
        <div data-rule-test-winner={winner ? '' : undefined}>
          <KeyValueList layout="pairs" labelWidth="narrow" items={facts} />
        </div>
      )}
      {(usingStaleSnapshot || degradedPolicy) && (
        <Notice tone="warning" title={t('rules.policySnapshotNotice')}>
          {usingStaleSnapshot && result.policy_status?.snapshot_age_seconds
            ? t('rules.policySnapshotAge', { seconds: Math.round(result.policy_status.snapshot_age_seconds) })
            : usingStaleSnapshot ? t('rules.policySnapshotUsingStale') : t('rules.policySnapshotDegraded')}
        </Notice>
      )}
      {!hasCandidateData ? null : candidates.length > 0 ? (
        <section aria-label={t('rules.candidateRules')} data-rule-test-candidates className="space-y-1">
          <h3 className="flex items-center gap-2 text-[12px] leading-[18px] font-medium text-muted-foreground">
            {t('rules.candidateRules')}
            <Badge variant="neutral" className="tabular-nums">{candidates.length}</Badge>
          </h3>
          <ol className="admin-rows">
            {candidates.map((candidate, index) => {
              const levels = candidate.match_levels
              const selected = candidate.selected === true || (winnerID !== undefined && candidate.rule.id === winnerID)
              const action = candidateAction(candidate)
              const specificity = specificityParts(candidate.specificity).join(' · ')
              return (
                <li key={`${candidate.rule.id}-${index}`} data-rule-test-candidate data-selected={selected ? 'true' : 'false'} className={`space-y-1 px-2! ${selected ? 'rounded-[var(--ui-radius-md)] bg-[var(--brand-soft)] shadow-[inset_0_0_0_1px_var(--brand-border)]!' : ''}`}>
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 font-mono text-[12px] leading-[18px] break-all text-foreground">{ruleSelector(candidate.rule)}</span>
                    <span className="flex shrink-0 flex-wrap items-center gap-2 text-[12px] leading-[18px]">
                      <span className="inline-flex items-center gap-1.5"><StatusMark kind={action === 'allow' ? 'ok' : 'blocked'} />{action === 'allow' ? t('rules.allow') : t('rules.deny')}</span>
                      {selected && <Badge variant="success">{t('rules.selected')}</Badge>}
                      {candidate.matched === false && <Badge variant="neutral">{t('rules.notMatched')}</Badge>}
                    </span>
                  </div>
                  <div className="grid min-w-0 grid-cols-1 gap-x-3 text-[12px] leading-[18px] text-muted-foreground sm:grid-cols-3" data-rule-test-levels>
                    <span className="min-w-0 break-words">{t('rules.levelEcosystem')}: <span className="text-foreground-2">{matchLevelLabel(t, 'ecosystem', levels?.ecosystem)}</span></span>
                    <span className="min-w-0 break-words">{t('rules.levelPackage')}: <span className="text-foreground-2">{matchLevelLabel(t, 'package', levels?.package)}</span></span>
                    <span className="min-w-0 break-words">{t('rules.levelVersion')}: <span className="text-foreground-2">{matchLevelLabel(t, 'version', levels?.version)}</span></span>
                  </div>
                  {specificity && (
                    <details className="text-[12px] leading-[18px] text-muted-foreground">
                      <summary className="stripe-focus-ring cursor-pointer">{t('rules.rankingDetails')}</summary>
                      <p className="mt-1 break-words" data-rule-test-specificity>{t('rules.specificity')}: <span className="tabular-nums text-foreground-2">{specificity}</span></p>
                    </details>
                  )}
                </li>
              )
            })}
          </ol>
        </section>
      ) : (
        <p className="text-[12px] leading-[18px] text-muted-foreground" data-rule-test-candidates-empty>{t('rules.noCandidates')}</p>
      )}
    </div>
  )
}
