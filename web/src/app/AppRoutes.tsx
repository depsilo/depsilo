import type { ReactElement } from 'react'
import { Outlet, Route, Routes } from 'react-router'

import MainLayout from '@/admin/components/MainLayout'
import { appRouteComponents } from '@/admin/lazyRoutes'
import { adminAuthRoutes, adminRouteManifest, publicRouteManifest, type AppRouteId } from '@/admin/routes'
import { lazyRoute } from '@/routing/lazyRoute'
import SetupGate from '@/setup/SetupGate'
import RequireSignIn, { RequireAdministrator } from './RequireSignIn'
import ShellNotFound from './ShellNotFound'

const Login = lazyRoute(() => import('@/admin/pages/Login'))
// SSO completion stays a bare full-screen page: it is a hand-off between the
// identity provider and the app, not a place to navigate from.
const AuthComplete = lazyRoute(() => import('@/admin/pages/AuthComplete'), { surface: 'page' })

const {
  quickStart: QuickStart,
  status: Status,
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
} = appRouteComponents

const routeElements = {
  quickStart: <QuickStart />,
  status: <Status />,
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
} satisfies Readonly<Record<AppRouteId, ReactElement>>

/**
 * The app's one route tree, inside the shared shell:
 *
 *   /                 Quick Start        public
 *   /monitor          Status             public
 *   /admin            SetupGate          (first-run setup, /admin only)
 *     login           Login              public, inside the shell
 *     RequireSignIn   management routes  ('admin' access adds RequireAdministrator)
 *       *             404
 *   *                 404
 *
 * SetupGate and RequireSignIn are route elements of the /admin subtree only,
 * so the public pages can never be wrapped by them: they work before setup
 * and never send a visitor to sign in. The /admin 404 sits inside
 * RequireSignIn on purpose (the plan drew it beside sign-in): a signed-out
 * visitor to an unknown /admin path goes to sign-in like any management
 * address, so the answer never tells which /admin paths exist.
 */
export default function AppRoutes() {
  return (
    <Routes>
      <Route path={`admin/${adminAuthRoutes.complete}`} element={<SetupGate><AuthComplete /></SetupGate>} />
      <Route element={<MainLayout />}>
        {publicRouteManifest.map(route => route.index
          ? <Route key={route.id} index element={routeElements[route.id]} />
          : <Route key={route.id} path={route.path} element={routeElements[route.id]} />)}
        <Route path="admin" element={<SetupGate><Outlet /></SetupGate>}>
          <Route path={adminAuthRoutes.login} element={<Login />} />
          <Route element={<RequireSignIn />}>
            {adminRouteManifest.map(route => {
              const element = route.access === 'admin'
                ? <RequireAdministrator>{routeElements[route.id]}</RequireAdministrator>
                : routeElements[route.id]
              return route.index
                ? <Route key={route.id} index element={element} />
                : <Route key={route.id} path={route.path} element={element} />
            })}
            <Route path="*" element={<ShellNotFound />} />
          </Route>
        </Route>
        <Route path="*" element={<ShellNotFound />} />
      </Route>
    </Routes>
  )
}
