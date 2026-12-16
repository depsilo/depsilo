import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { getAdminRouteHref, VERIFY_CLIENT_HREF } from '@/admin/routes'
import Icon from '@/components/Icon'
import type { DashboardRange } from '@/lib/adminApi.types'
import type { NoticeLine, NoticeTarget } from '@/lib/overviewState'

import { useResolveText } from './format'

function NoticeActionControl({ target, label, onRange, onRetry }: {
  target: NoticeTarget
  label: string
  onRange: (range: DashboardRange) => void
  onRetry: () => void
}) {
  if (target.kind === 'route') {
    const href = target.route === 'verifyClient' ? VERIFY_CLIENT_HREF : `${getAdminRouteHref('accessLogs')}${target.search ?? ''}`
    return <Link className="ov-link" to={href}>{label}<Icon name="chevron_right" size="sm" /></Link>
  }
  const onClick = target.kind === 'range' ? () => onRange(target.range) : onRetry
  return <button type="button" className="ov-inline-action" onClick={onClick}>{label}</button>
}

interface ContextLineProps {
  line: NoticeLine
  /** The B2 compact or unconfirmed line (AttentionLine), when B2 is not a panel. */
  attention: ReactNode
  baseline: string | null
  onRange: (range: DashboardRange) => void
  onRetry: () => void
}

/**
 * B1 and the B2 info line (spec §6 "Context line" and "Notice line"): one
 * 24px line above the KPI band; left the scope segment and at most one state
 * notice with one action, or the info-only attention line; right the delta
 * baseline. When both B1 and B2 have a line, B1 reads first on its own row.
 */
export default function ContextLine({ line, attention, baseline, onRange, onRetry }: ContextLineProps) {
  const { t } = useTranslation()
  const text = useResolveText()
  const { scope, notice } = line
  const hasNotice = Boolean(scope || notice)
  if (!hasNotice && !attention && !baseline) return null

  const noticeEl = hasNotice && (
    <div
      className="ov-notice"
      role="status"
      data-tone={notice?.tone}
      data-notice={notice?.kind}
      data-dashboard-empty-period={notice?.kind === 'empty-period' || undefined}
    >
      {scope && (
        <span className="ov-notice-scope" data-dashboard-all-time={scope.key === 'overview.allTimeSince' || undefined}>
          {text(scope)}
        </span>
      )}
      {scope && notice && <span className="ov-sep" aria-hidden="true">·</span>}
      {notice && (
        <>
          <Icon name={notice.tone === 'warning' ? 'warning' : 'info'} size="sm" />
          <span className="ov-notice-msg">{text(notice.text)}</span>
          {notice.action && <NoticeActionControl target={notice.action.target} label={t(notice.action.labelKey)} onRange={onRange} onRetry={onRetry} />}
        </>
      )}
    </div>
  )
  const baseEl = baseline && <span className="ov-ctx-base">{baseline}</span>

  if (noticeEl && attention) {
    return (
      <>
        <div className="ov-ctx" data-ov-context>{noticeEl}</div>
        <div className="ov-ctx" data-ov-context>{attention}{baseEl}</div>
      </>
    )
  }
  return <div className="ov-ctx" data-ov-context>{noticeEl || attention}{baseEl}</div>
}
