import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import Icon, { type IconName } from '@/components/Icon'

interface MethodRowProps {
  icon: IconName
  /** The method's name, an h3 (specs find a method by its heading). */
  name: ReactNode
  /** Badges with words: 本次登录, 已绑定, 可用 … */
  badges?: ReactNode
  /** The row's one action, right (bind, unlink). */
  action?: ReactNode
  /** Lines under the name: the bound identity, why it is unavailable, what it means. */
  children?: ReactNode
  /** Accessible name of the details disclosure, and its lines. */
  detailsLabel?: string
  details?: ReactNode
}

/**
 * One login method as a ruled row (recipe B rows): icon, name 13/20 600,
 * badges, action right; then 12/18 muted lines, and a 查看详情 disclosure
 * for the source id, session length and binding times.
 */
export default function MethodRow({ icon, name, badges, action, children, detailsLabel, details }: MethodRowProps) {
  const { t } = useTranslation()
  return (
    <li className="acct-row">
      <div className="acct-row-head">
        <Icon name={icon} size="sm" className="acct-row-icon" />
        <h3 className="acct-row-name">{name}</h3>
        {badges && <span className="acct-row-badges">{badges}</span>}
        {action && <span className="acct-row-action">{action}</span>}
      </div>
      {children && <div className="acct-row-body">{children}</div>}
      {details && (
        <details className="acct-details group">
          <summary aria-label={detailsLabel} className="acct-details-summary">
            {t('account.methodDetails')}
            <Icon name="expand_more" size="sm" className="group-open:rotate-180" />
          </summary>
          <div className="acct-details-body">{details}</div>
        </details>
      )}
    </li>
  )
}
