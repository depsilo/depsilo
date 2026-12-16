import type { ComponentType } from 'react'

import type { AppRouteId } from './routes'

/** Every page resolves through one registry, so navigation and prefetch share
 *  the same dynamic import. App.tsx's cold-visit warm-up imports the two public
 *  pages directly, keeping this registry out of the entry; the browser's
 *  module map serves both from one download. */
export const appRouteLoaders: Record<AppRouteId, () => Promise<{ default: ComponentType<object> }>> = {
  quickStart: () => import('@/public/quick-start/QuickStart'),
  status: () => import('@/public/status/StatusPage'),
  account: () => import('./pages/Account'),
  dashboard: () => import('./pages/Dashboard'),
  connect: () => import('./pages/ConnectProject'),
  attention: () => import('./pages/Attention'),
  cache: () => import('./pages/CacheManage'),
  cacheIndexes: () => import('./pages/CacheIndexes'),
  compileCache: () => import('./pages/CompileCache'),
  upstreams: () => import('./pages/Upstreams'),
  cascade: () => import('./pages/Cascade'),
  upstreamUpdates: () => import('./pages/UpstreamUpdates'),
  accessLogs: () => import('./pages/AccessLogs'),
  auditLogs: () => import('./pages/AuditLogs'),
  quarantine: () => import('./pages/Quarantine'),
  rules: () => import('./pages/Rules'),
  security: () => import('./pages/Security'),
  projects: () => import('./pages/Projects'),
  users: () => import('./pages/Users'),
  authentication: () => import('./pages/Authentication'),
  settings: () => import('./pages/Settings'),
}

/**
 * Warm route chunks once each. The lazy components behind `routes` already
 * ignore repeat warm-ups, so this only keeps hover traffic from re-entering
 * the loader on every pointer move.
 */
export function createRoutePrefetcher<Id extends string>(routes: Record<Id, { preload: () => void }>) {
  const warmed = new Set<Id>()
  return (id: Id) => {
    if (warmed.has(id)) return
    warmed.add(id)
    routes[id].preload()
  }
}
