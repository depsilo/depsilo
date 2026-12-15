import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

// shadcn/ui Badge shape (h-5, rounded-md, text-xs) with Depsilo's semantic
// variants kept, because hit / success / warning / failure are product states
// rather than decoration.
//
// Padding, leading and the neutral fills read the --ui-badge-* tokens
// (index.css). Their :root values are the badge as the Portal and Setup draw
// it; the Admin scope (admin/admin-theme.css) re-points them to the spec's
// chip (§6): 20px, padding
// 0 6, 12/18 500, and no ring, with the
// neutral variants (default, neutral, secondary) on `--chip` in
// `--foreground-2`. The tones (success, warning, destructive) keep their soft
// fill and text colour; outline keeps its ring as the one bordered chip. A
// chip that holds a count (PanelChip) sets tabular figures itself. The
// transition reads --ui-transition-duration (150ms; the Admin's 120ms).
const badgeVariants = cva(
  'group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-md border px-[var(--ui-badge-px)] py-[var(--ui-badge-py)] text-xs leading-[var(--ui-badge-leading)] font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow] duration-[var(--ui-transition-duration)] ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 [&>svg]:pointer-events-none [&>svg]:size-3!',
  {
    variants: {
      variant: {
        default: 'border-[color:var(--ui-badge-border)] bg-[var(--ui-badge-bg)] text-[color:var(--ui-badge-fg)]',
        neutral: 'border-transparent bg-[var(--ui-badge-neutral-bg)] text-[color:var(--ui-badge-neutral-fg)]',
        secondary: 'border-transparent bg-[var(--ui-badge-bg)] text-[color:var(--ui-badge-fg)]',
        success: 'border-transparent bg-[var(--ok-fill)] text-[var(--ok-text)]',
        warning: 'border-transparent bg-[var(--warn-fill)] text-[var(--warn-text)]',
        destructive:
          'border-transparent bg-[var(--danger-fill)] text-[var(--danger-text)]',
        outline: 'border-border text-foreground',
        link: 'border-transparent text-[var(--brand-text)] underline-offset-4 hover:underline',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function Badge({
  className,
  variant = 'default',
  render,
  ...props
}: useRender.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: 'span',
    props: mergeProps<'span'>(
      { className: cn(badgeVariants({ variant }), className) },
      props,
    ),
    render,
    state: { slot: 'badge', variant },
  })
}

export { Badge }
