import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { ToastProvider } from '@/components/Toast'
import { clearPrivateQueriesOnForeignSessionChange } from '@/lib/session'
import { RouteStateViewsContext, type RouteStateViews } from '@/routing/lazyRoute'
import AppRoutes from './AppRoutes'
import { ShellRouteFailure, ShellRouteLoading } from './routeStateViews'

const shellRouteStateViews: RouteStateViews = { Loading: ShellRouteLoading, Failure: ShellRouteFailure }

/**
 * The one lazily loaded shell for every page: Quick Start and Status for
 * everyone, the management workspaces after sign-in, sign-in and first-run
 * Setup in between. Anonymous visitors download this chunk (the bar, the
 * Sheet, the account menu and toast code) but no management page chunk, and
 * nothing here reads an authenticated API without a principal.
 */
export default function AppShell() {
  const queryClient = useQueryClient()
  useEffect(() => clearPrivateQueriesOnForeignSessionChange(queryClient), [queryClient])
  return (
    <RouteStateViewsContext value={shellRouteStateViews}>
      <ToastProvider>
        <AppRoutes />
      </ToastProvider>
    </RouteStateViewsContext>
  )
}
