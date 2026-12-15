import { cva, type VariantProps } from 'class-variance-authority'

// The Control room segmented control (spec dir-b §6, brief R-VIS-19): a
// sunken track with a 1px divider ring and 2px inset, items 4px narrower
// than the track, the selected item in brand-soft with a brand-border ring
// and brand-text at 600. Sizes: md (track 32, items 28, 13/20, padding 0 10)
// for header bands, sm (28, 24, 12/18, 0 8) for toolbars; both become a 44px
// track with 40x40 items on touch (--ui-seg-* in index.css).
//
// Used by ToggleGroup (variant="segmented") and TimeRangeControl. Items
// reserve their 600-weight width through an invisible `::after` copy of the
// label (`data-label`), so selection never shifts the neighbours; wrap the
// visible label in `segmentedLabelClass`.
export const segmentedTrackVariants = cva(
  'inline-flex max-w-full min-w-0 items-center gap-0.5 rounded-md bg-muted p-0.5 shadow-[inset_0_0_0_1px_var(--divider)]',
  {
    variants: {
      size: {
        sm: 'h-[var(--ui-seg-sm)]',
        md: 'h-[var(--ui-seg-md)]',
      },
    },
    defaultVariants: { size: 'md' },
  },
)

export const segmentedItemVariants = cva(
  [
    'inline-grid min-h-0 shrink-0 cursor-pointer place-items-center rounded-sm border-0 bg-transparent font-medium whitespace-nowrap text-foreground-2',
    'min-w-[var(--ui-seg-item-min)] transition-[color,background-color,box-shadow] duration-[var(--ui-transition-duration)] outline-none select-none',
    'hover:bg-accent hover:text-foreground',
    'aria-pressed:bg-brand-soft aria-pressed:font-semibold aria-pressed:text-brand-text aria-pressed:shadow-[inset_0_0_0_1px_var(--brand-border)]',
    // Inside a scrolling track an outset ring would be clipped.
    'focus-visible:outline-offset-[-2px]!',
    'disabled:pointer-events-none disabled:opacity-50',
    "after:invisible after:h-0 after:overflow-hidden after:font-semibold after:content-[attr(data-label)] after:[grid-area:1/1]",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  ],
  {
    variants: {
      size: {
        sm: 'h-[var(--ui-seg-item-sm)] px-2 text-[12px] leading-[18px]',
        md: 'h-[var(--ui-seg-item-md)] px-2.5 text-[13px] leading-5',
      },
    },
    defaultVariants: { size: 'md' },
  },
)

/** The visible label of a segmented item: shares the grid cell of the reserved bold copy. */
export const segmentedLabelClass = 'inline-flex items-center gap-1 [grid-area:1/1]'

export type SegmentedSize = NonNullable<VariantProps<typeof segmentedItemVariants>['size']>
