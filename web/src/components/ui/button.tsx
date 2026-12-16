import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

// shadcn/ui Button (base-nova). Every size, the secondary (outline), primary
// and ghost surfaces, the transition and the press nudge read the control
// tokens (:root in index.css, the Admin's values in admin-theme.css): the
// Portal and Setup keep today's 40px ladder, the Admin gets xs/sm/md/lg
// 24/28/32/40 (40/40/40/44 on touch) with 13/20 text, the panel-filled
// secondary with the --border-strong ring, the focus outline without a halo,
// and 120ms colour transitions without the nudge.
const buttonVariants = cva(
  "group/button app-button inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[var(--ui-transition-property)] duration-[var(--ui-transition-duration)] ease-[cubic-bezier(0.22,1,0.36,1)] outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-[color:var(--ui-focus-halo)] active:translate-y-[var(--ui-btn-press)] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-[var(--ui-btn-primary-hover)]',
        // Secondary text reads --ui-btn-outline-fg, which only the Admin
        // defines (--foreground, spec §6), so a Notice's muted text does not
        // reach its action; undefined, the colour inherits as before.
        outline:
          'border-[var(--ui-btn-outline-border)] bg-[var(--ui-btn-outline-bg)] text-[color:var(--ui-btn-outline-fg)] hover:bg-[var(--ui-btn-outline-hover)] hover:text-accent-foreground dark:border-[var(--ui-btn-outline-border)] dark:bg-[var(--ui-btn-outline-bg)] dark:hover:bg-[var(--ui-btn-outline-hover)]',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        // Ghost text reads --ui-btn-ghost-fg, which only the Admin defines
        // (--foreground-2, neutral); undefined, the colour inherits as before.
        ghost: 'text-[color:var(--ui-btn-ghost-fg)] hover:bg-accent hover:text-accent-foreground dark:hover:bg-[var(--ui-btn-ghost-hover)]',
        // Upstream renders destructive as a tinted button; solid red with white
        // text lands at 2.9:1 in dark mode, so the tinted pair from the danger
        // tokens (>= 4.5:1 in both themes) carries the destructive state.
        destructive:
          'border-transparent bg-[var(--danger-fill)] text-[var(--danger-text)] hover:bg-[var(--danger-fill)]/80 focus-visible:border-[var(--danger-border)] focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40',
        link: 'text-[var(--brand-text)] underline-offset-4 hover:underline',
      },
      size: {
        // xs serves the Admin's row and panel-header actions (24 fine).
        xs: 'h-[var(--ui-btn-xs)] min-h-[var(--ui-btn-xs)] gap-[var(--ui-btn-gap-sm)] rounded-md px-2 text-[12px] leading-[18px]',
        // The line heights are tokens because a label's own children inherit
        // them: outside the Admin, default/md/lg keep text-sm's ratio and sm
        // sets none, as before; the Admin draws 13/20 (spec §6).
        sm: 'h-[var(--ui-btn-sm)] min-h-[var(--ui-btn-sm)] gap-[var(--ui-btn-gap-sm)] rounded-md px-2.5 text-[13px] leading-[var(--ui-btn-leading-sm)]',
        default: 'h-[var(--ui-btn-md)] min-h-[var(--ui-btn-md)] gap-[var(--ui-btn-gap)] px-3 text-[length:var(--ui-btn-text)] leading-[var(--ui-btn-leading)]',
        md: 'h-[var(--ui-btn-md)] min-h-[var(--ui-btn-md)] gap-[var(--ui-btn-gap)] px-3 text-[length:var(--ui-btn-text)] leading-[var(--ui-btn-leading)]',
        lg: 'h-[var(--ui-btn-lg)] min-h-[var(--ui-btn-lg)] gap-[var(--ui-btn-gap)] px-4 text-[length:var(--ui-btn-text)] leading-[var(--ui-btn-leading)]',
        'icon-xs': 'size-[var(--ui-btn-icon-xs)] min-h-[var(--ui-btn-icon-xs)] min-w-[var(--ui-btn-icon-xs)] rounded-md',
        icon: 'size-[var(--ui-btn-icon)] min-h-[var(--ui-btn-icon)] min-w-[var(--ui-btn-icon)]',
        'icon-sm': 'size-[var(--ui-btn-icon-sm)] min-h-[var(--ui-btn-icon-sm)] min-w-[var(--ui-btn-icon-sm)] rounded-md',
        'icon-lg': 'size-[var(--ui-btn-icon-lg)] min-h-[var(--ui-btn-icon-lg)] min-w-[var(--ui-btn-icon-lg)]',
      },
    },
    // A ghost icon button draws its glyph in --ui-btn-ghost-icon-fg (Admin:
    // --foreground-2, spec §6); undefined elsewhere, so it inherits.
    compoundVariants: [
      { variant: 'ghost', size: ['icon-xs', 'icon', 'icon-sm', 'icon-lg'], class: 'text-[color:var(--ui-btn-ghost-icon-fg)]' },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}

export { Button }
