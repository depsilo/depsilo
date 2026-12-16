import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { PanelLoading } from '@/admin/components/PanelState'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import type { OnboardingSession } from '@/lib/onboarding'
import { lazyRoute, RouteStateViewsContext, type RouteStateViews } from '@/routing/lazyRoute'

import StepHeading from './StepHeading'
import type { VerifyClient } from './verifyTarget'

// Signed-in only: the chunk (and its Admin reads) loads when the step opens.
const VerifyStep = lazyRoute(() => import('./verify/VerifyStep'))

const stepStateViews: RouteStateViews = {
  Loading: () => <div aria-busy="true"><PanelLoading rows={3} /></div>,
  Failure: function StepFailure() {
    const { t } = useTranslation()
    return (
      <Notice
        tone="danger"
        data-route-state="error"
        action={<Button type="button" variant="outline" size="sm" onClick={() => window.location.reload()}>{t('routeError.reload')}</Button>}
      >
        {t('quickstart.verify.loadError')}
      </Notice>
    )
  },
}

interface Props {
  number: number
  client: VerifyClient
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Scrolled into view on first render (`/?verify=1`, or a reload during a check). */
  reveal: boolean
  restored: OnboardingSession | null
}

/**
 * 验证首个请求, the guide's last step for signed-in users: a disclosure whose
 * body (the check) loads and starts observing only while it is open, so
 * reading Quick Start never polls the onboarding status. The pane keeps it
 * open across manager tabs.
 */
export default function VerifyDisclosure({ number, client, open, onOpenChange, reveal, restored }: Props) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDetailsElement>(null)
  const revealed = useRef(false)
  useEffect(() => {
    if (!reveal || revealed.current) return
    revealed.current = true
    ref.current?.scrollIntoView({ block: 'start' })
  }, [reveal])
  return (
    <details
      ref={ref}
      open={open}
      onToggle={event => { if (event.currentTarget.open !== open) onOpenChange(event.currentTarget.open) }}
      data-quickstart-verify
      className="config-disclosure qs-step qs-step-disclosure"
    >
      <summary className="qs-step-summary list-none">
        <StepHeading inline number={number} title={t('quickstart.verify.title')} description={t('quickstart.verify.subtitle')} />
        <span className="disclosure-chevron inline-flex"><Icon name="expand_more" size="sm" /></span>
      </summary>
      {open && (
        <div className="qs-step-body">
          <RouteStateViewsContext value={stepStateViews}>
            <VerifyStep client={client} restored={restored} />
          </RouteStateViewsContext>
        </div>
      )}
    </details>
  )
}
