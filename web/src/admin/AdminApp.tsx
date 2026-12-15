import { useEffect, useId, useReducer, useRef, type ComponentProps, type ReactElement } from 'react'
import { Routes, Route, Navigate, Link, useLocation } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { usePrincipal } from '@/hooks/usePrincipal'
import { useDocumentSurface } from '@/hooks/useDocumentSurface'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { TooltipTiming } from '@/components/ui/tooltip'
import Logo from '@/components/Logo'
import { useTranslation } from 'react-i18next'
import { adminApi, AUTH_SESSION_EXPIRED_EVENT } from '@/lib/api'
import { ONBOARDING_GATE_QUERY_KEY } from '@/lib/onboarding'
import { readLocalStorage } from '@/lib/storage'
import { lazyRoute, RouteStateViewsContext, type RouteStateViews, type RouteSurface } from '@/routing/lazyRoute'
import AdminPage from './components/AdminPage'
import { Notice } from './components/Notice'
import { PanelEmpty, PanelLoading } from './components/PanelState'
import { adminRouteComponents } from './lazyRoutes'
import { ADMIN_LOGIN_PATH, adminAuthRoutes, adminRouteManifest, getAdminRouteHref, resolveAdminRoute, type AdminRouteId } from './routes'
import './admin-theme.css'

const AuthComplete = lazyRoute(() => import('./pages/AuthComplete'), { surface: 'page' })
const Login = lazyRoute(() => import('./pages/Login'), { surface: 'page' })
const AdminShell = lazyRoute(() => import('./AdminShell'), { surface: 'page' })
const {
  account: Account,
  dashboard: Dashboard,
  connect: ConnectProject,
  attention: Attention,
  cache: CacheManage,
  cacheIndexes: CacheIndexes,
  compileCache: CompileCache,
  upstreams: Upstreams,
  cascade: Cascade,
  upstreamUpdates: UpstreamUpdates,
  accessLogs: AccessLogs,
  auditLogs: AuditLogs,
  quarantine: Quarantine,
  rules: Rules,
  security: Security,
  projects: Projects,
  users: Users,
  authentication: Authentication,
  settings: Settings,
} = adminRouteComponents

const routeElements = {
  account: <Account />,
  dashboard: <Dashboard />,
  connect: <ConnectProject />,
  attention: <Attention />,
  cache: <CacheManage />,
  cacheIndexes: <CacheIndexes />,
  compileCache: <CompileCache />,
  upstreams: <Upstreams />,
  cascade: <Cascade />,
  upstreamUpdates: <UpstreamUpdates />,
  accessLogs: <AccessLogs />,
  auditLogs: <AuditLogs />,
  quarantine: <Quarantine />,
  rules: <Rules />,
  security: <Security />,
  projects: <Projects />,
  users: <Users />,
  authentication: <Authentication />,
  settings: <Settings />,
} satisfies Readonly<Record<AdminRouteId, ReactElement>>

/**
 * The full-screen splash before the shell (the session check, a full-screen
 * route's chunk): the brand tile, the 15/20 wordmark and a 12/18 status line.
 */
function AdminSplash({ label, ...rest }: { label: string } & ComponentProps<'main'>) {
  return (
    <main
      aria-busy="true"
      className="grid min-h-screen place-items-center bg-[var(--background)] p-6"
      {...rest}
    >
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="flex min-h-12 items-center gap-3 text-[var(--foreground)]"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-md bg-[var(--brand-soft)] text-[var(--brand-text)]">
          <Logo size={26} />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-[family-name:var(--font-brand)] text-[15px] font-[600] leading-5">Depsilo</span>
          <span className="text-[12px] leading-[18px] text-[var(--muted-foreground)]">{label}</span>
        </span>
        <Icon
          name="progress_activity"
          size="sm"
          className="ml-2 shrink-0 animate-spin text-[var(--muted-foreground)] motion-reduce:animate-none"
        />
      </div>
    </main>
  )
}

function AdminAuthPending() {
  const { t } = useTranslation()
  return <AdminSplash data-admin-auth-state="pending" label={t('auth.verifyingSession')} />
}

/**
 * A lazy Admin route whose chunk is in flight. A full-screen route (sign-in,
 * the shell) shows the splash; a page inside the shell keeps its header band
 * and loads in a panel, so the band does not jump when the page lands.
 */
function AdminRouteLoading({ surface }: { surface: RouteSurface }) {
  const { t } = useTranslation()
  if (surface === 'page') return <AdminSplash data-route-state="loading" label={t('loading')} />
  return (
    <div data-route-state="loading">
      <AdminPage>
        <Card><PanelLoading rows={8} /></Card>
      </AdminPage>
    </div>
  )
}

/**
 * A lazy Admin route that failed to load or render: a danger notice with the
 * reload button, under the page's band inside the shell, or centred with a
 * 16/24 title when the route fills the screen. The region takes focus so the
 * failure is announced.
 */
function AdminRouteFailure({ surface }: { surface: RouteSurface }) {
  const { t } = useTranslation()
  const titleId = useId()
  const region = useRef<HTMLElement>(null)
  useEffect(() => { region.current?.focus() }, [])
  const reload = <Button type="button" variant="outline" size="sm" onClick={() => window.location.reload()}>{t('routeError.reload')}</Button>
  const regionProps = { ref: region, 'data-route-state': 'error', role: 'alert', 'aria-labelledby': titleId, tabIndex: -1 } as const

  if (surface === 'page') {
    return (
      <main className="grid min-h-screen place-items-center bg-[var(--background)] p-6">
        <section {...regionProps} className="programmatic-focus-target flex w-full max-w-[420px] flex-col gap-3">
          <h1 id={titleId} className="m-0 text-[16px] leading-6 font-semibold text-foreground">{t('routeError.title')}</h1>
          <Notice tone="danger" role="none" action={reload}>{t('routeError.hint')}</Notice>
        </section>
      </main>
    )
  }
  return (
    <AdminPage>
      <section {...regionProps} className="programmatic-focus-target">
        <Notice tone="danger" role="none" title={<span id={titleId}>{t('routeError.title')}</span>} action={reload}>
          {t('routeError.hint')}
        </Notice>
      </section>
    </AdminPage>
  )
}

const adminRouteStateViews: RouteStateViews = { Loading: AdminRouteLoading, Failure: AdminRouteFailure }

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation()
  const location = useLocation()
  const queryClient = useQueryClient()
  const [, sessionChanged] = useReducer((revision: number) => revision + 1, 0)

  useEffect(() => {
    const handleExpiredSession = () => {
      queryClient.clear()
      sessionChanged()
    }
    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, handleExpiredSession)
    return () => window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, handleExpiredSession)
  }, [queryClient])

  const token = readLocalStorage('token')
  const { principal, isPending, isError, refetch } = usePrincipal(Boolean(token))
  const onboarding = useQuery({
    queryKey: ONBOARDING_GATE_QUERY_KEY,
    queryFn: async ({ signal }) => (await adminApi.getOnboardingStatus({}, { signal })).data,
    enabled: Boolean(token && principal),
    staleTime: 30_000,
    retry: false,
  })

  if (!token) return <Navigate to={ADMIN_LOGIN_PATH} state={{ from: location }} replace />
  if (isPending) return <AdminAuthPending />
  if (isError || !principal) {
    return (
      <main data-admin-auth-state="error" className="grid min-h-screen place-items-center bg-[var(--background)] p-6">
        <Notice
          tone="danger"
          className="w-full max-w-[420px]"
          action={<Button type="button" variant="outline" size="sm" onClick={() => { void refetch() }}>{t('common.retry')}</Button>}
        >
          {t('auth.principalLoadError')}
        </Notice>
      </main>
    )
  }
  if (onboarding.isPending) return <AdminAuthPending />
  if (onboarding.data?.status === 'not_started' && location.pathname !== getAdminRouteHref('connect') && location.pathname !== getAdminRouteHref('account') && !resolveAdminRoute(location.pathname)?.requiresAdmin) {
    return <Navigate to={`${getAdminRouteHref('connect')}?new=1`} replace />
  }
  return <>{children}</>
}

/**
 * A route state inside the shell that has no page of its own (an unknown
 * address, a route the operator may not open): the title in the page band,
 * then one panel saying why with the way back. The region takes focus so the
 * state is announced.
 */
function AdminRouteState({ title, icon, hint, back, ...rest }: {
  title: string
  icon: ComponentProps<typeof PanelEmpty>['icon']
  hint: string
  back: string
  'data-route-state'?: string
  'data-admin-access'?: string
}) {
  const titleId = useId()
  const region = useRef<HTMLElement>(null)
  useEffect(() => { region.current?.focus() }, [])
  return (
    <section ref={region} tabIndex={-1} aria-labelledby={titleId} className="programmatic-focus-target" {...rest}>
      {/* No sub-page tabs: an unknown address has none, and an operator who
          may not open a route may not open its siblings either. */}
      <AdminPage title={<span id={titleId}>{title}</span>} workspaceTabs={false}>
        <Card>
          <PanelEmpty
            className="min-h-40"
            icon={icon}
            title={hint}
            action={<Button render={<Link to={getAdminRouteHref('dashboard')} />} nativeButton={false} role="link">{back}</Button>}
          />
        </Card>
      </AdminPage>
    </section>
  )
}

function AdminNotFound() {
  const { t } = useTranslation()
  return <AdminRouteState data-route-state="not-found" title={t('notFound.title')} icon="search" hint={t('notFound.hint')} back={t('notFound.adminAction')} />
}

function SystemAccessDenied() {
  const { t } = useTranslation()
  return <AdminRouteState data-admin-access="denied" title={t('nav.systemAccessTitle')} icon="shield_lock" hint={t('nav.systemAccessHint')} back={t('nav.backToOverview')} />
}

function RequireAdministrator({ children }: { children: React.ReactNode }) {
  const { principal } = usePrincipal()
  return principal?.role === 'admin' ? <>{children}</> : <SystemAccessDenied />
}

export default function AdminApp() {
  // Every Admin route, sign-in and auth completion included, renders in the
  // Admin language (admin-theme.css). First-run Setup also lives under /admin/*,
  // but SetupGate renders it instead of AdminApp, so it keeps :root.
  useDocumentSurface('admin')

  return (
    <RouteStateViewsContext value={adminRouteStateViews}>
      <TooltipTiming delay={300} sideOffset={4}>
        <Routes>
          <Route path={adminAuthRoutes.login} element={<Login />} />
          <Route path={adminAuthRoutes.complete} element={<AuthComplete />} />
          <Route
            element={
              <RequireAuth>
                <AdminShell />
              </RequireAuth>
            }
          >
            {adminRouteManifest.map(route => route.index
              ? <Route key={route.id} index element={routeElements[route.id]} />
              : <Route key={route.id} path={route.path} element={route.requiresAdmin ? <RequireAdministrator>{routeElements[route.id]}</RequireAdministrator> : routeElements[route.id]} />)}
            <Route path="*" element={<AdminNotFound />} />
          </Route>
        </Routes>
      </TooltipTiming>
    </RouteStateViewsContext>
  )
}
