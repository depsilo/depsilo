import type { ComponentProps, ReactNode } from 'react'

import { Card, CardFooter } from '@/components/ui/card'
import { cn } from '@/lib/utils'

import './admin-parts.css'

export interface ListPanelProps extends Omit<ComponentProps<'section'>, 'title'> {
  /** The list's accessible name; the page's title or tabs name it visually. */
  label: string
  /** Optional visible title, the first item of the toolbar (14/20 600). */
  title?: ReactNode
  /** The filter controls in reading order: search (sm), selects (sm), segmented, range. */
  toolbar?: ReactNode
  /** Right-aligned count of the toolbar (`48,211 条`), 12/18 muted tabular. */
  count?: ReactNode
  /** A second, quieter row under the toolbar (EcosystemChips, an active-filter summary). */
  subbar?: ReactNode
  /** A Notice between the toolbar and the body (stale data, partial results). */
  notice?: ReactNode
  /** The 44px footer, usually AdminPagination; hidden while it renders nothing. */
  footer?: ReactNode
}

/**
 * A list page's one panel (spec §6 "Logs list page"): the toolbar is the
 * panel's header bar (44px, wraps; each control takes its own row on
 * phones), an optional sub-bar, the flush table or a panel state as the
 * body, and the pagination footer. The panel is the list; it never sits
 * inside another panel.
 */
export function ListPanel({
  label,
  title,
  toolbar,
  count,
  subbar,
  notice,
  footer,
  className,
  children,
  ...rest
}: ListPanelProps) {
  // A count of 0 is a count to show, not a missing one.
  const hasCount = count !== undefined && count !== null && count !== false
  return (
    <Card
      render={<section aria-label={label} {...rest} />}
      data-list-panel
      className={cn('admin-panel admin-list', className)}
    >
      {(title || toolbar || hasCount) && (
        <div className="admin-list-toolbar" data-list-toolbar>
          {title && <h2 className="text-[14px] leading-5 font-semibold whitespace-nowrap text-foreground">{title}</h2>}
          {toolbar}
          {hasCount && (
            <span className="admin-list-count" data-list-count>{count}</span>
          )}
        </div>
      )}
      {subbar && <div className="admin-list-subbar" data-list-subbar>{subbar}</div>}
      {notice && <div className="admin-list-notice">{notice}</div>}
      <div data-list-body className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      {footer && <CardFooter className="admin-panel-footer" data-list-footer>{footer}</CardFooter>}
    </Card>
  )
}
