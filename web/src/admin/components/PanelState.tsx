import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import Icon, { type IconName } from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

import { Notice } from './Notice'

interface PanelLoadingProps {
  /** Skeleton rows at the loaded row height (R-STATE-5): as many as the list usually shows. */
  rows?: number
  /** `default` list rows (32, 40 touch) or `compact` rows (24, 28 touch). */
  density?: 'default' | 'compact'
  /** Draw a head band first, as the loaded table does. */
  head?: boolean
  className?: string
}

/**
 * A panel body while its first read is in flight: skeleton rows at the
 * loaded geometry, `aria-busy` with the localized loading phrase for
 * assistive technology, so the panel does not jump when the rows land.
 */
export function PanelLoading({ rows = 6, density = 'default', head = false, className }: PanelLoadingProps) {
  const { t } = useTranslation()
  const row = density === 'compact' ? 'h-[var(--ui-row,24px)]' : 'h-[var(--ui-row-default,32px)]'
  return (
    <div role="status" aria-busy="true" data-panel-state="loading" className={cn('flex min-w-0 flex-col', className)}>
      <span className="sr-only">{t('loading')}</span>
      {head && <div aria-hidden="true" className="h-[var(--ui-head-default,32px)] bg-muted shadow-[inset_0_-1px_0_var(--divider)]" />}
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden="true" className={cn('flex items-center px-3 shadow-[inset_0_-1px_0_var(--divider)] last:shadow-none', row)}>
          <Skeleton className="h-2.5 w-full rounded-[var(--ui-radius-sm,4px)]" />
        </div>
      ))}
    </div>
  )
}

interface PanelErrorProps {
  /** What could not be read (callers pass common.permissionDenied for a 403). */
  message: string
  onRetry?: () => void
  className?: string
}

/**
 * A failed initial read inside a panel body: a danger Notice (role="alert")
 * with a retry button. A 403 reads the same way on every page, with the
 * permission phrase as the message, as QueryErrorState did before.
 */
export function PanelError({ message, onRetry, className }: PanelErrorProps) {
  const { t } = useTranslation()
  return (
    <div data-panel-state="error" data-query-state="error" className={cn('p-3', className)}>
      <Notice
        tone="danger"
        action={onRetry && (
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>{t('common.retry')}</Button>
        )}
      >
        {message}
      </Notice>
    </div>
  )
}

interface PanelEmptyProps {
  /** A 20px glyph in the muted text role; the page's own icon for the thing that is missing. */
  icon: IconName
  /** One phrase saying what is missing (13/20 `--foreground-2`). */
  title: ReactNode
  /** Optional 12/18 sub-line: why, or what fills it. */
  hint?: ReactNode
  /** Optional next step (a button or link) under the phrase. */
  action?: ReactNode
  className?: string
}

/**
 * An empty panel body (spec §6, §9.2 `empty`): a centred quiet block that
 * fills the slack it replaces (72px minimum), inside the panel, never on
 * the bare canvas.
 */
export function PanelEmpty({ icon, title, hint, action, className }: PanelEmptyProps) {
  return (
    <Empty data-panel-state="empty" className={cn('rounded-none', className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon"><Icon name={icon} size="sm" /></EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {hint && <EmptyDescription>{hint}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  )
}
