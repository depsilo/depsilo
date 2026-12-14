import type { ComponentProps, ReactNode } from 'react'

import Icon from '@/components/Icon'
import { cn } from '@/lib/utils'

export type NoticeTone = 'info' | 'warning' | 'danger' | 'ok'

const TONE_ICON = { info: 'info', warning: 'warning', danger: 'cancel', ok: 'check_circle' } as const

// Box: the tone's soft fill with its 1px ring (inset, so it never shifts
// layout), radius 6. The icon and the title take the tone's text colour;
// the message stays in `--foreground-2` so long copy reads as body text.
const BOX: Record<NoticeTone, string> = {
  info: 'bg-[var(--brand-soft)] shadow-[inset_0_0_0_1px_var(--brand-border)] [--notice-fg:var(--brand-text)]',
  warning: 'bg-[var(--warn-fill)] shadow-[inset_0_0_0_1px_var(--warn-border)] [--notice-fg:var(--warn-text)]',
  danger: 'bg-[var(--danger-fill)] shadow-[inset_0_0_0_1px_var(--danger-border)] [--notice-fg:var(--danger-text)]',
  ok: 'bg-[var(--ok-fill)] shadow-[inset_0_0_0_1px_var(--ok-border)] [--notice-fg:var(--ok-text)]',
}
const LINE: Record<NoticeTone, string> = {
  info: '[--notice-fg:var(--brand-text)]',
  warning: '[--notice-fg:var(--warn-text)]',
  danger: '[--notice-fg:var(--danger-text)]',
  ok: '[--notice-fg:var(--ok-text)]',
}

export interface NoticeProps extends Omit<ComponentProps<'div'>, 'title'> {
  tone?: NoticeTone
  /** `box` (default): soft fill and ring, for page and panel notices. `line`: the
   * Overview's notice line (no fill, 24px minimum), for a quiet note inside a panel. */
  variant?: 'box' | 'line'
  /** Optional lead phrase, 13/20 600 in the tone colour. */
  title?: ReactNode
  /** One action at the right (an sm outline button or a PanelLink); wraps under the text when narrow. */
  action?: ReactNode
  /** Replace the tone's glyph; `false` drops it. */
  icon?: ComponentProps<typeof Icon>['name'] | false
}

/**
 * An inline notice in a tone (spec §6, notice line and tone fills): the one
 * replacement for ad-hoc alert boxes on Admin pages. The shape (icon) and
 * the words carry the tone as well as the colour. A danger notice is an
 * `alert`; pass `role` to override (for example `status` for a live note).
 */
export function Notice({ tone = 'info', variant = 'box', title, action, icon, className, children, role, ...rest }: NoticeProps) {
  const glyph = icon === false ? null : (icon ?? TONE_ICON[tone])
  return (
    <div
      data-notice={tone}
      data-notice-variant={variant}
      role={role ?? (tone === 'danger' ? 'alert' : undefined)}
      className={cn(
        'flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2 text-[13px] leading-5 text-foreground-2',
        variant === 'box' ? cn('rounded-[var(--ui-radius-md,6px)] px-3 py-2', BOX[tone]) : cn('min-h-6 items-center', LINE[tone]),
        className,
      )}
      {...rest}
    >
      <div className="flex min-w-0 flex-[1_1_16rem] items-start gap-2">
        {glyph && (
          <span aria-hidden="true" className="flex h-5 flex-none items-center text-[color:var(--notice-fg)]">
            <Icon name={glyph} size="sm" />
          </span>
        )}
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          {title && <p className="font-semibold text-[color:var(--notice-fg)]">{title}</p>}
          {children}
        </div>
      </div>
      {action && <div className="ml-auto flex flex-none flex-wrap items-center gap-2 self-center">{action}</div>}
    </div>
  )
}
