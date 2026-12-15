import { Field as FieldPrimitive } from '@base-ui/react/field'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

// shadcn/ui Native Select. Depsilo keeps the platform listbox for form
// controls: it preserves native keyboard, typeahead, and form semantics plus
// the `combobox` + `<option>` contract that Playwright and operators rely on.
//
// A one-column grid keeps the chevron aligned without an absolutely
// positioned wrapper, so the select stretches to the row and caller sizing
// classes (min-h-10, sm:w-auto) keep working.
//
// Height, fill and focus halo read the control tokens (:root in index.css,
// the Admin's values in admin/admin-theme.css):
// 40px on the Portal and Setup; md 32 in the Admin, or sm 28 for toolbars
// with `controlSize="sm"` (both 40 on touch).
// `min-h-full` lets a caller's wrapper height (min-h-10) still size the
// select, so the chevron stays centred on it.
//
// Pair the popup's foreground with an opaque background on every option,
// including plain <option> children. Native menus can otherwise combine our
// light text with a platform-provided white surface despite color-scheme.
function NativeSelect({ className, id, name, value, defaultValue, disabled, controlSize = 'md', 'aria-describedby': describedBy, 'aria-invalid': invalid, ...props }: React.ComponentProps<'select'> & { controlSize?: 'sm' | 'md' }) {
  return (
    <div
      className={cn(
        'relative grid w-full min-w-0 grid-cols-1 has-[select:disabled]:opacity-50',
        className,
      )}
    >
      <FieldPrimitive.Control
        id={id}
        name={name}
        value={value}
        defaultValue={defaultValue}
        disabled={disabled}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        {...(props['aria-label'] && !props['aria-labelledby'] ? { 'aria-labelledby': '' } : {})}
        render={<select {...props} />}
        data-slot="native-select"
        className={cn(
          controlSize === 'sm' ? 'h-[var(--ui-field-h-sm)]' : 'h-[var(--ui-field-h)]',
          'col-start-1 row-start-1 min-h-full w-full min-w-0 cursor-pointer appearance-none rounded-md border border-input bg-[var(--ui-field-bg)] py-1 pr-8 pl-3 text-base text-foreground transition-colors duration-[var(--ui-transition-duration)] outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-[color:var(--ui-focus-halo)] disabled:pointer-events-none disabled:cursor-not-allowed aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-[var(--ui-field-bg)] dark:hover:bg-[var(--ui-field-hover-bg)] dark:aria-invalid:border-destructive/50 [&_option]:bg-popover [&_option:enabled]:text-popover-foreground [&_optgroup]:bg-popover [&_optgroup:enabled]:text-popover-foreground',
        )}
      />
      <ChevronDown
        aria-hidden="true"
        data-slot="native-select-icon"
        className="pointer-events-none col-start-1 row-start-1 mr-2.5 size-4 self-center justify-self-end text-muted-foreground select-none"
      />
    </div>
  )
}

function NativeSelectOption({
  className,
  ...props
}: React.ComponentProps<'option'>) {
  return (
    <option
      data-slot="native-select-option"
      className={cn('bg-popover enabled:text-popover-foreground', className)}
      {...props}
    />
  )
}

function NativeSelectOptGroup({
  className,
  ...props
}: React.ComponentProps<'optgroup'>) {
  return (
    <optgroup
      data-slot="native-select-optgroup"
      className={cn('bg-popover enabled:text-popover-foreground', className)}
      {...props}
    />
  )
}

export { NativeSelect, NativeSelectOptGroup, NativeSelectOption }
