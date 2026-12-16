import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip'
import { cn } from '@/lib/utils'

// Open delay and anchor gap (spec §6): 300ms, 4px from the anchor. An
// explicit prop still wins.
const TOOLTIP_DELAY = 300
const TOOLTIP_SIDE_OFFSET = 4

// Size, padding, width and shadow read --ui-tooltip-*, colours
// --tooltip-bg / --tooltip-ink (:root in index.css).
function TooltipProvider({
  delay = 0,
  ...props
}: TooltipPrimitive.Provider.Props) {
  return (
    <TooltipPrimitive.Provider data-slot="tooltip-provider" delay={delay} {...props} />
  )
}

function Tooltip({ onOpenChange, ...props }: TooltipPrimitive.Root.Props) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} onOpenChange={(open, details) => {
    // Escape also reaches an enclosing dialog; a label must not consume its
    // owner's close shortcut.
    if (details.reason === 'escape-key') details.allowPropagation()
    onOpenChange?.(open, details)
  }} />
}

function TooltipTrigger({ delay = TOOLTIP_DELAY, ...props }: TooltipPrimitive.Trigger.Props) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" delay={delay} {...props} />
}

function TooltipContent({
  className,
  side = 'top',
  sideOffset = TOOLTIP_SIDE_OFFSET,
  align = 'center',
  alignOffset = 0,
  children,
  ...props
}: TooltipPrimitive.Popup.Props &
  Pick<
    TooltipPrimitive.Positioner.Props,
    'align' | 'alignOffset' | 'side' | 'sideOffset'
  >) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50"
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          role="tooltip"
          className={cn(
            'z-50 inline-flex w-fit max-w-[var(--ui-tooltip-max)] items-center gap-1.5 rounded-md bg-[var(--tooltip-bg)] px-[var(--ui-tooltip-px)] py-[var(--ui-tooltip-py)] text-[length:var(--ui-tooltip-text)] leading-[var(--ui-tooltip-leading)] text-[var(--tooltip-ink)] shadow-[var(--ui-tooltip-shadow)] data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
            className,
          )}
          {...props}
        >
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
