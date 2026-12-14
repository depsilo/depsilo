import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation } from 'react-router'

import { prefetchAdminRoute } from '../lazyRoutes'
import { resolveAdminRoute, type AdminNavigationGroup } from '../routes'

interface AdminLocalNavProps {
  workspace: AdminNavigationGroup
}

/** Page-level destinations are the same workspace projection used by the top bar. */
export default function AdminLocalNav({ workspace }: AdminLocalNavProps) {
  const { t, i18n } = useTranslation()
  const { pathname } = useLocation()
  const currentRoute = resolveAdminRoute(pathname)

  // Sibling destinations are one click apart and their chunks are a few KB, so
  // warm them as soon as the current page paints rather than on first click.
  const currentRouteId = currentRoute?.id
  useEffect(() => {
    const siblings = workspace.routes.filter(route => route.id !== currentRouteId)
    if (siblings.length === 0) return undefined
    const timer = window.setTimeout(() => {
      for (const route of siblings) prefetchAdminRoute(route.id)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [currentRouteId, workspace])

  // On a narrow band the tabs scroll sideways. Mark which edges hide a tab so
  // the CSS can fade them, and bring the current tab into view.
  const destinationsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const row = destinationsRef.current
    if (!row) return undefined
    const current = row.querySelector<HTMLElement>('[aria-current="page"]')
    if (current && row.scrollWidth > row.clientWidth) {
      const start = current.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft
      const end = start + current.offsetWidth
      if (start < row.scrollLeft || end > row.scrollLeft + row.clientWidth) {
        row.scrollLeft = Math.max(0, start - 24)
      }
    }
    const update = () => {
      const hidden = row.scrollWidth - row.clientWidth
      row.toggleAttribute('data-overflow-start', hidden > 1 && row.scrollLeft > 1)
      row.toggleAttribute('data-overflow-end', hidden > 1 && row.scrollLeft < hidden - 1)
    }
    update()
    row.addEventListener('scroll', update, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(row)
    return () => {
      row.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [currentRouteId, workspace, i18n.resolvedLanguage])

  return (
    <nav
      data-admin-page-navigation={workspace.id}
      aria-label={t('nav.workspaceNavigation', { workspace: t(workspace.titleKey) })}
      className="admin-page-navigation"
    >
      <div ref={destinationsRef} className="admin-page-destinations">
        {workspace.routes.map(route => (
          <Link
            key={route.id}
            to={route.href}
            onPointerEnter={() => prefetchAdminRoute(route.id)}
            onFocus={() => prefetchAdminRoute(route.id)}
            aria-current={route.id === currentRoute?.id ? 'page' : undefined}
            className="stripe-focus-ring admin-page-destination"
          >
            <span className="admin-page-destination-label" data-label={t(route.titleKey)}>{t(route.titleKey)}</span>
          </Link>
        ))}
      </div>
    </nav>
  )
}
