import type { RefObject } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import LangToggle from '@/components/LangToggle'
import Logo from '@/components/Logo'
import ThemeToggle from '@/components/ThemeToggle'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { getAdminRouteHref } from '../routes'
import type { AdminNavSection } from './adminNavSections'

interface AdminNavigationSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  sections: AdminNavSection[]
  instance?: AdminNavSection
  username?: string
  isAdmin: boolean
  firstNavigationRef: RefObject<HTMLAnchorElement | null>
  onLogout: () => void
}

/**
 * The top bar's navigation at narrow widths: the workspaces, then the
 * language and theme controls, instance management, the portal link, the
 * account page and sign-out.
 * Closing it (Escape, the close button, a link) returns focus to the menu button.
 */
export default function AdminNavigationSheet({
  open,
  onOpenChange,
  sections,
  instance,
  username,
  isAdmin,
  firstNavigationRef,
  onLogout,
}: AdminNavigationSheetProps) {
  const { t } = useTranslation()
  const close = () => onOpenChange(false)
  const preferredFocusId = sections.find(section => section.active)?.id ?? sections[0]?.id
  const linkClass = 'admin-sheet-link stripe-focus-ring'

  return (
    <Sheet open={open} onOpenChange={onOpenChange} modal>
      <SheetContent side="left" initialFocus={firstNavigationRef} finalFocus className="gap-0">
        <SheetTitle className="sr-only">{t('nav.adminNavigation')}</SheetTitle>
        <div id="admin-mobile-navigation" className="flex h-full min-h-0 flex-col overflow-hidden">
          <div className="flex h-14 shrink-0 items-center gap-2 pl-4 pr-14 shadow-[inset_0_-1px_0_var(--divider)] forced-colors:border-b forced-colors:border-[CanvasText]">
            <Logo size={20} />
            <span className="admin-wordmark">Depsilo</span>
          </div>
          <nav
            data-admin-nav
            data-admin-nav-surface="drawer"
            aria-label={t('nav.adminNavigation')}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
          >
            <div className="flex flex-col gap-0.5">
              {sections.map(section => (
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
              ))}
            </div>
          </nav>
          <div className="flex shrink-0 flex-col gap-0.5 p-2 shadow-[inset_0_1px_0_var(--divider)] forced-colors:border-t forced-colors:border-[CanvasText]">
            <div data-admin-preferences className="flex items-center gap-1">
              <LangToggle variant="admin" />
              <ThemeToggle labeled variant="admin" />
            </div>
            {instance && (
              <Link to={instance.href} onClick={close} aria-current={instance.ariaCurrent} className={linkClass}>
                <Icon name="settings" size="sm" />
                <span>{instance.label}</span>
              </Link>
            )}
            <Link to="/" onClick={close} className={linkClass}>
              <Icon name="arrow_outward" size="sm" />
              <span>{t('nav.portal')}</span>
            </Link>
            <div data-admin-sheet-account className="mt-1 px-2.5 pb-1 pt-2 shadow-[inset_0_1px_0_var(--divider)]">
              <p className="truncate text-[13px] font-[600] leading-5 text-foreground">{username}</p>
              <p className="text-[12px] leading-[18px] text-muted-foreground">
                {isAdmin ? t('nav.admin') : t('nav.readonly')}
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
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
