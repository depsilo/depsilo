import type { ComponentProps, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { PanelChip as SharedPanelChip, PanelLink as SharedPanelLink } from '@/admin/components/AdminPanel'
import { PanelError as SharedPanelError } from '@/admin/components/PanelState'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

import type { PanelFailure } from './types'

interface PanelProps extends Omit<ComponentProps<'section'>, 'title'> {
  /** Panel title (14/20 600); also the section's accessible name. */
  title: string
  /** One scope chip (`24 小时`, `实时`, `13 在用 · 15 备用`). */
  chip?: ReactNode
  /** Legend or other header content between the chip and the action. */
  extra?: ReactNode
  /** One action link (PanelLink). */
  action?: ReactNode
  /** Tables: no body padding, the ruled head sits under the header bar. */
  flush?: boolean
  bodyClassName?: string
}

/**
 * An Overview panel (spec §6 "Panel"): Card with the 36px header bar, body
 * padding 8 12 12 (0 when flush), content top-aligned with slack at the
 * bottom. It fills its grid slot, so panels sharing a row share both edges.
 */
export function Panel({ title, chip, extra, action, flush, className, bodyClassName, children, ...rest }: PanelProps) {
  return (
    <Card render={<section aria-label={title} {...rest} />} className={cn('ov-panel', className)}>
      <CardHeader className="ov-panel-head">
        <CardTitle>{title}</CardTitle>
        {chip}
        {extra}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent flush={flush} className={bodyClassName}>{children}</CardContent>
    </Card>
  )
}

/**
 * The scope chip of a panel header: the Admin's PanelChip. `.ov-chip` stays
 * because the activity panel's tests find the chip by it. It is the first
 * part of the header bar to give way: its text ends in an ellipsis before
 * the title is cut (overview.css).
 */
export function PanelChip({ children, tone }: { children: ReactNode; tone?: 'warning' | 'danger' }) {
  return <SharedPanelChip tone={tone} className="ov-chip"><span className="ov-chip-text">{children}</span></SharedPanelChip>
}

/**
 * The header action: the Admin's PanelLink. `.ov-link` keeps it with the
 * Overview's other text links, which the Attention rows restyle.
 */
export function PanelLink({ to, children, onClick }: { to: string; children: ReactNode; onClick?: () => void }) {
  return <SharedPanelLink to={to} onClick={onClick} className="ov-link">{children}</SharedPanelLink>
}

/**
 * A failed initial read inside a panel body (R-IA-10): the Admin's PanelError
 * (a danger Notice with Retry). `message` overrides the generic phrase.
 */
export function PanelError({ failure, message }: { failure: PanelFailure; message?: string }) {
  const { t } = useTranslation()
  return (
    <SharedPanelError
      className="ov-panel-error"
      message={failure.permission ? t('common.permissionDenied') : (message ?? t('overview.statisticsUnavailable'))}
      onRetry={failure.onRetry}
    />
  )
}

/** Skeleton rows at loaded geometry (R-STATE-5): `rows` lines of the row height. */
export function PanelSkeletonRows({ rows, className }: { rows: number; className?: string }) {
  return (
    <div className={cn('ov-skeleton-rows', className)} aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => <Skeleton key={index} className="ov-skeleton-row" />)}
    </div>
  )
}
