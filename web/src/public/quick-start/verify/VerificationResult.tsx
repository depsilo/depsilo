import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import StatusMark from '@/components/StatusMark'
import { onboardingOutcomeKind, type OnboardingSession } from '@/lib/onboarding'

import type { VerifyOutcome } from './verifyOutcome'

interface VerificationResultProps {
  outcome: VerifyOutcome
  session: OnboardingSession | null | undefined
  /** Notes under the evidence (partial delivery, scope, next step, save error). */
  notes: ReactNode
  /** Restart, retry, access logs, mark done or skip, Overview. */
  actions: ReactNode
}

/**
 * 验证结果: the live result of the first request with its mark, three
 * evidence steps marked done or pending (with words for assistive
 * technology), the request it saw, notes, and the actions, in one framed
 * box at the end of the step.
 */
export default function VerificationResult({ outcome, session, notes, actions }: VerificationResultProps) {
  const { t, i18n } = useTranslation()
  const { event, success } = outcome
  return (
    <section className="qs-verify-result" data-tone={outcome.tone} aria-label={t('quickstart.verify.verificationResult')}>
      <div className="qs-verify-result-title" role="status" aria-live="polite" aria-atomic="true">
        <Icon name={outcome.icon} size="sm" />
        <h3>{t(`quickstart.verify.${outcome.result}`)}</h3>
      </div>
      <p className="qs-verify-result-hint">{t(`quickstart.verify.${outcome.hint}`)}</p>
      <ol className="qs-verify-evidence">
        {([
          ['relatedRequest', Boolean(session?.firstRequest || success)],
          ['artifactDelivered', success],
          ['cacheConfirmed', Boolean(session?.firstCacheHit)],
        ] as const).map(([label, done]) => (
          <li key={label} data-complete={done}>
            {done ? <Icon name="check_circle" size="sm" /> : <StatusMark kind="unknown" className="m-1" />}
            <span>{t(`quickstart.verify.${label}`)}</span>
            <span className="sr-only">{t(done ? 'quickstart.verify.confirmed' : 'quickstart.verify.notConfirmed')}</span>
          </li>
        ))}
      </ol>
      {event && (
        <dl className="qs-verify-event" data-verify-event>
          <dt>{t('quickstart.verify.package')}</dt><dd>{[event.package_name, event.version].filter(Boolean).join('@')}</dd>
          <dt>{t('quickstart.verify.result')}</dt><dd>{t(`quickstart.verify.outcomes.${onboardingOutcomeKind(event)}`)} · HTTP {event.status_code}</dd>
          <dt>{t('quickstart.verify.requestStarted')}</dt><dd><time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString(i18n.language)}</time></dd>
        </dl>
      )}
      <div className="qs-verify-notes">{notes}</div>
      <div className="qs-verify-actions">{actions}</div>
    </section>
  )
}
