import { lazyRoute, type LazyRouteComponent } from '@/routing/lazyRoute'

import { appRouteLoaders, createRoutePrefetcher } from './routeLoaders'
import type { AppRouteId } from './routes'

/**
 * Route elements for every page. Building them here (instead of inline in
 * AppRoutes) lets the workspace navigation warm sibling chunks through the
 * very same component instances the router renders.
 */
export const appRouteComponents = {
  quickStart: lazyRoute(appRouteLoaders.quickStart),
  status: lazyRoute(appRouteLoaders.status),
  account: lazyRoute(appRouteLoaders.account),
  dashboard: lazyRoute(appRouteLoaders.dashboard),
  connect: lazyRoute(appRouteLoaders.connect),
  attention: lazyRoute(appRouteLoaders.attention),
  cache: lazyRoute(appRouteLoaders.cache),
  cacheIndexes: lazyRoute(appRouteLoaders.cacheIndexes),
  compileCache: lazyRoute(appRouteLoaders.compileCache),
  upstreams: lazyRoute(appRouteLoaders.upstreams),
  cascade: lazyRoute(appRouteLoaders.cascade),
  upstreamUpdates: lazyRoute(appRouteLoaders.upstreamUpdates),
  accessLogs: lazyRoute(appRouteLoaders.accessLogs),
  auditLogs: lazyRoute(appRouteLoaders.auditLogs),
  quarantine: lazyRoute(appRouteLoaders.quarantine),
  rules: lazyRoute(appRouteLoaders.rules),
  security: lazyRoute(appRouteLoaders.security),
  projects: lazyRoute(appRouteLoaders.projects),
  users: lazyRoute(appRouteLoaders.users),
  authentication: lazyRoute(appRouteLoaders.authentication),
  settings: lazyRoute(appRouteLoaders.settings),
} satisfies Record<AppRouteId, LazyRouteComponent<object>>

export const prefetchRoute = createRoutePrefetcher(appRouteComponents)
