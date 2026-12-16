import type { RefObject } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import SignInButton from '@/app/SignInButton'
import Icon from '@/components/Icon'
import LangToggle from '@/components/LangToggle'
import Logo from '@/components/Logo'
import ThemeToggle from '@/components/ThemeToggle'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import type { Session } from '@/lib/session'
import { getAdminRouteHref } from '../routes'
import type { NavSection, NavSections } from './adminNavSections'

interface AdminNavigationSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  sections: NavSections
  session: Session
  firstNavigationRef: RefObject<HTMLAnchorElement | null>
  onLogout: () => void
  /** Signs out on this device while the session cannot be checked. */
  onLocalSignOut: () => void
}

/**
 * The top bar's navigation at narrow widths: the public pages, a divider and
 * the workspaces, then the language and theme controls, instance management,
 * the account page and sign-out. Signed out it lists the public pages and
 * sign-in. Closing it (Escape, the close button, a link) returns focus to the
 * menu button.
 */
export default function AdminNavigationSheet({
  open,
  onOpenChange,
  sections,
  session,
  firstNavigationRef,
  onLogout,
  onLocalSignOut,
}: AdminNavigationSheetProps) {
  const { t } = useTranslation()
  const close = () => onOpenChange(false)
  const all = [...sections.public, ...sections.management]
  const preferredFocusId = all.find(section => section.active)?.id ?? all[0]?.id
  const linkClass = 'admin-sheet-link stripe-focus-ring'
  const signedIn = session.state === 'signed-in'
  const navLink = (section: NavSection) => (
    <Link
      key={section.id}
      ref={section.id === preferredFocusId ? firstNavigationRef : undefined}
      to={section.href}
      onClick={close}
      data-admin-nav-group={section.id}
      aria-current={section.ariaCurrent}
      className={linkClass}
    >
      <Icon name={section.icon} size="sm" />
      <span className="min-w-0 truncate">{section.label}</span>
    </Link>
  )

  return (
    <Sheet open={open} onOpenChange={onOpenChange} modal>
      <SheetContent side="left" initialFocus={firstNavigationRef} finalFocus className="gap-0">
        <SheetTitle className="sr-only">{t('nav.mainNavigation')}</SheetTitle>
        <div id="admin-mobile-navigation" className="flex h-full min-h-0 flex-col overflow-hidden">
          <div className="flex h-14 shrink-0 items-center gap-2 pl-4 pr-14 shadow-[inset_0_-1px_0_var(--divider)] forced-colors:border-b forced-colors:border-[CanvasText]">
            <Logo size={20} />
            <span className="admin-wordmark">Depsilo</span>
          </div>
          <nav
            data-admin-nav
            data-admin-nav-surface="drawer"
            aria-label={t('nav.mainNavigation')}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
          >
            <div className="flex flex-col gap-0.5">
              {sections.public.map(navLink)}
              {sections.management.length > 0 && (
                <span data-admin-nav-divider aria-hidden="true" className="mx-2.5 my-1 h-px bg-[var(--divider)]" />
              )}
              {sections.management.map(navLink)}
            </div>
          </nav>
          <div className="flex shrink-0 flex-col gap-0.5 p-2 shadow-[inset_0_1px_0_var(--divider)] forced-colors:border-t forced-colors:border-[CanvasText]">
            <div data-admin-preferences className="flex items-center gap-1">
              <LangToggle />
              <ThemeToggle labeled />
            </div>
            {sections.instance && (
              <Link to={sections.instance.href} onClick={close} aria-current={sections.instance.ariaCurrent} className={linkClass}>
                <Icon name="settings" size="sm" />
                <span>{sections.instance.label}</span>
              </Link>
            )}
            {signedIn ? (
              <>
                <div data-admin-sheet-account className="mt-1 px-2.5 pb-1 pt-2 shadow-[inset_0_1px_0_var(--divider)]">
                  <p className="truncate text-[13px] font-[600] leading-5 text-foreground">{session.principal?.username}</p>
                  <p className="text-[12px] leading-[18px] text-muted-foreground">
                    {session.isAdmin ? t('nav.admin') : t('nav.readonly')}
                  </p>
                </div>
                <Link to={getAdminRouteHref('account')} onClick={close} className={linkClass}>
                  <Icon name="person" size="sm" />
                  <span>{t('account.title')}</span>
                </Link>
                <button type="button" onClick={onLogout} className={`${linkClass} w-full cursor-pointer border-0 bg-transparent text-left`}>
                  <Icon name="logout" size="sm" />
                  <span>{t('nav.logout')}</span>
                </button>
              </>
            ) : session.state === 'unverified' ? (
              <>
                <button type="button" data-session-retry onClick={session.retry} className={`${linkClass} w-full cursor-pointer border-0 bg-transparent text-left text-[var(--warn-text)]`}>
                  <Icon name="warning" size="sm" />
                  <span>{t('session.unverified')}</span>
                </button>
                <button type="button" data-session-sign-out onClick={onLocalSignOut} className={`${linkClass} w-full cursor-pointer border-0 bg-transparent text-left`}>
                  <Icon name="logout" size="sm" />
                  <span>{t('session.signOutLocal')}</span>
                </button>
              </>
            ) : session.state === 'anonymous' && <SignInButton onNavigate={close} inSheet />}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
