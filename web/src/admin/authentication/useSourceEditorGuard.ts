import { useCallback, useEffect, useRef } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router'

import { endsSession } from '@/lib/session'

/**
 * Keeps a source editor from losing unsaved settings or a pending request:
 * asks before leaving the source and before the browser unloads the page.
 */
export function useSourceEditorGuard({ dirty, busy, error }: { dirty: boolean; busy: boolean; error: string }) {
  // A ref, not state: the editor sets it right before it navigates itself, and
  // the blocker reads it before the next render.
  const allowNavigation = useRef(false)
  const unsafe = dirty || busy
  // Signing out or an expired session always goes through (endsSession).
  const blocker = useBlocker(({ currentLocation, nextLocation }) => !allowNavigation.current
    && unsafe
    && !endsSession(nextLocation)
    && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search))
  useBeforeUnload(useCallback(event => {
    if (unsafe && !allowNavigation.current) { event.preventDefault(); event.returnValue = '' }
  }, [unsafe]))
  // Leaving during a save waits for it, then goes on once nothing is left to lose.
  useEffect(() => {
    if (blocker.state === 'blocked' && !dirty && !busy && !error) blocker.proceed()
  }, [blocker, dirty, busy, error])

  return {
    allowNavigation,
    leaveDialogProps: {
      open: blocker.state === 'blocked',
      busy,
      onStay: () => { if (blocker.state === 'blocked') blocker.reset() },
      onLeave: () => { if (blocker.state === 'blocked') blocker.proceed() },
    },
  }
}
