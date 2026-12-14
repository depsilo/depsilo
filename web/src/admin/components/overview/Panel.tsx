import type { ComponentProps, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import Icon from '@/components/Icon'
import QueryErrorState from '@/components/QueryErrorState'
import { Badge } from '@/components/ui/badge'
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

/** The neutral scope chip of a panel header (`--chip` fill, 12/18 500, tabular). */
export function PanelChip({ children, tone }: { children: ReactNode; tone?: 'warning' | 'danger' }) {
  const variant = tone === 'danger' ? 'destructive' : tone === 'warning' ? 'warning' : 'neutral'
  return <Badge variant={variant} className="ov-chip tabular-nums">{children}</Badge>
}

/** The header action: 12/18 500 accent text and a 14px chevron. */
export function PanelLink({ to, children, onClick }: { to: string; children: ReactNode; onClick?: () => void }) {
  return (
    <Link to={to} onClick={onClick} className="ov-link">
      {children}
      <Icon name="chevron_right" size="sm" />
    </Link>
  )
}

/** A failed initial read inside a panel body (R-IA-10). `message` overrides the generic phrase. */
export function PanelError({ failure, message }: { failure: PanelFailure; message?: string }) {
  const { t } = useTranslation()
  return (
    <div className="ov-panel-error" data-query-state="error">
      <QueryErrorState
        message={failure.permission ? t('common.permissionDenied') : (message ?? t('overview.statisticsUnavailable'))}
        onRetry={failure.onRetry}
      />
    </div>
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
