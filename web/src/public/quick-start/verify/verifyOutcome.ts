import type { OnboardingDeliveryEvent, OnboardingEvent } from '@/lib/adminApi.types'
import { onboardingOutcomeKind, type OnboardingSession } from '@/lib/onboarding'

type RequestEvent = OnboardingEvent | OnboardingDeliveryEvent

export type VerifyTone = 'neutral' | 'success' | 'warning' | 'danger'

/** What the check shows: quickstart.verify.<result> over quickstart.verify.<hint>, the mark and the request it describes. */
export interface VerifyOutcome {
  result: string
  hint: string
  tone: VerifyTone
  icon: 'warning' | 'check_circle' | 'progress_activity' | 'radar'
  success: boolean
  event: RequestEvent | undefined
}

/**
 * The result of one observation. The newest of the latest policy block and
 * the latest delivery decides failure; success needs a completed artifact
 * delivery, and a cache hit on it confirms the cache.
 */
export function verifyOutcome(session: OnboardingSession | null | undefined, unavailable: boolean): VerifyOutcome {
  const latestRequest = session?.latestRequest
  const latestDelivery = session?.latestDelivery
  const latest = latestDelivery && (!latestRequest || Date.parse(latestDelivery.created_at) >= Date.parse(latestRequest.created_at))
    ? latestDelivery : latestRequest
  const outcome = latest ? onboardingOutcomeKind(latest) : null
  const deliveryFailed = latest === latestDelivery && latestDelivery !== undefined && latestDelivery.dependency_kind === 'artifact' &&
    (latestDelivery.delivery_result === 'failed' || latestDelivery.delivery_result === 'cancelled' || latestDelivery.status_code >= 400)
  const failed = outcome === 'error' || deliveryFailed
  const blocked = outcome === 'blocked'
  const success = Boolean(session?.successfulDownload)
  const result = unavailable ? 'verificationUnavailable'
    : !session ? 'preparing'
    : blocked ? 'requestBlocked'
    : failed ? 'requestFailed'
    : session.firstCacheHit ? 'cacheConfirmed'
    : success ? 'artifactDelivered'
    : session.firstRequest ? 'relatedRequest'
    : 'waitingTitle'
  const hint = unavailable ? 'pollError' : blocked ? 'blockedHint' : failed ? 'errorHint'
    : session?.firstCacheHit ? 'servedFromCache' : success ? 'downloadConfirmedHint' : session?.firstRequest ? 'requestOnlyHint' : 'waitingHint'
  return {
    result,
    hint,
    tone: unavailable || blocked ? 'warning' : failed ? 'danger' : success ? 'success' : 'neutral',
    icon: unavailable || blocked || failed ? 'warning' : success ? 'check_circle' : !session ? 'progress_activity' : 'radar',
    success,
    event: blocked || failed ? latest : session?.firstCacheHit ?? session?.successfulDownload ?? latest,
  }
}
