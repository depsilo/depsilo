import { useEffect, useId, useRef, type ComponentProps } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import AdminPage from '@/admin/components/AdminPage'
import { PanelEmpty } from '@/admin/components/PanelState'
import { getRouteHref } from '@/admin/routes'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useSession } from '@/lib/session'

/**
 * A route state inside the shell that has no page of its own (an unknown
 * address, a route the visitor may not open): the title in the page band,
 * then one panel saying why with the way back. The region takes focus so the
 * state is announced.
 */
export function ShellRouteState({ title, icon, hint, back, backTo, ...rest }: {
  title: string
  icon: ComponentProps<typeof PanelEmpty>['icon']
  hint: string
  back: string
  backTo: string
  'data-route-state'?: string
  'data-admin-access'?: string
}) {
  const titleId = useId()
  const region = useRef<HTMLElement>(null)
  useEffect(() => { region.current?.focus() }, [])
  return (
    <section ref={region} tabIndex={-1} aria-labelledby={titleId} className="programmatic-focus-target" {...rest}>
      {/* No sub-page tabs: an unknown address has none, and an operator who
          may not open a route may not open its siblings either. */}
      <AdminPage title={<span id={titleId}>{title}</span>} workspaceTabs={false} policyNotice={false}>
        <Card>
          <PanelEmpty
            className="min-h-40"
            icon={icon}
            title={hint}
            action={<Button render={<Link to={backTo} />} nativeButton={false} role="link">{back}</Button>}
          />
        </Card>
      </AdminPage>
    </section>
  )
}

/**
 * The one 404 for every path the app does not serve. Signed out it leads back
 * to Quick Start; signed in, to the Overview.
 */
export default function ShellNotFound() {
  const { t } = useTranslation()
  const signedIn = useSession().state === 'signed-in'
  const backId = signedIn ? 'dashboard' : 'quickStart'
  return (
    <ShellRouteState
      data-route-state="not-found"
      title={t('notFound.title')}
      icon="search"
      hint={t('notFound.hint')}
      back={t('notFound.back', { page: t(signedIn ? 'nav.workspaces.overview' : 'nav.quickStart') })}
      backTo={getRouteHref(backId)}
    />
  )
}
