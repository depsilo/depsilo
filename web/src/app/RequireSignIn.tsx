import type { ReactNode } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import AdminPage from '@/admin/components/AdminPage'
import { Notice } from '@/admin/components/Notice'
import { ADMIN_LOGIN_PATH, getAdminRouteHref, resolveAdminRoute } from '@/admin/routes'
import { Button } from '@/components/ui/button'
import { adminApi } from '@/lib/api'
import { ONBOARDING_GATE_QUERY_KEY } from '@/lib/onboarding'
import { useSession } from '@/lib/session'
import { ShellPageLoading } from './routeStateViews'
import { ShellRouteState } from './ShellNotFound'

/**
 * The management routes' gate, a route element on the /admin subtree only,
 * so the public pages can never be wrapped by it. Signed out it redirects to
 * sign-in with the attempted address; the session check and its failure are
 * panel states inside the shell. Session expiry is handled once by the
 * shell, which drops the private queries.
 */
export default function RequireSignIn() {
  const { t } = useTranslation()
  const location = useLocation()
  const session = useSession()
  const onboarding = useQuery({
    queryKey: ONBOARDING_GATE_QUERY_KEY,
    queryFn: async ({ signal }) => (await adminApi.getOnboardingStatus({}, { signal })).data,
    enabled: session.state === 'signed-in',
    staleTime: 30_000,
    retry: false,
  })

  if (session.state === 'anonymous') return <Navigate to={ADMIN_LOGIN_PATH} state={{ from: location }} replace />
  if (session.state === 'checking') return <ShellPageLoading data-admin-auth-state="pending" />
  if (session.state === 'unverified') {
    return (
      <div data-admin-auth-state="error">
        {/* No workspace tabs: they would prefetch the sibling pages before
            anyone knows whether the visitor may use them. */}
        <AdminPage workspaceTabs={false} policyNotice={false}>
          <Notice
            tone="danger"
            action={<Button type="button" variant="outline" size="sm" onClick={session.retry}>{t('common.retry')}</Button>}
          >
            {t('auth.principalLoadError')}
          </Notice>
        </AdminPage>
      </div>
    )
  }
  if (onboarding.isPending) return <ShellPageLoading data-admin-auth-state="pending" />
  const route = resolveAdminRoute(location.pathname)
  if (onboarding.data?.status === 'not_started' && route?.id !== 'connect' && route?.id !== 'account' && route?.access !== 'admin') {
    return <Navigate to={`${getAdminRouteHref('connect')}?new=1`} replace />
  }
  return <Outlet />
}

function SystemAccessDenied() {
  const { t } = useTranslation()
  return (
    <ShellRouteState
      data-admin-access="denied"
      title={t('nav.systemAccessTitle')}
      icon="shield_lock"
      hint={t('nav.systemAccessHint')}
      back={t('nav.backToOverview')}
      backTo={getAdminRouteHref('dashboard')}
    />
  )
}

/** Instance management routes: the administrator role only. */
export function RequireAdministrator({ children }: { children: ReactNode }) {
  const { isAdmin } = useSession()
  return isAdmin ? <>{children}</> : <SystemAccessDenied />
}
