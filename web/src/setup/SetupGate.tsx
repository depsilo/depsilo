import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import AdminPage from '@/admin/components/AdminPage'
import { Notice } from '@/admin/components/Notice'
import { GateRouteStates, ShellPageLoading } from '@/app/routeStateViews'
import { Button } from '@/components/ui/button'
import { lazyRoute } from '@/routing/lazyRoute'
import { setupStatusQuery } from './setupStatusQuery'

const SetupWizard = lazyRoute(() => import('./SetupWizard'))

function SetupChecking() {
  return <ShellPageLoading data-setup-gate-state="checking" />
}

function SetupUnavailable({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  const { t } = useTranslation()
  const titleId = useId()
  const errorRef = useRef<HTMLElement>(null)

  useEffect(() => {
    errorRef.current?.focus()
  }, [])

  return (
    <AdminPage title={false} workspaceTabs={false} policyNotice={false}>
      <section
        ref={errorRef}
        data-setup-gate-state="unavailable"
        role="alert"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="programmatic-focus-target mx-auto w-full max-w-[560px]"
      >
        <Notice
          tone="danger"
          role="none"
          title={<span id={titleId}>{t('setupGate.title')}</span>}
          action={(
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={retrying}
              aria-busy={retrying || undefined}
              onClick={onRetry}
            >
              {t(retrying ? 'setupGate.retrying' : 'setupGate.retry')}
            </Button>
          )}
        >
          {t('setupGate.hint')}
        </Notice>
      </section>
    </AdminPage>
  )
}

/**
 * The /admin subtree's first-run gate, inside the shell: the public pages
 * never pass through it, so they work before setup. Its checking and
 * unavailable states are panel states under the shared top bar.
 */
export default function SetupGate({ children }: { children: ReactNode }) {
  const [retrying, setRetrying] = useState(false)
  const status = useQuery(setupStatusQuery)
  const { refetch } = status
  // A cached "setup required" may be old: the sign-in button read it on a
  // public page, and setup may have finished elsewhere since. The gate asks
  // again once when it mounts, so a configured instance never shows the
  // wizard. A finished setup is final, so a cached "ready" stands.
  const [verified, setVerified] = useState(() => status.data?.kind !== 'setup-required')
  useEffect(() => {
    if (verified) return undefined
    let active = true
    void refetch().finally(() => { if (active) setVerified(true) })
    return () => { active = false }
  }, [verified, refetch])

  async function retry() {
    setRetrying(true)
    try {
      await status.refetch()
    } finally {
      setRetrying(false)
    }
  }

  if ((status.isPending || !verified) && !retrying) return <SetupChecking />

  if (status.isError || retrying || !status.data) {
    return (
      <SetupUnavailable
        retrying={retrying}
        onRetry={() => { void retry() }}
      />
    )
  }

  if (status.data.kind === 'setup-required') {
    return <GateRouteStates><SetupWizard status={status.data} /></GateRouteStates>
  }

  return <>{children}</>
}
