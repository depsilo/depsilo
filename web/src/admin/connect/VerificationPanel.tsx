import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { AdminPanel } from '@/admin/components/AdminPanel'
import Icon from '@/components/Icon'
import StatusMark from '@/components/StatusMark'
import type { OnboardingDeliveryEvent, OnboardingEvent } from '@/lib/adminApi.types'
import { onboardingOutcomeKind, type OnboardingSession } from '@/lib/onboarding'

type RequestEvent = OnboardingEvent | OnboardingDeliveryEvent

interface VerificationPanelProps {
  /** onboarding.<result>: the result heading. */
  result: string
  /** onboarding.<hint>: the line under it. */
  hint: string
  tone: 'neutral' | 'success' | 'warning' | 'danger'
  icon: 'warning' | 'check_circle' | 'progress_activity' | 'radar'
  session: OnboardingSession | null | undefined
  success: boolean
  /** The request the result describes. */
  event: RequestEvent | null | undefined
  /** Notes under the evidence (partial delivery, scope, next step, save error). */
  notes: ReactNode
  /** Leave, retry, restart and access-log buttons, stacked. */
  actions: ReactNode
}

/**
 * 验证结果 (side, sticky): the live result of the first request with its
 * mark, three evidence steps marked done or pending (with words for
 * assistive technology), the request it saw, notes, and the way out.
 */
export default function VerificationPanel({ result, hint, tone, icon, session, success, event, notes, actions }: VerificationPanelProps) {
  const { t, i18n } = useTranslation()
  return (
    <aside className="connection-verification" aria-label={t('onboarding.verificationResult')}>
      <AdminPanel title={t('onboarding.verificationResult')} className={`connection-result connection-result-${tone}`} footer={<div className="connection-result-actions">{actions}</div>}>
        <div className="connection-result-title" role="status" aria-live="polite" aria-atomic="true">
          <Icon name={icon} size="sm" />
          <h3>{t(`onboarding.${result}`)}</h3>
        </div>
        <p className="connection-result-hint">{t(`onboarding.${hint}`)}</p>
        <ol className="connection-evidence">
          {([
            ['relatedRequest', Boolean(session?.firstRequest || success)],
            ['artifactDelivered', success],
            ['cacheConfirmed', Boolean(session?.firstCacheHit)],
          ] as const).map(([label, done]) => (
            <li key={label} data-complete={done}>
              {done ? <Icon name="check_circle" size="sm" /> : <StatusMark kind="unknown" className="m-1" />}
              <span>{t(`onboarding.${label}`)}</span>
              <span className="sr-only">{t(done ? 'onboarding.confirmed' : 'onboarding.notConfirmed')}</span>
            </li>
          ))}
        </ol>
        {event && (
          <dl className="connection-event">
            <dt>{t('onboarding.package')}</dt><dd>{[event.package_name, event.version].filter(Boolean).join('@')}</dd>
            <dt>{t('onboarding.result')}</dt><dd>{t(`onboarding.outcomes.${onboardingOutcomeKind(event)}`)} · HTTP {event.status_code}</dd>
            <dt>{t('onboarding.requestStarted')}</dt><dd><time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString(i18n.language)}</time></dd>
          </dl>
        )}
        {notes}
      </AdminPanel>
    </aside>
  )
}
