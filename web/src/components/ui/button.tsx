import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

// shadcn/ui Button (base-nova). Every size and the secondary (outline) and
// primary surfaces read the control tokens in index.css: the Portal
// and Setup keep today's 40px ladder, the Admin gets xs/sm/md/lg 24/28/32/40
// (40/40/40/44 on touch) with 13/20 text, the panel-filled secondary with the
// --border-strong ring, and the focus outline without a halo.
const buttonVariants = cva(
  "group/button app-button inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-[color:var(--ui-focus-halo)] active:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-[var(--ui-btn-primary-hover)]',
        outline:
          'border-[var(--ui-btn-outline-border)] bg-[var(--ui-btn-outline-bg)] hover:bg-[var(--ui-btn-outline-hover)] hover:text-accent-foreground dark:border-[var(--ui-btn-outline-border)] dark:bg-[var(--ui-btn-outline-bg)] dark:hover:bg-[var(--ui-btn-outline-hover)]',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        // Ghost text reads --ui-btn-ghost-fg, which only the Admin defines
        // (--brand-text, spec §6); undefined, the colour inherits as before.
        ghost: 'text-[color:var(--ui-btn-ghost-fg)] hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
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
        sm: 'h-[var(--ui-btn-sm)] min-h-[var(--ui-btn-sm)] gap-[var(--ui-btn-gap-sm)] rounded-md px-2.5 text-[13px]',
        default: 'h-[var(--ui-btn-md)] min-h-[var(--ui-btn-md)] gap-[var(--ui-btn-gap)] px-3 text-[length:var(--ui-btn-text)] leading-5',
        md: 'h-[var(--ui-btn-md)] min-h-[var(--ui-btn-md)] gap-[var(--ui-btn-gap)] px-3 text-[length:var(--ui-btn-text)] leading-5',
        lg: 'h-[var(--ui-btn-lg)] min-h-[var(--ui-btn-lg)] gap-[var(--ui-btn-gap)] px-4 text-[length:var(--ui-btn-text)] leading-5',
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
