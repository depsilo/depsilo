import type { ComponentProps } from 'react'

import Icon from '@/components/Icon'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

interface SearchFieldProps extends Omit<ComponentProps<'input'>, 'className'> {
  /** Layout classes for the framed field, such as width limits. */
  className?: string
}

/**
 * The search box used by every Admin filter bar: a leading glyph inside the
 * same frame, border, and focus ring as a standard Input. The frame owns the
 * focus ring so the glyph sits inside it, rather than the bare input drawing
 * a ring that excludes the icon or no ring at all. It is a toolbar control,
 * so it takes the sm field height (28 fine, 40 on touch; spec §6) and the
 * 8px inset of the specimen field. The inner input drops the global focus
 * outline, so the frame draws it instead (2px --focus-ring, offset 2) whenever
 * the input has keyboard focus; the halo token is transparent in the Admin.
 */
export default function SearchField({ className, ...props }: SearchFieldProps) {
  return (
    <div
      data-slot="search-field"
      className={cn(
        'flex h-[var(--ui-field-h-sm)] min-w-0 flex-1 items-center gap-1.5 rounded-md border border-input bg-[var(--ui-field-bg)] px-2 transition-colors',
        'focus-within:border-ring focus-within:ring-3 focus-within:ring-[color:var(--ui-focus-halo)] dark:bg-[var(--ui-field-bg)]',
        'has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-solid has-[input:focus-visible]:outline-[var(--focus-ring)]',
        className,
      )}
    >
      <Icon name="search" size="sm" className="shrink-0 text-muted-foreground" />
      <Input
        {...props}
        className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 shadow-none focus-visible:outline-none! focus-visible:ring-0 dark:bg-transparent"
      />
    </div>
  )
}
