import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router'

import type { IconName } from '@/components/Icon'
import type { SessionState } from '@/lib/session'
import { appNavigationGroups, resolveAppRoute, type AppNavGroup, type AppNavigationGroup, type AppRoute } from '../routes'

export interface NavSection {
  id: AppNavGroup
  label: string
  icon: IconName
  href: string
  /** `page` on the group's landing route, `location` on its other routes. */
  ariaCurrent?: 'page' | 'location'
  active: boolean
}

export interface NavSections {
  /** Quick Start and Status: always shown, always first. */
  public: NavSection[]
  /** The six workspaces: only once the principal resolves. */
  management: NavSection[]
  /** Instance management (the gear): only for the administrator role. */
  instance?: NavSection
}

interface NavAudience {
  session: SessionState
  isAdmin: boolean
}

/**
 * Projects the route manifest onto what this visitor may see. Management
 * groups appear only for a resolved principal, never from a stored token
 * alone; the instance group needs the administrator role.
 */
export function navSectionsFor(
  activeRoute: AppRoute | undefined,
  { session, isAdmin }: NavAudience,
  label: (group: AppNavigationGroup) => string,
): NavSections {
  const signedIn = session === 'signed-in'
  const section = (group: AppNavigationGroup): NavSection => {
    // The account page (the avatar menu's destination) and Connect a client
    // are not workspaces: no top-bar item claims them.
    const active = activeRoute?.navGroup === group.id && activeRoute.id !== 'account' && activeRoute.id !== 'connect'
    return {
      id: group.id,
      label: label(group),
      icon: group.icon,
      href: group.href,
      active,
      ariaCurrent: active ? (activeRoute?.href === group.href ? 'page' : 'location') : undefined,
    }
  }
  const instanceGroup = appNavigationGroups.find(group => group.access === 'admin')
  return {
    public: appNavigationGroups.filter(group => group.access === 'public').map(section),
    management: signedIn
      ? appNavigationGroups.filter(group => group.access === 'signed-in' && !group.hiddenFromTopBar).map(section)
      : [],
    instance: signedIn && isAdmin && instanceGroup ? section(instanceGroup) : undefined,
  }
}

/** The top bar's and the navigation Sheet's sections for the current page. */
export function useNavSections(audience: NavAudience): NavSections {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  return navSectionsFor(resolveAppRoute(pathname), audience, group => t(group.titleKey))
}
