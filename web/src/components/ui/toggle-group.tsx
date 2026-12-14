import * as React from 'react'
import { Toggle as TogglePrimitive } from '@base-ui/react/toggle'
import { ToggleGroup as ToggleGroupPrimitive } from '@base-ui/react/toggle-group'
import { type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'
import { toggleVariants } from '@/components/ui/toggle'
import { segmentedItemVariants, segmentedLabelClass, segmentedTrackVariants, type SegmentedSize } from '@/components/ui/segmented'

// shadcn/ui ToggleGroup, plus `variant="segmented"`: the Control room
// segmented control (components/ui/segmented.ts). `size="sm"` gives the
// toolbar size; any other size the header-band (md) size.
type ToggleGroupVariant = VariantProps<typeof toggleVariants>['variant'] | 'segmented'
type ToggleGroupSize = VariantProps<typeof toggleVariants>['size']

const ToggleGroupContext = React.createContext<{
  variant?: ToggleGroupVariant
  size?: ToggleGroupSize
  spacing?: number
  orientation?: 'horizontal' | 'vertical'
}>({
  size: 'default',
  variant: 'default',
  spacing: 2,
  orientation: 'horizontal',
})

function segmentedSize(size: ToggleGroupSize): SegmentedSize {
  return size === 'sm' ? 'sm' : 'md'
}

function ToggleGroup({
  className,
  variant,
  size,
  spacing = 2,
  orientation = 'horizontal',
  children,
  ...props
}: ToggleGroupPrimitive.Props & {
  variant?: ToggleGroupVariant
  size?: ToggleGroupSize
  spacing?: number
  orientation?: 'horizontal' | 'vertical'
}) {
  const segmented = variant === 'segmented'
  return (
    <ToggleGroupPrimitive
      data-slot="toggle-group"
      data-variant={variant}
      data-size={size}
      data-spacing={spacing}
      data-orientation={orientation}
      orientation={orientation}
      style={segmented ? undefined : ({ '--gap': spacing } as React.CSSProperties)}
      className={cn(
        segmented
          ? segmentedTrackVariants({ size: segmentedSize(size) })
          : 'group/toggle-group flex w-fit flex-row flex-wrap items-center gap-[--spacing(var(--gap))] rounded-lg data-[size=sm]:rounded-md data-vertical:flex-col data-vertical:items-stretch',
        className,
      )}
      {...props}
    >
      <ToggleGroupContext.Provider value={{ variant, size, spacing, orientation }}>
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive>
  )
}

function ToggleGroupItem({
  className,
  children,
  variant = 'default',
  size = 'default',
  label,
  ...props
}: TogglePrimitive.Props & {
  variant?: ToggleGroupVariant
  size?: ToggleGroupSize
  /** Segmented only: the label whose 600 width the item reserves, when children are not a string. */
  label?: string
}) {
  const context = React.useContext(ToggleGroupContext)
  const resolvedVariant = context.variant || variant
  const resolvedSize = context.size || size

  if (resolvedVariant === 'segmented') {
    const reserved = label ?? (typeof children === 'string' ? children : undefined)
    return (
      <TogglePrimitive
        data-slot="toggle-group-item"
        data-variant="segmented"
        data-size={resolvedSize}
        data-label={reserved}
        className={cn(segmentedItemVariants({ size: segmentedSize(resolvedSize) }), className)}
        {...props}
      >
        <span className={segmentedLabelClass}>{children}</span>
      </TogglePrimitive>
    )
  }

  return (
    <TogglePrimitive
      data-slot="toggle-group-item"
      data-variant={resolvedVariant}
      data-size={resolvedSize}
      data-spacing={context.spacing}
      className={cn(
        toggleVariants({ variant: resolvedVariant, size: resolvedSize }),
        className,
      )}
      {...props}
    >
      {children}
    </TogglePrimitive>
  )
}

export { ToggleGroup, ToggleGroupItem }
