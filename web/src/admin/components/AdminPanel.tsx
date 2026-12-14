import { useId, type ComponentProps, type ReactNode } from 'react'
import { Link } from 'react-router'

import Icon from '@/components/Icon'
import { Badge } from '@/components/ui/badge'
import { Card, CardAction, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { cn } from '@/lib/utils'

import './admin-parts.css'

export interface AdminPanelProps extends Omit<ComponentProps<'section'>, 'title'> {
  /** Panel title (14/20 600 in the 36px header bar); it also names the section. */
  title: ReactNode
  /** One scope or count chip after the title (PanelChip). */
  chip?: ReactNode
  /** Legend, status or other quiet header content between the chip and the action. */
  extra?: ReactNode
  /** The header's one action, pushed right: a PanelLink or an xs/sm button. */
  action?: ReactNode
  /** Tables and lists: no body padding, so a table's head sits under the header bar. */
  flush?: boolean
  /** A 44px footer under the body with an inset rule (pagination, totals, form actions). */
  footer?: ReactNode
  bodyClassName?: string
}

/**
 * The Admin panel (spec §6 "Panel"): Card with the 36px header bar (44 on
 * touch), title, optional chip, extra and one action; body padding 8 12 12,
 * or none when `flush`. It fills its grid slot, so panels in a row share
 * both edges. The Overview's own Panel (overview/Panel.tsx) draws the same
 * anatomy; this is the one every other Admin page uses.
 */
export function AdminPanel({
  title,
  chip,
  extra,
  action,
  flush,
  footer,
  className,
  bodyClassName,
  children,
  ...rest
}: AdminPanelProps) {
  const titleId = useId()
  return (
    <Card
      render={<section aria-labelledby={titleId} {...rest} />}
      data-admin-panel
      className={cn('admin-panel', className)}
    >
      <CardHeader className="admin-panel-head">
        <CardTitle id={titleId} className="min-w-0 truncate">{title}</CardTitle>
        {chip}
        {extra}
        {action && <CardAction>{action}</CardAction>}
      </CardHeader>
      <CardContent flush={flush} className={bodyClassName}>{children}</CardContent>
      {footer && <CardFooter className="admin-panel-footer">{footer}</CardFooter>}
    </Card>
  )
}

/**
 * The chip of a panel header: neutral `--chip` fill, 12/18 500, tabular
 * (`24 小时`, `13 在用 · 15 备用`, `48,211 条`); `warning` and `danger` take
 * the soft tone fill for a count that needs attention.
 */
export function PanelChip({ children, tone, className }: { children: ReactNode; tone?: 'ok' | 'warning' | 'danger'; className?: string }) {
  const variant = tone === 'danger' ? 'destructive' : tone === 'warning' ? 'warning' : tone === 'ok' ? 'success' : 'neutral'
  return <Badge variant={variant} className={cn('flex-none tabular-nums', className)}>{children}</Badge>
}

interface PanelLinkProps {
  /** An in-app route (react-router) … */
  to?: string
  /** … or an external address, opened in a new tab with the external glyph. */
  href?: string
  children: ReactNode
  onClick?: () => void
  className?: string
}

/** The header action as a link: 12/18 500 accent text and a 14px chevron. */
export function PanelLink({ to, href, children, onClick, className }: PanelLinkProps) {
  if (href) {
    return (
      <a href={href} target="_blank" rel="noreferrer" onClick={onClick} className={cn('admin-link', className)}>
        {children}
        <Icon name="open_in_new" size="sm" />
      </a>
    )
  }
  return (
    <Link to={to ?? '.'} onClick={onClick} className={cn('admin-link', className)}>
      {children}
      <Icon name="chevron_right" size="sm" />
    </Link>
  )
}
