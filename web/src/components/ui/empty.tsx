// Based on shadcn/ui base-nova empty; project typography and semantic states are centralized here.
//
// Spacing, the icon bubble and the type read the --ui-empty-* tokens
// (index.css): their :root values draw the empty state as the Portal always
// has, and the Admin scope (admin/admin-theme.css) re-points them (spec §6
// and §9.2) to a quiet one:
// a centred 20px `--muted-foreground` icon with no bubble, a 13/20
// `--foreground-2` phrase, an optional 12/18 sub-line, and `flex: 1` with a
// 72px minimum so it fills the slack it replaces. The glyph size is
// `!important` because the unlayered `.icon` rule in index.css otherwise wins
// over any utility; its :root value (1em) is what that rule draws.
// `EmptyRest` is the Admin's one-line variant for a list that ends early
// (`其余 27 个上游这段时间无回源`).
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

function Empty({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="empty"
      className={cn(
        "flex w-full min-w-0 flex-1 flex-col items-center justify-center min-h-[var(--ui-empty-min-h)] gap-[var(--ui-empty-gap)] rounded-xl border-dashed p-[var(--ui-empty-pad)] text-center text-balance",
        className
      )}
      {...props}
    />
  )
}

function EmptyHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-header"
      className={cn("flex max-w-sm flex-col items-center gap-[var(--ui-empty-header-gap)]", className)}
      {...props}
    />
  )
}

const emptyMediaVariants = cva(
  "mb-[var(--ui-empty-media-mb)] flex shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        icon: "flex size-[var(--ui-empty-icon-box)] shrink-0 items-center justify-center rounded-lg bg-[var(--ui-empty-icon-bg)] text-[color:var(--ui-empty-icon-fg)] [&_svg:not([class*='size-'])]:size-4 [&_svg.icon]:size-[var(--ui-empty-glyph)]!",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function EmptyMedia({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof emptyMediaVariants>) {
  return (
    <div
      data-slot="empty-icon"
      data-variant={variant}
      className={cn(emptyMediaVariants({ variant, className }))}
      {...props}
    />
  )
}

function EmptyTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-title"
      className={cn(
        "text-[length:var(--ui-empty-title-size)] leading-[var(--ui-empty-title-leading)] font-[number:var(--ui-empty-title-weight)] tracking-tight text-[color:var(--ui-empty-title-fg)]",
        className
      )}
      {...props}
    />
  )
}

function EmptyDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-description"
      className={cn(
        "text-[length:var(--ui-empty-desc-size)] leading-[var(--ui-empty-desc-leading)] text-muted-foreground [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-[var(--brand-text)]",
        className
      )}
      {...props}
    />
  )
}

function EmptyContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-content"
      className={cn(
        "flex w-full max-w-sm min-w-0 flex-col items-center gap-2.5 text-sm text-balance",
        className
      )}
      {...props}
    />
  )
}

// One centred 12/18 `--muted-foreground` line that fills what a short list
// leaves (24px minimum) and says what is missing. Admin only.
function EmptyRest({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="empty-rest"
      className={cn(
        "flex min-h-6 flex-1 items-center justify-center px-3 text-center text-[12px] leading-[18px] text-muted-foreground tabular-nums",
        className
      )}
      {...props}
    />
  )
}

export {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
  EmptyMedia,
  EmptyRest,
}
