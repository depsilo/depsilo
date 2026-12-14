/**
 * The Admin shell (direction B, "Control room"): a 48px sticky top bar over a
 * centred content column. The bar carries the brand and build badge, the six
 * workspaces as tabs, and a right cluster (portal link, language, theme,
 * instance management by role, account). When the row does not fit, or under
 * 1024px, the tabs move into a Sheet behind a menu button (useTopBarFit).
 */
import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import LangToggle from '@/components/LangToggle'
import Logo from '@/components/Logo'
import ThemeToggle from '@/components/ThemeToggle'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { usePrincipal } from '@/hooks/usePrincipal'
import { authApi, statsApi } from '@/lib/api'
import { removeLocalStorage } from '@/lib/storage'
import { getAdminRouteHref } from '../routes'
import AdminAccountMenu from './AdminAccountMenu'
import AdminNavigationSheet from './AdminNavigationSheet'
import AdminVersionBadge from './AdminVersionBadge'
import { useAdminNavSections } from './adminNavSections'
import { useTopBarFit } from './useTopBarFit'
import '../admin-shell.css'

export default function MainLayout() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [navOpen, setNavOpen] = useState(false)
  const firstSheetLinkRef = useRef<HTMLAnchorElement>(null)
  const barRef = useRef<HTMLElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const { principal } = usePrincipal()
  const { sections, instance } = useAdminNavSections()
  const username = principal?.username
  const isAdmin = principal?.role === 'admin'

  const { data: stats } = useQuery<{ service: { version: string; status: string } }>({
    queryKey: ['stats-status'],
    queryFn: async ({ signal }) => (await statsApi.getStats({ signal })).data,
    refetchInterval: 30000,
    staleTime: 30000,
  })
  const version = stats?.service?.version

  useTopBarFit(barRef, rowRef, [i18n.language, version, username, isAdmin].join('|'))

  const handleLogout = async () => {
    setNavOpen(false)
    try { await authApi.logout() } catch { /* logout remains local when the server is unavailable */ }
    removeLocalStorage('token')
    queryClient.clear()
    navigate('/admin/login', { replace: true })
  }

  return (
    <div
      data-admin-shell
      className="relative z-[1] flex min-h-screen flex-col bg-background"
    >
      <a href="#admin-main" className="admin-skip-link stripe-focus-ring">{t('nav.skipToContent')}</a>
      <header ref={barRef} data-admin-topbar className="admin-topbar">
        <div ref={rowRef} className="admin-topbar-row">
          <Button
            variant="ghost"
            size="icon"
            type="button"
            data-admin-nav-trigger
            className="admin-menu-button text-muted-foreground"
            onClick={() => setNavOpen(true)}
            aria-label={t('nav.openNavigation')}
            aria-expanded={navOpen}
            aria-controls={navOpen ? 'admin-mobile-navigation' : undefined}
          >
            <Icon name="menu" size="sm" />
          </Button>
          <div className="admin-brand">
            <Link
              data-admin-brand-link
              to={getAdminRouteHref('dashboard')}
              aria-label={t('nav.adminHome')}
              className="admin-brand-link stripe-focus-ring"
            >
              <Logo size={20} />
              <span className="admin-wordmark" aria-hidden="true">Depsilo</span>
            </Link>
            <AdminVersionBadge version={version} />
          </div>
          <nav data-admin-nav data-admin-nav-surface="topbar" aria-label={t('nav.adminNavigation')} className="admin-topnav">
            {sections.map(section => (
              <Link
                key={section.id}
                to={section.href}
                data-admin-nav-group={section.id}
                aria-current={section.ariaCurrent}
                className="admin-topnav-link stripe-focus-ring"
              >
                <Icon name={section.icon} size="sm" />
                <span className="admin-topnav-label" data-label={section.label}>{section.label}</span>
              </Link>
            ))}
          </nav>
          <div data-admin-topbar-end className="admin-topbar-end">
            <Link to="/" data-admin-portal-link aria-label={t('nav.portal')} className="admin-portal-link stripe-focus-ring">
              <span className="admin-portal-label">{t('nav.portal')}</span>
              <Icon name="arrow_outward" size="sm" />
            </Link>
            <LangToggle variant="admin" />
            <ThemeToggle variant="admin" />
            {isAdmin && (
              <Tooltip>
                <TooltipTrigger render={(
                  <Link
                    to={instance.href}
                    data-admin-instance-link
                    aria-label={instance.label}
                    aria-current={instance.ariaCurrent}
                    className="admin-instance-link stripe-focus-ring"
                  >
                    <Icon name="settings" size="sm" />
                  </Link>
                )} />
                <TooltipContent>{instance.label}</TooltipContent>
              </Tooltip>
            )}
            <AdminAccountMenu username={username} isAdmin={isAdmin} onLogout={() => { void handleLogout() }} />
          </div>
        </div>
      </header>

      <AdminNavigationSheet
        open={navOpen}
        onOpenChange={setNavOpen}
        sections={sections}
        instance={isAdmin ? instance : undefined}
        username={username}
        isAdmin={isAdmin}
        firstNavigationRef={firstSheetLinkRef}
        onLogout={() => { void handleLogout() }}
      />

      <main id="admin-main" tabIndex={-1} data-admin-main className="admin-main programmatic-focus-target flex-1">
        <div data-admin-outlet className="admin-content">
          <Outlet />
        </div>
      </main>
    </div>
  )
}
