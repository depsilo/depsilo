import { Children, type ReactNode } from 'react'
import { Tabs as TabsPrimitive } from '@base-ui/react/tabs'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

// shadcn/ui Tabs (base-nova), Admin only, in the Control room language:
// - `default`: the segmented control (sunken track, 1px divider ring, 2px
//   inset; selected brand-soft with a brand-border ring, brand-text 600).
//   Vertical lists drop the track and keep the selected style (R-VIS-19).
// - `line`: section tabs, 13/20, a 2px brand underline under the current one.
// - `band`: text tabs in a page's 44px header band, 16/24, 20 apart, current
//   600 with the 2px brand underline on the band's bottom divider (spec §6).
function Tabs({
  className,
  orientation = 'horizontal',
  ...props
}: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      orientation={orientation}
      className={cn('group/tabs flex min-w-0 gap-2 data-horizontal:flex-col', className)}
      {...props}
    />
  )
}

const tabsListVariants = cva(
  'group/tabs-list inline-flex w-fit min-w-0 items-center justify-center text-muted-foreground group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col',
  {
    variants: {
      variant: {
        // The track doubles as Admin's narrow-screen directory index. Below
        // the desktop breakpoint it is a real horizontal scroll container, so
        // the last tabs stay reachable on a phone.
        default: [
          'gap-0.5 rounded-md p-0.5',
          'group-data-horizontal/tabs:h-[var(--ui-seg-md)] group-data-horizontal/tabs:bg-muted group-data-horizontal/tabs:shadow-[inset_0_0_0_1px_var(--divider)]',
          'group-data-vertical/tabs:items-stretch group-data-vertical/tabs:p-0',
          'max-md:group-data-horizontal/tabs:max-w-full',
          'max-md:group-data-horizontal/tabs:justify-start',
          'max-md:group-data-horizontal/tabs:overflow-x-auto',
          'max-md:group-data-horizontal/tabs:overscroll-x-contain',
          'max-md:group-data-horizontal/tabs:[scrollbar-width:none]',
          'max-md:group-data-horizontal/tabs:[&::-webkit-scrollbar]:hidden',
        ],
        line: 'gap-4 rounded-none bg-transparent group-data-horizontal/tabs:h-9 group-data-horizontal/tabs:shadow-[inset_0_-1px_0_var(--divider)]',
        band: 'h-11 items-stretch justify-start gap-5 rounded-none bg-transparent max-md:max-w-full max-md:overflow-x-auto max-md:[scrollbar-width:none]',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)

function TabsList({
  className,
  variant = 'default',
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  )
}

// Text children sit in a label that reserves its 600-weight width with an
// invisible bold copy (as segmented.ts does), so the current tab's heavier
// weight never shifts its neighbours (spec §6 segmented).
const reservedLabelClass = 'inline-flex flex-col after:invisible after:h-0 after:overflow-hidden after:font-semibold after:content-[attr(data-label)]'

function reserveLabelWidth(children: ReactNode): ReactNode {
  return Children.map(children, child =>
    typeof child === 'string' && child.trim()
      ? <span data-slot="tabs-trigger-label" data-label={child} className={reservedLabelClass}>{child}</span>
      : child,
  )
}

function TabsTrigger({ className, children, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap transition-[color,background-color,box-shadow] duration-[var(--ui-transition-duration)] outline-none select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        // default: segmented items (horizontal) or a selectable list (vertical).
        'group-data-[variant=default]/tabs-list:rounded-sm group-data-[variant=default]/tabs-list:px-2.5 group-data-[variant=default]/tabs-list:text-[13px] group-data-[variant=default]/tabs-list:leading-5 group-data-[variant=default]/tabs-list:font-medium group-data-[variant=default]/tabs-list:text-foreground-2',
        // Only an idle item takes the hover fill: the selected one keeps its
        // brand-soft look under the pointer, as a segmented item does.
        'group-data-[variant=default]/tabs-list:not-data-active:hover:bg-accent group-data-[variant=default]/tabs-list:not-data-active:hover:text-foreground',
        'group-data-[variant=default]/tabs-list:data-active:bg-brand-soft group-data-[variant=default]/tabs-list:data-active:font-semibold group-data-[variant=default]/tabs-list:data-active:text-brand-text group-data-[variant=default]/tabs-list:data-active:shadow-[inset_0_0_0_1px_var(--brand-border)]',
        'group-data-horizontal/tabs:group-data-[variant=default]/tabs-list:h-full group-data-horizontal/tabs:group-data-[variant=default]/tabs-list:min-w-[var(--ui-seg-item-min)]',
        'group-data-vertical/tabs:w-full group-data-vertical/tabs:min-h-[var(--ui-btn-md)] group-data-vertical/tabs:justify-start',
        // Inside the scrolling track each tab keeps its own width.
        'max-md:group-data-[variant=default]/tabs-list:flex-none',
        'focus-visible:outline-offset-[-2px]!',
        // line and band: text tabs with an underline on the current one.
        'group-data-[variant=line]/tabs-list:flex-none group-data-[variant=line]/tabs-list:self-stretch group-data-[variant=line]/tabs-list:px-0 group-data-[variant=line]/tabs-list:text-[13px] group-data-[variant=line]/tabs-list:leading-5 group-data-[variant=line]/tabs-list:font-medium group-data-[variant=line]/tabs-list:text-muted-foreground',
        'group-data-[variant=band]/tabs-list:flex-none group-data-[variant=band]/tabs-list:px-0 group-data-[variant=band]/tabs-list:text-[16px] group-data-[variant=band]/tabs-list:leading-6 group-data-[variant=band]/tabs-list:font-medium group-data-[variant=band]/tabs-list:text-muted-foreground',
        'group-data-[variant=line]/tabs-list:hover:text-foreground group-data-[variant=band]/tabs-list:hover:text-foreground',
        'group-data-[variant=line]/tabs-list:data-active:font-semibold group-data-[variant=line]/tabs-list:data-active:text-foreground group-data-[variant=band]/tabs-list:data-active:font-semibold group-data-[variant=band]/tabs-list:data-active:text-foreground',
        'after:absolute after:bg-brand after:opacity-0 group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-0 group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:-right-1 group-data-vertical/tabs:after:w-0.5',
        'group-data-[variant=line]/tabs-list:data-active:after:opacity-100 group-data-[variant=band]/tabs-list:data-active:after:opacity-100',
        className,
      )}
      {...props}
    >
      {typeof children === 'function' ? children : reserveLabelWidth(children)}
    </TabsPrimitive.Tab>
  )
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn('min-w-0 flex-1 text-[13px] leading-5 outline-none', className)}
      {...props}
    />
  )
}

export { Tabs, TabsContent, TabsList, TabsTrigger }
