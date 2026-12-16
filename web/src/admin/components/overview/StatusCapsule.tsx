import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import type { StatusCapsule as CapsuleModel } from '@/lib/overviewState'
import { resolveText } from '@/lib/textRef'

const ICONS = { ok: 'check_circle', warning: 'warning', danger: 'cancel', neutral: 'progress_activity' } as const

interface StatusCapsuleProps {
  capsule: CapsuleModel
  /** ServiceHealth for `data-health` (e2e), or 'loading' while checking. */
  health: string
  open: boolean
  onOpen: () => void
}

/**
 * B0 status capsule (R-HDR-3): the page's only all-clear and its open-item
 * count, always tinted. Its visible text is its accessible name; it opens the
 * status dialog (OWNER Q11), which holds the four basic checks. Its tooltip
 * says it counts what needs attention, not whether Depsilo is reachable: the
 * Status tab's mark answers that, and reads a degraded mirror as serving.
 */
export default function StatusCapsule({ capsule, health, open, onOpen }: StatusCapsuleProps) {
  const { t } = useTranslation()
  const label = resolveText(capsule.label, t) + (capsule.isolated ? ` · ${resolveText(capsule.isolated, t)}` : '')
  const pending = capsule.tone === 'neutral'
  return (
    <button
      type="button"
      className="ov-capsule"
      data-tone={capsule.tone}
      data-dashboard-status
      data-query-key="now"
      data-health={health}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-busy={pending || undefined}
      title={`${label}\n${t('overview.capsuleScope')}`}
      onClick={onOpen}
    >
      <Icon name={ICONS[capsule.tone]} size="sm" className={pending ? 'motion-safe:animate-spin' : undefined} />
      <span className="ov-capsule-text">{label}</span>
    </button>
  )
}
