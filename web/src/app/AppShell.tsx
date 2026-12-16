import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { ToastProvider } from '@/components/Toast'
import { TooltipTiming } from '@/components/ui/tooltip'
import { AUTH_SESSION_EXPIRED_EVENT } from '@/lib/api'
import { clearPrivateQueries } from '@/lib/session'
import { RouteStateViewsContext, type RouteStateViews } from '@/routing/lazyRoute'
import AppRoutes from './AppRoutes'
import { ShellRouteFailure, ShellRouteLoading } from './routeStateViews'

const shellRouteStateViews: RouteStateViews = { Loading: ShellRouteLoading, Failure: ShellRouteFailure }

/**
 * An expired session drops what belonged to the principal and keeps the
 * public reads, so a status strip never blanks. The session store re-reads
 * the token on the same event, which turns the view signed out.
 */
function useExpiredSessionCleanup() {
  const queryClient = useQueryClient()
  useEffect(() => {
    const handleExpiredSession = () => clearPrivateQueries(queryClient)
    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, handleExpiredSession)
    return () => window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, handleExpiredSession)
  }, [queryClient])
}

/**
 * The one lazily loaded shell for every page: Quick Start and Status for
 * everyone, the management workspaces after sign-in, sign-in and first-run
 * Setup in between. Anonymous visitors download this chunk (the bar, the
 * Sheet, the account menu and toast code) but no management page chunk, and
 * nothing here reads an authenticated API without a principal.
 */
export default function AppShell() {
  useExpiredSessionCleanup()
  return (
    <RouteStateViewsContext value={shellRouteStateViews}>
      <TooltipTiming delay={300} sideOffset={4}>
        <ToastProvider>
          <AppRoutes />
        </ToastProvider>
      </TooltipTiming>
    </RouteStateViewsContext>
  )
}
