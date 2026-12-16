import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import AdminPage from '@/admin/components/AdminPage'
import { Notice } from '@/admin/components/Notice'
import { PanelLoading } from '@/admin/components/PanelState'
import Icon from '@/components/Icon'
import Logo from '@/components/Logo'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { RouteStateViewsContext, type RouteStateViews, type RouteSurface } from '@/routing/lazyRoute'

/**
 * The full-screen splash of a bare route (SSO completion) while its chunk
 * loads: the brand tile, the 15/20 wordmark and a 12/18 status line.
 */
function ShellSplash({ label, ...rest }: { label: string } & ComponentProps<'main'>) {
  return (
    <main
      aria-busy="true"
      className="grid min-h-screen place-items-center bg-[var(--background)] p-6"
      {...rest}
    >
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="flex min-h-12 items-center gap-3 text-[var(--foreground)]"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-md bg-[var(--brand-soft)] text-[var(--brand-text)]">
          <Logo size={26} />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-[family-name:var(--font-brand)] text-[15px] font-[600] leading-5">Depsilo</span>
          <span className="text-[12px] leading-[18px] text-[var(--muted-foreground)]">{label}</span>
        </span>
        <Icon
          name="progress_activity"
          size="sm"
          className="ml-2 shrink-0 animate-spin motion-reduce:animate-none text-[var(--muted-foreground)]"
        />
      </div>
    </main>
  )
}

/**
 * A page inside the shell that is not ready yet (its chunk, the session
 * check, the setup check): the page band over a loading panel, so the band
 * does not jump when the page lands.
 */
export function ShellPageLoading({ workspaceTabs = false, ...rest }: {
  /** Only a route whose chunk loads keeps its sub-page tabs; a gate has not decided yet whether the visitor may use them. */
  workspaceTabs?: boolean
  'data-route-state'?: string
  'data-admin-auth-state'?: string
  'data-setup-gate-state'?: string
}) {
  return (
    <div aria-busy="true" {...rest}>
      <AdminPage workspaceTabs={workspaceTabs} policyNotice={false}>
        <Card><PanelLoading rows={8} /></Card>
      </AdminPage>
    </div>
  )
}

export function ShellRouteLoading({ surface }: { surface: RouteSurface }) {
  const { t } = useTranslation()
  if (surface === 'page') return <ShellSplash data-route-state="loading" label={t('loading')} />
  return <ShellPageLoading data-route-state="loading" workspaceTabs />
}

/**
 * A lazy route that failed to load or render: a danger notice with the
 * reload button, under the page's band inside the shell, or centred with a
 * 16/24 title for a bare route. The region takes focus so the failure is
 * announced.
 */
export function ShellRouteFailure({ surface, workspaceTabs = true }: { surface: RouteSurface; workspaceTabs?: boolean }) {
  const { t } = useTranslation()
  const titleId = useId()
  const region = useRef<HTMLElement>(null)
  useEffect(() => { region.current?.focus() }, [])
  const reload = <Button type="button" variant="outline" size="sm" onClick={() => window.location.reload()}>{t('routeError.reload')}</Button>
  const regionProps = { ref: region, 'data-route-state': 'error', role: 'alert', 'aria-labelledby': titleId, tabIndex: -1 } as const

  if (surface === 'page') {
    return (
      <main className="grid min-h-screen place-items-center bg-[var(--background)] p-6">
        <section {...regionProps} className="programmatic-focus-target flex w-full max-w-[420px] flex-col gap-3">
          <h1 id={titleId} className="m-0 text-[16px] leading-6 font-semibold text-foreground">{t('routeError.title')}</h1>
          <Notice tone="danger" role="none" action={reload}>{t('routeError.hint')}</Notice>
        </section>
      </main>
    )
  }
  return (
    <AdminPage workspaceTabs={workspaceTabs} policyNotice={false}>
      <section {...regionProps} className="programmatic-focus-target">
        <Notice tone="danger" role="none" title={<span id={titleId}>{t('routeError.title')}</span>} action={reload}>
          {t('routeError.hint')}
        </Notice>
      </section>
    </AdminPage>
  )
}

const gateRouteStateViews: RouteStateViews = {
  Loading: () => <ShellPageLoading data-route-state="loading" />,
  Failure: ({ surface }) => <ShellRouteFailure surface={surface} workspaceTabs={false} />,
}

/**
 * Route states for a gate's own lazy view (first-run Setup): no sub-page
 * tabs, because the visitor may not open the page those tabs belong to yet,
 * and rendering them would warm its sibling chunks.
 */
export function GateRouteStates({ children }: { children: ReactNode }) {
  return <RouteStateViewsContext value={gateRouteStateViews}>{children}</RouteStateViewsContext>
}
