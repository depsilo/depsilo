/**
 * The app shell (direction B, "Control room"): a 48px sticky top bar over a
 * centred content column, for every page. The bar carries the brand and build
 * badge, the public pages (Quick Start, Status) as tabs, then, once signed
 * in, a divider and the six workspaces, and a right cluster (language, theme,
 * then sign-in, or instance management by role and the account menu). When the
 * row does not fit, or under 1024px with the workspaces, the tabs move into a
 * Sheet behind a menu button (useTopBarFit).
 */
import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useLocation, useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'

import SignInButton from '@/app/SignInButton'
import Icon from '@/components/Icon'
import LangToggle from '@/components/LangToggle'
import Logo from '@/components/Logo'
import StatusMark from '@/components/StatusMark'
import ThemeToggle from '@/components/ThemeToggle'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { authApi } from '@/lib/api'
import { serviceHealth, useServiceStats } from '@/lib/serviceStats'
import { announceSessionChange, clearPrivateQueries, SIGN_OUT_NAVIGATION_STATE, useSession, type Session } from '@/lib/session'
import { removeLocalStorage } from '@/lib/storage'
import { getRouteHref } from '../routes'
import AdminAccountMenu from './AdminAccountMenu'
import AdminNavigationSheet from './AdminNavigationSheet'
import AdminVersionBadge from './AdminVersionBadge'
import { useNavSections, type NavSection } from './adminNavSections'
import { useTopBarFit } from './useTopBarFit'
import '../admin-shell.css'

/**
 * The Status tab's 8px mark answers "is Depsilo serving" from the anonymous
 * stats poll; `degraded` (a mirror is unhealthy) still reads as serving.
 */
function ServiceStatusMark() {
  const { t } = useTranslation()
  const { data, isPending, isError } = useServiceStats()
  const health = serviceHealth(data)
  const unavailable = isError && !data
  const kind = isPending || unavailable ? 'unknown' : health === 'healthy' ? 'ok' : health === 'failed' ? 'down' : 'unknown'
  const label = isPending
    ? t('nav.service.checking')
    : unavailable
      ? t('nav.service.unavailable')
      : t(`nav.service.${health}`)
  return <StatusMark kind={kind} label={label} title={label} />
}

/**
 * One bar tab. A workspace tab names itself in a tooltip too, for the fit
 * level that shows its icon alone.
 */
function TopNavLink({ section, workspace = false }: { section: NavSection, workspace?: boolean }) {
  return (
    <Link
      to={section.href}
      data-admin-nav-group={section.id}
      data-admin-nav-workspace={workspace || undefined}
      title={workspace ? section.label : undefined}
      aria-current={section.ariaCurrent}
      className="admin-topnav-link stripe-focus-ring"
    >
      <Icon name={section.icon} size="sm" />
      <span className="admin-topnav-label" data-label={section.label}>{section.label}</span>
      {section.id === 'status' && <ServiceStatusMark />}
    </Link>
  )
}

/**
 * The account slot for a token whose principal is not known yet: a neutral
 * placeholder while `/auth/me` answers; when it failed without rejecting the
 * token, a small retry and a way to sign out on this device (the server is
 * not answering, so nothing is sent to it).
 */
function SessionSlot({ session, onSignOut }: { session: Session, onSignOut: () => void }) {
  const { t } = useTranslation()
  if (session.state === 'unverified') {
    return (
      <>
        <Button type="button" variant="ghost" size="sm" data-session-retry className="text-[var(--warn-text)]" onClick={session.retry}>
          <Icon name="warning" size="sm" />
          {t('session.unverified')}
        </Button>
        <Tooltip>
          <TooltipTrigger render={(
            <Button type="button" variant="ghost" size="icon" data-icon-button data-session-sign-out aria-label={t('session.signOutLocal')} onClick={onSignOut}>
              <Icon name="logout" size="sm" />
            </Button>
          )} />
          <TooltipContent>{t('session.signOutLocal')}</TooltipContent>
        </Tooltip>
      </>
    )
  }
  return <span data-session-pending aria-hidden="true" className="admin-avatar-placeholder" />
}

export default function MainLayout() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const [navOpen, setNavOpen] = useState(false)
  const firstSheetLinkRef = useRef<HTMLAnchorElement>(null)
  const barRef = useRef<HTMLElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const session = useSession()
  const signedIn = session.state === 'signed-in'
  const { isAdmin } = session
  const username = session.principal?.username
  const sections = useNavSections({ session: session.state, isAdmin })
  const { data: stats, isPending: statsPending } = useServiceStats()
  const version = stats?.service?.version

  useTopBarFit(barRef, rowRef, [i18n.language, version, username, isAdmin, session.state].join('|'), sections.management.length > 0)

  const handleLogout = async () => {
    setNavOpen(false)
    try { await authApi.logout() } catch { /* logout remains local when the server is unavailable */ }
    // Leave the management route first (committed synchronously), so its
    // sign-in gate never sees the signed-out session and redirects to Login.
    // The marked state lets an editor with unsaved work release the route.
    navigate(getRouteHref('quickStart'), { replace: true, flushSync: true, state: SIGN_OUT_NAVIGATION_STATE })
    removeLocalStorage('token')
    clearPrivateQueries(queryClient)
    announceSessionChange()
  }

  // An unverified session signs out locally: the token goes, a public page
  // stays where it is, and a management route leaves for Quick Start first
  // (as logout does), so its sign-in gate never bounces to Login.
  const handleLocalSignOut = () => {
    setNavOpen(false)
    if (location.pathname.startsWith('/admin')) {
      navigate(getRouteHref('quickStart'), { replace: true, flushSync: true, state: SIGN_OUT_NAVIGATION_STATE })
    }
    removeLocalStorage('token')
    clearPrivateQueries(queryClient)
    announceSessionChange()
  }

  return (
    <div
      data-admin-shell
      data-session={session.state}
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
              to={getRouteHref('quickStart')}
              aria-label={t('nav.home')}
              className="admin-brand-link stripe-focus-ring"
            >
              <Logo size={20} />
              <span className="admin-wordmark" aria-hidden="true">Depsilo</span>
            </Link>
            <AdminVersionBadge version={version} versionPending={statsPending} detailed={signedIn} />
          </div>
          <nav data-admin-nav data-admin-nav-surface="topbar" aria-label={t('nav.mainNavigation')} className="admin-topnav">
            {sections.public.map(section => <TopNavLink key={section.id} section={section} />)}
            {sections.management.length > 0 && <span data-admin-nav-divider aria-hidden="true" className="admin-topnav-divider" />}
            {sections.management.map(section => <TopNavLink key={section.id} section={section} workspace />)}
          </nav>
          <div data-admin-topbar-end className="admin-topbar-end">
            <LangToggle />
            <ThemeToggle />
            {sections.instance && (
              <Tooltip>
                <TooltipTrigger render={(
                  <Link
                    to={sections.instance.href}
                    data-admin-instance-link
                    aria-label={sections.instance.label}
                    aria-current={sections.instance.ariaCurrent}
                    className="admin-instance-link stripe-focus-ring"
                  >
                    <Icon name="settings" size="sm" />
                  </Link>
                )} />
                <TooltipContent>{sections.instance.label}</TooltipContent>
              </Tooltip>
            )}
            {signedIn
              ? <AdminAccountMenu username={username} isAdmin={isAdmin} onLogout={() => { void handleLogout() }} />
              : session.state === 'anonymous' ? <SignInButton /> : <SessionSlot session={session} onSignOut={handleLocalSignOut} />}
          </div>
        </div>
      </header>

      <AdminNavigationSheet
        open={navOpen}
        onOpenChange={setNavOpen}
        sections={sections}
        session={session}
        firstNavigationRef={firstSheetLinkRef}
        onLogout={() => { void handleLogout() }}
        onLocalSignOut={handleLocalSignOut}
      />

      <main id="admin-main" tabIndex={-1} data-admin-main className="admin-main programmatic-focus-target flex-1">
        <div data-admin-outlet className="admin-content">
          <Outlet />
        </div>
      </main>
    </div>
  )
}
