import type { IconName } from '@/components/Icon'

const navGroupDefinitions = [
  { id: 'quickStart', titleKey: 'nav.quickStart', icon: 'rocket_launch', landingRouteId: 'quickStart' },
  { id: 'status', titleKey: 'nav.status', icon: 'monitor_heart', landingRouteId: 'status' },
  { id: 'overview', titleKey: 'nav.workspaces.overview', icon: 'dashboard', landingRouteId: 'dashboard' },
  { id: 'upstreams', titleKey: 'nav.workspaces.upstreams', icon: 'cloud_sync', landingRouteId: 'upstreams' },
  { id: 'cache', titleKey: 'nav.workspaces.cache', icon: 'storage', landingRouteId: 'cache' },
  { id: 'logs', titleKey: 'nav.workspaces.logs', icon: 'receipt_long', landingRouteId: 'accessLogs' },
  { id: 'security', titleKey: 'nav.workspaces.security', icon: 'security', landingRouteId: 'security' },
  { id: 'projects', titleKey: 'nav.workspaces.projects', icon: 'folder_managed', landingRouteId: 'projects' },
  { id: 'instance', titleKey: 'nav.instanceManagement', icon: 'settings', landingRouteId: 'users', hiddenFromTopBar: true },
] as const

export type AppNavGroup = (typeof navGroupDefinitions)[number]['id']
/** The public pages' groups; every other group is a management workspace. */
type PublicNavGroup = 'quickStart' | 'status'
export type AdminNavGroup = Exclude<AppNavGroup, PublicNavGroup>

/**
 * Who may open a route: `public` pages work signed out (and before setup),
 * `signed-in` routes need a principal, `admin` routes need the administrator
 * role (instance management).
 */
export type RouteAccess = 'public' | 'signed-in' | 'admin'

interface AppRouteDefinition {
  id: string
  path: string
  titleKey: string
  icon: IconName
  navGroup: AppNavGroup
  hiddenFromNavigation?: true
}

/** The public pages, served at the root for everyone. */
const publicRouteDefinitions = [
  { id: 'quickStart', path: '', titleKey: 'nav.quickStart', icon: 'rocket_launch', navGroup: 'quickStart' },
  { id: 'status', path: 'monitor', titleKey: 'nav.status', icon: 'monitor_heart', navGroup: 'status' },
] as const satisfies readonly AppRouteDefinition[]

/** The management routes under /admin, after sign-in. */
const routeDefinitions = [
  { id: 'dashboard', path: '', titleKey: 'nav.workspaces.overview', icon: 'dashboard', navGroup: 'overview' },
  { id: 'account', path: 'account', titleKey: 'account.title', icon: 'person', navGroup: 'overview', hiddenFromNavigation: true },
  { id: 'attention', path: 'attention', titleKey: 'nav.attention', icon: 'inbox', navGroup: 'overview', hiddenFromNavigation: true },
  { id: 'upstreams', path: 'upstreams', titleKey: 'nav.upstreams', icon: 'cloud_sync', navGroup: 'upstreams' },
  { id: 'cascade', path: 'cascade', titleKey: 'nav.cascade', icon: 'hub', navGroup: 'upstreams' },
  { id: 'cache', path: 'cache', titleKey: 'nav.cacheManage', icon: 'storage', navGroup: 'cache' },
  { id: 'cacheIndexes', path: 'indexes', titleKey: 'nav.cacheIndexes', icon: 'inventory_2', navGroup: 'cache' },
  { id: 'compileCache', path: 'compile-cache', titleKey: 'nav.compileCache', icon: 'memory', navGroup: 'cache' },
  { id: 'accessLogs', path: 'logs', titleKey: 'nav.accessLogs', icon: 'receipt_long', navGroup: 'logs' },
  { id: 'upstreamUpdates', path: 'upstream-updates', titleKey: 'nav.upstreamUpdates', icon: 'update', navGroup: 'logs' },
  { id: 'auditLogs', path: 'audit', titleKey: 'nav.auditLogs', icon: 'policy', navGroup: 'logs' },
  { id: 'security', path: 'security', titleKey: 'nav.security', icon: 'security', navGroup: 'security' },
  { id: 'quarantine', path: 'quarantine', titleKey: 'nav.quarantine', icon: 'shield_lock', navGroup: 'security' },
  { id: 'rules', path: 'rules', titleKey: 'nav.rules', icon: 'shield', navGroup: 'security' },
  { id: 'projects', path: 'projects', titleKey: 'nav.projects', icon: 'folder_managed', navGroup: 'projects' },
  { id: 'users', path: 'users', titleKey: 'nav.userManage', icon: 'group', navGroup: 'instance' },
  { id: 'authentication', path: 'authentication', titleKey: 'nav.authentication', icon: 'security', navGroup: 'instance' },
  { id: 'settings', path: 'settings', titleKey: 'nav.settings', icon: 'settings', navGroup: 'instance' },
] as const satisfies readonly AppRouteDefinition[]

export type PublicRouteId = (typeof publicRouteDefinitions)[number]['id']
export type AdminRouteId = (typeof routeDefinitions)[number]['id']
export type AppRouteId = PublicRouteId | AdminRouteId

export interface AppRoute<Id extends AppRouteId = AppRouteId> {
  id: Id
  /** Path relative to its parent route (the root or /admin) used by React Router. */
  path: string
  /** Canonical absolute URL used by navigation and exact title matching. */
  href: string
  titleKey: string
  icon: IconName
  navGroup: AppNavGroup
  index: boolean
  hiddenFromNavigation: boolean
  access: RouteAccess
}

export type PublicRoute = AppRoute<PublicRouteId>
export interface AdminRoute extends AppRoute<AdminRouteId> {
  navGroup: AdminNavGroup
  access: Exclude<RouteAccess, 'public'>
}

export const publicRouteManifest: readonly PublicRoute[] = Object.freeze(
  publicRouteDefinitions.map(route => Object.freeze({
    ...route,
    href: `/${route.path}`,
    index: route.path === '',
    access: 'public' as const,
    hiddenFromNavigation: false,
  })),
)

export const adminRouteManifest: readonly AdminRoute[] = Object.freeze(
  routeDefinitions.map(route => Object.freeze({
    ...route,
    href: route.path ? `/admin/${route.path}` : '/admin',
    index: route.path === '',
    // System management is reserved for effective administrator roles.
    access: route.navGroup === 'instance' ? 'admin' as const : 'signed-in' as const,
    hiddenFromNavigation: 'hiddenFromNavigation' in route && route.hiddenFromNavigation === true,
  })),
)

/** Every page of the app: the public pages first, then the management routes. */
export const appRouteManifest: readonly AppRoute[] = Object.freeze([...publicRouteManifest, ...adminRouteManifest])

export interface AppNavigationGroup<Group extends AppNavGroup = AppNavGroup> {
  id: Group
  titleKey: string
  icon: IconName
  href: string
  routes: readonly AppRoute[]
  hiddenFromTopBar: boolean
  /** `public` for the two public pages; management groups take their landing route's access. */
  access: RouteAccess
}

export type AdminNavigationGroup = AppNavigationGroup<AdminNavGroup> & { routes: readonly AdminRoute[] }

/** The top bar's groups in order: the public pages, then the Operator task domains. */
export const appNavigationGroups: readonly AppNavigationGroup[] = Object.freeze(
  navGroupDefinitions.map(group => {
    const landingRoute = appRouteManifest.find(route => route.id === group.landingRouteId)
    if (!landingRoute) throw new Error(`Unknown workspace landing route: ${group.landingRouteId}`)

    return Object.freeze({
      id: group.id,
      titleKey: group.titleKey,
      icon: group.icon,
      href: landingRoute.href,
      routes: Object.freeze(appRouteManifest.filter(route => (
        route.navGroup === group.id && !route.hiddenFromNavigation
      ))),
      hiddenFromTopBar: 'hiddenFromTopBar' in group && group.hiddenFromTopBar === true,
      access: landingRoute.access,
    })
  }),
)

/** The management workspaces (every group after the public pages). */
export const adminNavigationGroups = appNavigationGroups.filter(
  (group): group is AdminNavigationGroup => group.access !== 'public',
)

/** Resolve a canonical URL without duplicating paths in page components. */
export function getRouteHref(id: AppRouteId): string {
  const route = appRouteManifest.find(candidate => candidate.id === id)
  if (!route) throw new Error(`Unknown route: ${id}`)
  return route.href
}

/**
 * Quick Start with the first-client check open (python/pip unless the
 * visitor's last ecosystem has a check): where Setup finishes and where the
 * Overview's connection prompts lead.
 */
export const VERIFY_CLIENT_HREF = '/?verify=1'

/** Resolve a canonical Admin URL; management pages keep their narrower id type. */
export function getAdminRouteHref(id: AdminRouteId): string {
  return getRouteHref(id)
}

/**
 * Workspaces that own sibling destinations. These render their destinations as
 * the page header tabs, so the tabs stand in for the page title. Account
 * security belongs to the signed-in person, not to a workspace.
 */
export function resolveWorkspaceNavigation(pathname: string): AdminNavigationGroup | undefined {
  const currentRoute = resolveAdminRoute(pathname)
  if (!currentRoute || currentRoute.id === 'account') return undefined
  const workspace = adminNavigationGroups.find(group => group.id === currentRoute.navGroup)
  if (!workspace || workspace.routes.length < 2) return undefined
  return workspace
}

function normalizePathname(pathname: string): string {
  const withoutQuery = pathname.split(/[?#]/, 1)[0] || '/'
  const withoutTrailingSlash = withoutQuery.replace(/\/+$/, '') || '/'
  return withoutTrailingSlash.toLowerCase()
}

/** Resolve only the management routes under /admin; unknown descendants stay 404s. */
export function resolveAdminRoute(pathname: string): AdminRoute | undefined {
  const normalized = normalizePathname(pathname)
  return adminRouteManifest.find(route => route.href.toLowerCase() === normalized)
}

/** Resolve any page of the app, public or management; unknown paths stay 404s. */
export function resolveAppRoute(pathname: string): AppRoute | undefined {
  const normalized = normalizePathname(pathname)
  return appRouteManifest.find(route => route.href.toLowerCase() === normalized)
}

export const adminAuthRoutes = { login: 'login', complete: 'auth/complete' } as const
export const ADMIN_LOGIN_PATH = `/admin/${adminAuthRoutes.login}`
