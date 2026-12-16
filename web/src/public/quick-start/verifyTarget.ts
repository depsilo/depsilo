import { getClientConnection, type PipScope } from '@/lib/clientConnection'
import { LANGUAGES } from '@/lib/ecosystemData'
import { ONBOARDING_SESSION_KEY, parseOnboardingSession, type OnboardingSession } from '@/lib/onboarding'
import { readSessionStorage, removeSessionStorage } from '@/lib/storage'

/** The `/?verify=1` query: Quick Start opens with the first-client check expanded. */
export const VERIFY_QUERY = 'verify'

/** The Quick Start virtual-environment tab is pip with its configuration inside the active environment. */
const VENV_TAB = 'venv'

/** The client a Quick Start manager tab connects, as the check observes it. */
export interface VerifyClient {
  languageId: string
  managerId: string
  /** Fixed by the tab (venv); the pip tab lets the check choose user or temporary. */
  pipScope?: PipScope
}

/**
 * The client a manager tab's check observes, or null when the manager has
 * no small test request (its guide then ends without the check).
 */
export function verifyClient(languageId: string, tabId: string): VerifyClient | null {
  const managerId = tabId === VENV_TAB ? 'pip' : tabId
  const pipScope: PipScope | undefined = tabId === VENV_TAB ? 'venv' : undefined
  // The origin does not change whether a test exists.
  const connection = getClientConnection(languageId, managerId, 'http://depsilo.invalid', { pipScope })
  return connection?.test.command ? { languageId, managerId, pipScope } : null
}

/** The first manager tab of a language that has a check (pip for Python). */
export function firstVerifiableTab(languageId: string): string | undefined {
  return LANGUAGES.find(language => language.id === languageId)?.managers
    .find(manager => verifyClient(languageId, manager.id))?.id
}

/** The manager tab a stored observation belongs to. */
export function tabOfSession(session: OnboardingSession): string {
  return session.managerId === 'pip' && session.configurationScope === 'venv' ? VENV_TAB : session.managerId
}

/**
 * The observation a reload of Quick Start continues. Any other visit starts
 * a new one, so a stale result never stands in for a request not yet made.
 */
export function restoreVerifySession(): OnboardingSession | null {
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  try {
    if (navigation?.type === 'reload' && new URL(navigation.name).pathname === '/') {
      return parseOnboardingSession(readSessionStorage(ONBOARDING_SESSION_KEY))
    }
  } catch { /* Invalid navigation metadata starts a fresh observation. */ }
  removeSessionStorage(ONBOARDING_SESSION_KEY)
  return null
}

/** Where Quick Start opens: the catalog entry, its manager tab, and whether the check is expanded. */
export interface QuickStartEntry {
  selected: string
  managerId?: string
  verifyOpen: boolean
  restored: OnboardingSession | null
}

/**
 * A reload during a check reopens it on the same client; `/?verify=1` opens
 * the last ecosystem's first checkable manager, or Python's pip.
 */
export function quickStartEntry(stored: string, verify: boolean): QuickStartEntry {
  const restored = restoreVerifySession()
  if (restored) return { selected: restored.languageId, managerId: tabOfSession(restored), verifyOpen: true, restored }
  if (!verify) return { selected: stored, verifyOpen: false, restored: null }
  const storedTab = firstVerifiableTab(stored)
  const selected = storedTab ? stored : 'python'
  return { selected, managerId: storedTab ?? firstVerifiableTab('python'), verifyOpen: true, restored: null }
}
