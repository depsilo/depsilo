import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router'

import type { IconName } from '@/components/Icon'
import { adminNavigationGroups, resolveAdminRoute, type AdminNavGroup } from '../routes'

export interface AdminNavSection {
  id: AdminNavGroup
  label: string
  icon: IconName
  href: string
  /** `page` on the workspace's landing route, `location` on its other routes. */
  ariaCurrent?: 'page' | 'location'
  active: boolean
}

/**
 * The Admin workspaces as the top bar and the navigation Sheet show them,
 * plus instance management, which the bar shows as a gear by role.
 */
export function useAdminNavSections(): { sections: AdminNavSection[]; instance: AdminNavSection } {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const activeRoute = resolveAdminRoute(pathname)

  const all = adminNavigationGroups.map((group): AdminNavSection => {
    // The account page (the avatar menu's destination) and Connect a client
    // are not workspaces: no top-bar item claims them.
    const active = activeRoute?.navGroup === group.id && activeRoute.id !== 'account' && activeRoute.id !== 'connect'
    return {
      id: group.id,
      label: t(group.titleKey),
      icon: group.icon,
      href: group.href,
      active,
      ariaCurrent: active ? (activeRoute?.href === group.href ? 'page' : 'location') : undefined,
    }
  })
  const instance = all.find(section => section.id === 'instance')
  if (!instance) throw new Error('The Admin route manifest has no instance workspace')
  const visible = new Set(adminNavigationGroups.filter(group => !group.hiddenFromTopBar).map(group => group.id))
  return { sections: all.filter(section => visible.has(section.id)), instance }
}
