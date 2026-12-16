import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { ADMIN_LOGIN_PATH, getAdminRouteHref } from '@/admin/routes'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { setupStatusQuery } from '@/setup/setupStatusQuery'

/**
 * The signed-out end of the top bar. Before the first administrator exists it
 * reads 完成初始设置 and opens /admin, where SetupGate shows the wizard;
 * otherwise it opens sign-in. It is rendered only without a token, so the
 * anonymous setup-status read never runs for a session.
 */
export default function SignInButton({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation()
  const setup = useQuery(setupStatusQuery)
  const needsSetup = setup.data?.kind === 'setup-required'
  return (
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
}
