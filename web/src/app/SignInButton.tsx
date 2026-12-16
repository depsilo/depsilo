import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'

import { ADMIN_LOGIN_PATH, getAdminRouteHref } from '@/admin/routes'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { setupStatusQuery } from '@/setup/setupStatusQuery'

interface SignInButtonProps {
  onNavigate?: () => void
  /** In the navigation Sheet: the button sits under a rule, full width. */
  inSheet?: boolean
}

/**
 * The signed-out end of the top bar. Before the first administrator exists it
 * reads 完成初始设置 and opens /admin, where SetupGate shows the wizard;
 * otherwise it opens sign-in. It is left out on the page it would open (the
 * sign-in form, or the wizard SetupGate shows on every /admin path), where it
 * would only repeat the form's own submit. It is rendered only without a
 * token, so the anonymous setup-status read never runs for a session.
 */
export default function SignInButton({ onNavigate, inSheet }: SignInButtonProps) {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const setup = useQuery(setupStatusQuery)
  const needsSetup = setup.data?.kind === 'setup-required'
  const path = pathname.toLowerCase().replace(/(.)\/+$/, '$1')
  const onAdminPath = path === '/admin' || path.startsWith('/admin/')
  if (path === ADMIN_LOGIN_PATH || (needsSetup && onAdminPath)) return null

  const button = (
    <Button
      size="sm"
      variant={needsSetup ? 'default' : 'outline'}
      data-sign-in
      data-needs-setup={needsSetup || undefined}
      nativeButton={false}
      role="link"
      render={<Link to={needsSetup ? getAdminRouteHref('dashboard') : ADMIN_LOGIN_PATH} onClick={onNavigate} />}
    >
      <Icon name="login" size="sm" />
      {t(needsSetup ? 'nav.finishSetup' : 'nav.signIn')}
    </Button>
  )
  return inSheet ? (
    <div data-admin-sheet-sign-in className="mt-1 px-0.5 pt-2 shadow-[inset_0_1px_0_var(--divider)] [&>*]:w-full">
      {button}
    </div>
  ) : button
}
