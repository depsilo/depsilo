import { useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { getAdminRouteHref } from '../routes'

interface AdminAccountMenuProps {
  username?: string
  isAdmin: boolean
  onLogout: () => void
}

/** First letter of the username for the avatar disc. */
function avatarInitial(username?: string): string {
  return username?.trim()[0]?.toUpperCase() || 'A'
}

/**
 * The account disc at the end of the top bar. It opens a small panel with the
 * signed-in name and role, the account page and sign-out. Escape or a click
 * outside closes it and focus returns to the disc (Base UI Popover).
 */
export default function AdminAccountMenu({ username, isAdmin, onLogout }: AdminAccountMenuProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const role = isAdmin ? t('nav.admin') : t('nav.readonly')
  const menuName = t('nav.accountMenu', { username: username ?? '' })

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        data-admin-account-trigger
        className="admin-avatar-button stripe-focus-ring"
        aria-label={menuName}
      >
        <span className="admin-avatar" aria-hidden="true">{avatarInitial(username)}</span>
      </PopoverTrigger>
      <PopoverContent
        data-admin-account-menu
        aria-label={menuName}
        align="end"
        sideOffset={8}
        className="w-60 p-1 text-[13px] leading-5"
      >
        <div className="px-2.5 pb-2 pt-1.5">
          <p className="truncate text-[13px] font-[600] leading-5 text-foreground">{username}</p>
          <p className="text-[12px] leading-[18px] text-muted-foreground">{role}</p>
        </div>
        <div className="my-1 border-t border-divider" aria-hidden="true" />
        <Link
          to={getAdminRouteHref('account')}
          onClick={() => setOpen(false)}
          className="admin-sheet-link stripe-focus-ring"
        >
          <Icon name="person" size="sm" />
          <span>{t('account.title')}</span>
        </Link>
        <button
          type="button"
          data-admin-logout
          onClick={() => {
            setOpen(false)
            onLogout()
          }}
          className="admin-sheet-link stripe-focus-ring w-full cursor-pointer border-0 bg-transparent text-left"
        >
          <Icon name="logout" size="sm" />
          <span>{t('nav.logout')}</span>
        </button>
      </PopoverContent>
    </Popover>
  )
}
