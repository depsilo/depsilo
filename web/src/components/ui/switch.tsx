import { Switch as SwitchPrimitive } from '@base-ui/react/switch'
import { cn } from '@/lib/utils'

// shadcn/ui Switch (base-nova), Admin only. Off: the panel track with the
// 1px --input ring (3:1) and an --input thumb; on: --primary with a white
// thumb (brief R-SYS-3: 18x32 track, 14 thumb). The `after:` box keeps a
// touch target around the compact visual track.
// An explicit accessible name can include context beyond the visible field
// label (for example, the ecosystem). An empty labelledby prevents Base UI's
// generated label from taking precedence over that explicit aria-label.
function Switch({
  className,
  size = 'default',
  ...props
}: SwitchPrimitive.Root.Props & { size?: 'sm' | 'default' }) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        'group/switch peer relative inline-flex shrink-0 items-center rounded-full border border-transparent transition-[var(--ui-transition-property)] duration-[var(--ui-transition-duration)] ease-[cubic-bezier(0.22,1,0.36,1)] outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:ring-3 focus-visible:ring-[color:var(--ui-focus-halo)] aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-[size=default]:h-[18px] data-[size=default]:w-8 data-[size=sm]:h-3.5 data-[size=sm]:w-6 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:bg-primary data-unchecked:border-input data-unchecked:bg-card data-disabled:cursor-not-allowed data-disabled:opacity-50',
        className,
      )}
      {...props}
      {...(props['aria-label'] && !props['aria-labelledby'] ? { 'aria-labelledby': '' } : {})}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-full ring-0 transition-transform duration-[var(--ui-transition-duration)] data-checked:bg-primary-foreground data-unchecked:bg-[var(--input)] group-data-[size=default]/switch:size-3.5 group-data-[size=sm]/switch:size-2.5 group-data-[size=default]/switch:data-checked:translate-x-[15px] group-data-[size=sm]/switch:data-checked:translate-x-[11px] group-data-[size=default]/switch:data-unchecked:translate-x-px group-data-[size=sm]/switch:data-unchecked:translate-x-px"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
