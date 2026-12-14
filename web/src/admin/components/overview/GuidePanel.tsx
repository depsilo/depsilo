import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { getAdminRouteHref } from '@/admin/routes'
import Icon from '@/components/Icon'
import StatusMark from '@/components/StatusMark'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

const STEPS = ['configure', 'request', 'verify'] as const

interface GuidePanelProps {
  /** `usage.state = never-used` (等待首次依赖下载) rather than no recent evidence (当前暂无请求). */
  firstUse: boolean
  /** Readiness failed: the guide's primary action steps back and a muted line points to the status (B2 holds the danger item). */
  blocked: boolean
  onOpenStatus: () => void
}

/**
 * B3, fresh only (spec §6 "Connection guide", brief §3.4 B3): it replaces the
 * KPI band and Traffic until the first request evidence arrives. The steps
 * state their progress in words; none is observable yet, so each reads 未完成
 * and the first is ringed as the next one.
 */
export default function GuidePanel({ firstUse, blocked, onOpenStatus }: GuidePanelProps) {
  const { t } = useTranslation()
  return (
    <Card render={<section aria-labelledby="ov-guide-title" />} data-dashboard-onboarding className="ov-panel">
      <div className="ov-guide">
        <div className="ov-guide-copy">
          <h2 id="ov-guide-title" className="ov-guide-title">{t(firstUse ? 'overview.firstDownload' : 'overview.noRecentRequests')}</h2>
          <p className="ov-guide-text">{t('overview.connectDescription')}</p>
          <div className="ov-guide-acts">
            <Button
              role="link"
              nativeButton={false}
              render={<Link to={getAdminRouteHref('connect')} />}
              variant={blocked ? 'outline' : 'default'}
              size="md"
            >
              {t('overview.connectClient')}
              <Icon name="arrow_forward" size="sm" />
            </Button>
            <Button role="link" nativeButton={false} render={<Link to="/" />} variant="ghost" size="md" className="text-[var(--brand-text)]">
              {t('overview.connectionDocs')}
              <Icon name="chevron_right" size="sm" />
            </Button>
          </div>
          {blocked && (
            <p className="ov-guide-blocked">
              {t('overview.connectionBlocked')}{' '}
              <button type="button" className="ov-inline-action" onClick={onOpenStatus}>{t('overview.viewStatus')}</button>
            </p>
          )}
        </div>
        <ol className="ov-steps" aria-label={t('overview.connectionMilestones')}>
          {STEPS.map((step, index) => (
            <li key={step} className="ov-step" data-next={index === 0 || undefined}>
              <span className="ov-step-n" aria-hidden="true">{index + 1}</span>
              <span className="ov-step-state">
                <StatusMark kind="unknown" className={index === 0 ? 'ov-step-mark-next' : undefined} />
                {t('overview.stepPending')}
              </span>
              <span className="ov-step-t">{t(`overview.connectSteps.${step}.title`)}</span>
              <span className="ov-step-h">{t(`overview.connectSteps.${step}.hint`)}</span>
            </li>
          ))}
        </ol>
      </div>
    </Card>
  )
}
