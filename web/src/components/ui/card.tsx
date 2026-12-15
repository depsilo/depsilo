import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cn } from '@/lib/utils'

// The Admin panel (spec §6 "Panel"). One edge per surface and no CSS border:
// `--shadow-card` draws the edge (light: a 10% ink ring, the light 1px line
// that sets the white panel off the white page, with E1 along its lower side;
// dark: the hairline ring). In forced colours the ring and shadow vanish, so
// the panel draws a CanvasText outline instead. `overflow: hidden` keeps a
// flush table's head band and row hovers inside the radius. Card is
// Admin-only; callers that do not use the header/content parts set their own
// padding.
function Card({ className, render, ...props }: useRender.ComponentProps<'div'>) {
  return useRender({
    defaultTagName: 'div', render, state: { slot: 'card' },
    props: mergeProps<'div'>({
      className: cn(
        'flex min-w-0 flex-col overflow-hidden rounded-lg bg-card text-card-foreground shadow-[var(--shadow-card)] forced-colors:outline forced-colors:outline-1 forced-colors:outline-[CanvasText]',
        className,
      ),
    }, props),
  })
}

// The 36px header bar (44 on touch): title, an optional scope chip, an
// optional legend, then one action pushed right by `CardAction`. Its divider
// is an inset shadow across the full width, so it never shifts layout.
function CardHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-header"
      className={cn('flex h-[var(--ui-panel-head,44px)] min-w-0 flex-none items-center gap-2 px-3 shadow-[inset_0_-1px_0_var(--divider)]', className)}
      {...props}
    />
  )
}

// Panel title 14/20 600. `icon` is the optional 16px glyph before the title
// (owner taste, off unless a caller passes one).
function CardTitle({ className, icon, children, ...props }: React.ComponentProps<'h2'> & { icon?: React.ReactNode }) {
  return (
    <h2
      data-slot="card-title"
      className={cn('flex min-w-0 items-center gap-2 text-[14px] leading-5 font-semibold whitespace-nowrap text-foreground', className)}
      {...props}
    >
      {icon && <span aria-hidden="true" className="flex flex-none text-muted-foreground [&_svg]:size-4">{icon}</span>}
      {children}
    </h2>
  )
}

function CardDescription({ className, ...props }: React.ComponentProps<'p'>) {
  return <p data-slot="card-description" className={cn('text-[12px] leading-[18px] text-muted-foreground', className)} {...props} />
}

// The header bar's one action (a link or a small button), pushed right; the
// -4px right margin lines a trailing chevron up with the panel padding.
function CardAction({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-action" className={cn('-mr-1 ml-auto flex flex-none items-center gap-1', className)} {...props} />
}

// Body padding 8 12 12. `flush` (tables) drops the padding so the table's
// ruled head sits directly under the header bar, keeping 8px below.
function CardContent({ className, flush = false, ...props }: React.ComponentProps<'div'> & { flush?: boolean }) {
  return (
    <div
      data-slot="card-content"
      data-flush={flush || undefined}
      className={cn('flex min-h-0 min-w-0 flex-1 flex-col', flush ? 'pb-2' : 'px-3 pt-2 pb-3', className)}
      {...props}
    />
  )
}

function CardFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-footer"
      className={cn('flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 shadow-[inset_0_1px_0_var(--divider)]', className)}
      {...props}
    />
  )
}

export { Card, CardHeader, CardTitle, CardDescription, CardAction, CardContent, CardFooter }
