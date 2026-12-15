import { Input as InputPrimitive } from '@base-ui/react/input'
import { cn } from '@/lib/utils'

// shadcn/ui Input. Text stays 16px on touch widths so iOS does not zoom the
// viewport on focus, then drops to the theme's 14px `text-sm` at `md`.
// Height, fill and focus halo read the control tokens (:root in index.css,
// the Admin's values in admin/admin-theme.css):
// 40px on the Portal and Setup; md 32 in the Admin, or sm 28 for toolbars
// with `controlSize="sm"` (both 40 on touch). Colour changes take
// --ui-transition-duration (150ms; the Admin's 120ms).
// Preserve explicit accessible names that add context to the visible label.
function Input({ className, type, controlSize = 'md', ...props }: React.ComponentProps<'input'> & { controlSize?: 'sm' | 'md' }) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        controlSize === 'sm' ? 'h-[var(--ui-field-h-sm)]' : 'h-[var(--ui-field-h)]',
        'w-full min-w-0 rounded-md border border-input bg-[var(--ui-field-bg)] px-3 py-1 text-base transition-colors duration-[var(--ui-transition-duration)] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-[color:var(--ui-focus-halo)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-[var(--ui-field-disabled-bg)] disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-[var(--ui-field-bg)] dark:disabled:bg-[var(--ui-field-disabled-bg)] dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40',
        className,
      )}
      {...props}
      {...(props['aria-label'] && !props['aria-labelledby'] ? { 'aria-labelledby': '' } : {})}
    />
  )
}

export { Input }
